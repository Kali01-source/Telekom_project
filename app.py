#!/usr/bin/env python3
"""Local Kathara topology viewer with lab-scoped command execution."""

from __future__ import annotations

import atexit
import base64
from collections import deque
import errno
import ipaddress
import json
import os
import queue
import re
import secrets
import select
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

if os.name != "nt":
    import pty

ROOT = Path(__file__).resolve().parent
_IS_WINDOWS = os.name == "nt"
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))
_configured_lab_dir = os.environ.get("KATHARA_LAB_DIR")
LAB_DIR: Path | None = (
    Path(_configured_lab_dir).expanduser().resolve()
    if _configured_lab_dir and _configured_lab_dir.strip()
    else None
)
LAB_DIR_REQUIRED_ERROR = (
    "A KATHARA_LAB_DIR környezeti változó nincs beállítva vagy üres. "
    "Állítsd be annak a labor mappának az elérési útjára, amely a lab.conf fájlt tartalmazza."
)
COMMAND_LOG = ROOT / "commands.log"
MACHINE_LINK_RE = re.compile(r"^\s*([A-Za-z0-9_.-]+)\[(\d+)\]\s*=\s*(.*?)\s*$")
IP_COMMAND_RE = re.compile(
    r"\bip\s+(?:addr(?:ess)?\s+add)\s+"
    r"(\d{1,3}(?:\.\d{1,3}){3}(?:/\d{1,2})?)\s+dev\s+([A-Za-z0-9_.:-]+)"
)
IFCONFIG_RE = re.compile(
    r"\bifconfig\s+([A-Za-z0-9_.:-]+)\s+"
    r"(\d{1,3}(?:\.\d{1,3}){3}(?:/\d{1,2})?)"
)
MACHINE_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,63}$")
ROUTER_NAME_RE = re.compile(r"^r(\d+)$", re.IGNORECASE)
KEA_CONFIG_INSTALL_SCRIPT = """set -eu
config=/etc/kea/kea-dhcp4.conf
backup=/etc/kea/kea-dhcp4.conf.old
tmp=$(mktemp /etc/kea/.kea-dhcp4.conf.XXXXXX)
trap 'rm -f "$tmp"' EXIT
printf '%s' "$1" | base64 -d > "$tmp"
chmod 0644 "$tmp"
if [ -e "$config" ] || [ -L "$config" ]; then
  if [ ! -e "$backup" ] && [ ! -L "$backup" ]; then
    mv -- "$config" "$backup"
  fi
fi
if ! mv -- "$tmp" "$config"; then
  if [ -e "$backup" ] && [ ! -e "$config" ]; then
    mv -- "$backup" "$config"
  fi
  exit 1
fi
trap - EXIT"""
KEA_SERVICE_ACTIVATE_SCRIPT = """if systemctl is-active --quiet kea-dhcp4-server; then
  systemctl restart kea-dhcp4-server
else
  systemctl start kea-dhcp4-server
fi"""
_PTY_SESSIONS: dict[str, dict] = {}
_PTY_LOCK = threading.Lock()
_LOG_LOCK = threading.Lock()
_WIPE_LOCK = threading.Lock()
_WIPE_COMPLETED = False
CHECK_CODE_RE = re.compile(r"^[A-Za-z0-9]{12}$")
CHECK_CODE: str | None = None
_CHECK_SESSIONS: dict[str, dict] = {}
_CHECK_LOCK = threading.Lock()


def _read_lab_machines() -> set[str]:
    conf = LAB_DIR / "lab.conf"
    if not _safe_lab_file(conf):
        return set()
    machines = set()
    for line in conf.read_text(errors="replace").splitlines():
        match = MACHINE_LINK_RE.match(line)
        if match and match.group(3).split("#", 1)[0].strip():
            machines.add(match.group(1))
    return machines


def _require_machine(machine: object) -> str:
    if not isinstance(machine, str) or not MACHINE_NAME_RE.fullmatch(machine):
        raise ValueError("Érvénytelen gépnév.")
    if machine not in _read_lab_machines():
        raise ValueError("A kiválasztott gép nem szerepel a konfigurált labor lab.conf fájljában.")
    return machine


def _value(values: dict, key: str, label: str, pattern: re.Pattern | None = None, required: bool = True) -> str:
    value = values.get(key, "")
    if not isinstance(value, str) or (required and not value) or (not required and not value):
        if required:
            raise ValueError(f"{label}: kötelező mező.")
        return ""
    if pattern and not pattern.fullmatch(value):
        raise ValueError(f"{label}: érvénytelen formátum.")
    return value


def _ipv4(value: str, label: str, network: bool = False) -> str:
    try:
        parsed = ipaddress.ip_network(value, strict=False) if network else ipaddress.ip_address(value)
    except ValueError as exc:
        raise ValueError(f"{label}: érvényes IPv4 érték szükséges.") from exc
    if parsed.version != 4:
        raise ValueError(f"{label}: csak IPv4 használható.")
    return value


def _port(value: str, label: str) -> str:
    if not value.isdigit() or not 1 <= int(value) <= 65535:
        raise ValueError(f"{label}: 1 és 65535 közötti port szükséges.")
    return value


def _kea_subnet(values: dict, index: int) -> dict:
    network_value = _value(values, f"subnet{index}", f"{index}. alhálózat")
    try:
        network = ipaddress.IPv4Network(network_value, strict=True)
    except ValueError as exc:
        raise ValueError(f"{index}. alhálózat: érvényes, hálózati címre illeszkedő IPv4 CIDR szükséges.") from exc
    if network.prefixlen > 30:
        raise ValueError(f"{index}. alhálózat: legalább két kiosztható IPv4 cím szükséges.")

    def host_address(key: str, label: str) -> ipaddress.IPv4Address:
        raw = _value(values, key, label)
        try:
            return ipaddress.IPv4Address(raw)
        except ipaddress.AddressValueError as exc:
            raise ValueError(f"{label}: érvényes IPv4 cím szükséges.") from exc

    pool_start = host_address(f"poolStart{index}", f"{index}. pool kezdete")
    pool_end = host_address(f"poolEnd{index}", f"{index}. pool vége")
    router = host_address(f"router{index}", f"{index}. router cím")
    if pool_start not in network or pool_end not in network or int(pool_start) > int(pool_end):
        raise ValueError(f"{index}. pool: a kezdő és záró cím legyen a hálózatban, növekvő sorrendben.")
    if pool_start in {network.network_address, network.broadcast_address} or pool_end in {
        network.network_address, network.broadcast_address,
    }:
        raise ValueError(f"{index}. pool: hálózati és broadcast cím nem osztható ki.")
    if router not in network or router in {network.network_address, network.broadcast_address}:
        raise ValueError(f"{index}. router cím: a cím legyen használható cím az alhálózatban.")
    if int(pool_start) <= int(router) <= int(pool_end):
        raise ValueError(f"{index}. router cím nem lehet a kiosztható pool tartományában.")

    dns_text = _value(values, f"dns{index}", f"{index}. DNS szerverek", required=False)
    dns_servers = [item.strip() for item in dns_text.split(",") if item.strip()]
    for server in dns_servers:
        try:
            ipaddress.IPv4Address(server)
        except ipaddress.AddressValueError as exc:
            raise ValueError(f"{index}. DNS szerverek: csak érvényes IPv4 címek adhatók meg.") from exc

    options = [
        {"name": "routers", "data": str(router)},
        {"name": "subnet-mask", "data": str(network.netmask)},
    ]
    if dns_servers:
        options.append({"name": "domain-name-servers", "data": ", ".join(dns_servers)})

    return {
        "subnet": str(network),
        "pools": [{"pool": f"{pool_start} - {pool_end}"}],
        "option-data": options,
    }


def build_kea_config(values: object) -> tuple[str, dict]:
    if not isinstance(values, dict):
        raise ValueError("Hiányzó Kea DHCP konfiguráció.")
    machine = _require_machine(values.get("device"))
    interface_text = _value(values, "interfaces", "Kiszolgáló interfészek")
    interfaces = interface_text.split()
    interface_pattern = re.compile(r"^eth\d{1,3}$")
    if not interfaces or len(interfaces) > 16 or len(set(interfaces)) != len(interfaces):
        raise ValueError("Adj meg 1–16 különböző interfészt.")
    if any(not interface_pattern.fullmatch(item) for item in interfaces):
        raise ValueError("Az interfészek formátuma eth0, eth1, … legyen.")
    lab_interfaces = {
        f"eth{match.group(2)}"
        for line in (LAB_DIR / "lab.conf").read_text(errors="replace").splitlines()
        if (match := MACHINE_LINK_RE.match(line)) and match.group(1) == machine
    }
    if lab_interfaces and not set(interfaces).issubset(lab_interfaces):
        raise ValueError(f"Nem laborinterfész: {', '.join(sorted(set(interfaces) - lab_interfaces))}.")

    def lifetime(key: str, label: str) -> int:
        raw = _value(values, key, label, re.compile(r"^\d{1,10}$"))
        seconds = int(raw)
        if not 1 <= seconds <= 2**32 - 1:
            raise ValueError(f"{label}: 1 és 4294967295 közötti másodperc szükséges.")
        return seconds

    valid_lifetime = lifetime("validLifetime", "Alapértelmezett bérleti idő")
    max_valid_lifetime = lifetime("maxValidLifetime", "Maximális bérleti idő")
    if max_valid_lifetime < valid_lifetime:
        raise ValueError("A maximális bérleti idő nem lehet kisebb az alapértelmezettnél.")
    subnet_count = int(_value(values, "subnetCount", "Alhálózatok száma", re.compile(r"^[1-3]$")))
    subnets = [_kea_subnet(values, index) for index in range(1, subnet_count + 1)]
    networks = [ipaddress.IPv4Network(subnet["subnet"]) for subnet in subnets]
    for index, network in enumerate(networks):
        if any(network.overlaps(other) for other in networks[index + 1:]):
            raise ValueError("A Kea alhálózatok nem fedhetik egymást.")
    config = {
        "Dhcp4": {
            "loggers": [{
                "name": "kea-dhcp4",
                "severity": "INFO",
                "output_options": [{"output": "/var/log/kea/dhcp4.log", "maxver": 10}],
            }],
            "interfaces-config": {"interfaces": interfaces},
            "valid-lifetime": valid_lifetime,
            "max-valid-lifetime": max_valid_lifetime,
            "subnet4": subnets,
        },
    }
    return machine, config


def _kea_config_install_command(config: dict) -> list[str]:
    encoded = base64.b64encode(json.dumps(config, indent=2).encode("utf-8")).decode("ascii")
    return ["sh", "-c", KEA_CONFIG_INSTALL_SCRIPT, "kea-config-writer", encoded]


def build_commands(kind: object, values: object) -> tuple[str, list[list[str]]]:
    """Build only supported config commands; client-provided command text is never accepted."""
    if not isinstance(values, dict):
        raise ValueError("Hiányzó konfigurációs mezők.")
    machine = _require_machine(values.get("device"))
    iface_pattern = re.compile(r"^[A-Za-z0-9_.:-]{1,15}$")
    iface = lambda key="interface", required=True: _value(values, key, "Interfész", iface_pattern, required)
    commands: list[list[str]]
    if kind == "ipv4":
        interface = iface()
        address = _ipv4(_value(values, "address", "IPv4 cím/prefix"), "IPv4 cím/prefix", True)
        if "/" not in address:
            raise ValueError("IPv4 cím/prefix formátum szükséges.")
        commands = [["ip", "link", "set", "dev", interface, "up"], ["ip", "addr", "add", address, "dev", interface]]
    elif kind == "dhcp":
        commands = [["dhclient", "-v"], ["ip", "-br", "addr"]]
    elif kind == "route":
        destination = _value(values, "destination", "Célhálózat vagy default").strip()
        is_default = destination.casefold() == "default"
        if not is_default:
            destination = _ipv4(destination, "Célhálózat", True)
            if "/" not in destination:
                raise ValueError("A célhálózat CIDR formátumú legyen.")
        gateway = _ipv4(_value(values, "gateway", "Gateway"), "Gateway")
        interface = iface(required=False)
        if is_default:
            command = ["ip", "route", "add", "default"]
            if interface:
                command.extend(["dev", interface])
            command.extend(["via", gateway])
        else:
            command = ["ip", "route", "add", destination, "via", gateway]
            if interface:
                command.extend(["dev", interface])
        commands = [command]
    elif kind == "firewall":
        chain = values.get("chain")
        action = values.get("action")
        protocol = values.get("protocol", "")
        if chain not in {"INPUT", "OUTPUT", "FORWARD"} or action not in {"ACCEPT", "DROP", "REJECT"} or protocol not in {"", "tcp", "udp", "icmp"}:
            raise ValueError("Érvénytelen tűzfal-beállítás.")
        icmp_type = values.get("icmpType", "")
        if icmp_type not in {"", "echo-reply"} or (icmp_type and protocol != "icmp"):
            raise ValueError("Az ICMP típus csak ICMP protokollhoz használható.")
        command = ["iptables", "-I", chain, "-t", "filter", "-p", "icmp", "--icmp-type", icmp_type] if icmp_type else ["iptables", "-A", chain]
        source = _value(values, "source", "Forrás CIDR", required=False)
        if source:
            source = _ipv4(source, "Forrás CIDR", True)
            command.extend(["-s", source])
        port = _value(values, "port", "Port", required=False)
        if port:
            if protocol not in {"tcp", "udp"}:
                raise ValueError("Portszabályhoz TCP vagy UDP protokoll szükséges.")
            command.extend(["-p", protocol, "--dport", _port(port, "Célport")])
        elif protocol and not icmp_type:
            command.extend(["-p", protocol])
        command.extend(["-j", action])
        commands = [command]
    elif kind == "nat":
        interface = iface()
        source = _value(values, "source", "Belső hálózat", required=False)
        command = ["iptables", "-t", "nat", "-A", "POSTROUTING"]
        if source:
            source = _ipv4(source, "Belső hálózat", True)
            if "/" not in source:
                raise ValueError("A belső hálózat CIDR formátumú legyen.")
            command.extend(["-s", source])
        command.extend(["-o", interface, "-j", "MASQUERADE"])
        commands = [["sysctl", "-w", "net.ipv4.ip_forward=1"], command]
    elif kind == "forward":
        protocol = values.get("protocol")
        if protocol not in {"tcp", "udp"}:
            raise ValueError("Port forwardhoz TCP vagy UDP protokoll szükséges.")
        external_address = _ipv4(_value(values, "externalAddress", "Külső IPv4 cím"), "Külső IPv4 cím")
        external = _port(_value(values, "externalPort", "Külső port"), "Külső port")
        target = _value(values, "target", "Cél IPv4:port")
        target_parts = target.split(":")
        if len(target_parts) != 2:
            raise ValueError("A cél IPv4:port formátumú legyen.")
        address = _ipv4(target_parts[0], "Belső cím")
        target_port = _port(target_parts[1], "Belső port")
        interface = iface(required=False)
        prerouting = ["iptables", "-t", "nat", "-A", "PREROUTING"]
        if interface:
            prerouting.extend(["-i", interface])
        prerouting.extend(["-d", external_address, "-p", protocol, "--dport", external, "-j", "DNAT", "--to-destination", f"{address}:{target_port}"])
        forward = ["iptables", "-A", "FORWARD", "-p", protocol, "-d", address, "--dport", target_port, "-j", "ACCEPT"]
        commands = [["sysctl", "-w", "net.ipv4.ip_forward=1"], prerouting, forward]
    elif kind == "stp":
        bridge = _value(values, "bridge", "Bridge neve", iface_pattern)
        interfaces_text = _value(values, "interfaces", "Interfészek")
        interfaces = interfaces_text.split()
        if len(interfaces) > 16 or any(not iface_pattern.fullmatch(item) for item in interfaces):
            raise ValueError("Érvénytelen bridge interfészlista.")
        commands = [["ip", "link", "add", "name", bridge, "type", "bridge", "stp_state", "1"]]
        commands.extend([["ip", "link", "set", "dev", item, "master", bridge] for item in interfaces])
        commands.append(["ip", "link", "set", "dev", bridge, "up"])
    elif kind == "ospf":
        process = _value(values, "process", "OSPF process", re.compile(r"^\d{1,5}$"))
        network = _ipv4(_value(values, "network", "Hirdetett hálózat"), "Hirdetett hálózat", True)
        if "/" not in network:
            raise ValueError("Az OSPF hálózat CIDR formátumú legyen.")
        area = _ipv4(_value(values, "area", "OSPF area"), "OSPF area")
        router_id = _value(values, "routerId", "Router ID", required=False)
        commands = [["vtysh", "-c", "configure terminal"]]
        if router_id:
            router_id = _ipv4(router_id, "Router ID")
        commands.extend([
            ["vtysh", "-c", "configure terminal", "-c", f"router ospf {process}"],
            *([["vtysh", "-c", "configure terminal", "-c", f"router ospf {process}", "-c", f"ospf router-id {router_id}"]] if router_id else []),
            ["vtysh", "-c", "configure terminal", "-c", f"router ospf {process}", "-c", f"network {network} area {area}"],
            ["vtysh", "-c", "end"],
            ["vtysh", "-c", "write memory"],
        ])
    elif kind == "dns":
        interface = iface()
        server = _ipv4(_value(values, "server", "DNS szerver"), "DNS szerver")
        domain = _value(values, "search", "Keresési tartomány", re.compile(r"^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*$"), required=False)
        commands = [["resolvectl", "dns", interface, server]]
        if domain:
            commands.append(["resolvectl", "domain", interface, domain])
    elif kind == "kea":
        machine, config = build_kea_config(values)
        commands = [
            _kea_config_install_command(config),
            ["sh", "-c", KEA_SERVICE_ACTIVATE_SCRIPT],
            ["systemctl", "status", "--no-pager", "kea-dhcp4-server"],
        ]
    else:
        raise ValueError("Nem támogatott konfigurációtípus.")
    return machine, commands


def _append_command_log(machine: str, command: list[str]) -> None:
    flags = os.O_APPEND | os.O_CREAT | os.O_WRONLY
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    if len(command) >= 3 and command[:3] == ["sh", "-c", KEA_CONFIG_INSTALL_SCRIPT]:
        description = "install validated Kea DHCPv4 config (preserve first .old backup)"
    elif command == ["sh", "-c", KEA_SERVICE_ACTIVATE_SCRIPT]:
        description = "restart active Kea DHCPv4 service or start inactive service"
    else:
        description = shlex.join(command)
    with _LOG_LOCK:
        fd = os.open(COMMAND_LOG, flags, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as log:
            log.write(f"{machine} > {description}\n")
            log.flush()


def build_auto_route_commands(state: dict | None = None) -> list[tuple[str, list[str]]]:
    """Build shortest-path routes between IPv4 networks configured on rN routers."""
    state = read_lab_state() if state is None else state
    if not isinstance(state, dict) or state.get("source") != "kathara" or state.get("error"):
        raise ValueError("Az automata routinghoz olvasható, konfigurált laborállapot szükséges.")

    router_nodes = {}
    for node in state.get("nodes", []):
        if not isinstance(node, dict):
            continue
        name = node.get("name")
        if isinstance(name, str) and ROUTER_NAME_RE.fullmatch(name):
            router_nodes[name] = node
    if not router_nodes:
        raise ValueError("Nem található rN nevű router a laborban.")

    def router_sort_key(name: str) -> tuple[int, str]:
        match = ROUTER_NAME_RE.fullmatch(name)
        return int(match.group(1)), name.casefold()

    router_interfaces: dict[str, list[tuple[str, ipaddress.IPv4Interface]]] = {}
    network_owners: dict[ipaddress.IPv4Network, list[tuple[str, str, ipaddress.IPv4Interface]]] = {}
    for router, node in router_nodes.items():
        addresses = node.get("ips")
        if not isinstance(addresses, dict):
            addresses = {}
        interfaces = node.get("interfaces")
        if not isinstance(interfaces, list) or not interfaces:
            interfaces = list(addresses)
        configured = []
        for interface in interfaces:
            raw_address = addresses.get(interface) if isinstance(interface, str) else None
            if not isinstance(raw_address, str) or not raw_address.strip():
                continue
            address = raw_address.strip()
            if "/" not in address:
                address = f"{address}/24"
            try:
                parsed = ipaddress.ip_interface(address)
            except ValueError as exc:
                raise ValueError(f"{router} {interface}: érvénytelen IPv4 interfészcím ({raw_address}).") from exc
            if not isinstance(parsed, ipaddress.IPv4Interface):
                raise ValueError(f"{router} {interface}: csak IPv4 interfészcím használható.")
            configured.append((interface, parsed))
            network_owners.setdefault(parsed.network, []).append((router, interface, parsed))
        if not configured:
            raise ValueError(f"{router}: nem található beállított IPv4 interfész.")
        router_interfaces[router] = configured

    adjacency: dict[str, list[tuple[str, str, str]]] = {router: [] for router in router_nodes}
    for attachments in network_owners.values():
        for router, interface, _address in attachments:
            for neighbor, _neighbor_interface, neighbor_address in attachments:
                if neighbor != router:
                    adjacency[router].append((neighbor, interface, str(neighbor_address.ip)))
    for neighbors in adjacency.values():
        neighbors.sort(key=lambda edge: (router_sort_key(edge[0]), edge[1], edge[2]))

    routes = []
    unreachable = []
    networks = sorted(network_owners, key=lambda network: (int(network.network_address), network.prefixlen))
    for router in sorted(router_nodes, key=router_sort_key):
        directly_connected = {address.network for _, address in router_interfaces[router]}
        for network in networks:
            if network in directly_connected:
                continue
            owners = {owner for owner, _, _ in network_owners[network]}
            queue_items = deque([(router, None)])
            visited = {router}
            first_hop = None
            while queue_items:
                current, first = queue_items.popleft()
                if current in owners:
                    first_hop = first
                    break
                for neighbor, interface, gateway in adjacency[current]:
                    if neighbor in visited:
                        continue
                    visited.add(neighbor)
                    queue_items.append((neighbor, first or (interface, gateway)))
            if first_hop is None:
                unreachable.append(f"{router} → {network}")
                continue
            interface, gateway = first_hop
            routes.append((router, ["ip", "route", "add", str(network), "dev", interface, "via", gateway]))

    if unreachable:
        raise ValueError("Nem található útvonal az alábbi célhálózatokhoz: " + ", ".join(unreachable))
    return routes


def _read_ip_forwarding(kathara: str, machine: str) -> str | None:
    command = ["sysctl", "-n", "net.ipv4.ip_forward"]
    argv = [kathara, "exec", "-d", str(LAB_DIR), machine, "--", *command]
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, errors="replace", timeout=30, check=False)
    except subprocess.TimeoutExpired:
        _append_command_log(machine, command)
        return None
    except OSError as exc:
        raise RuntimeError(f"A Kathará exec nem indítható: {exc}") from exc
    _append_command_log(machine, command)
    return (proc.stdout or "").strip() if proc.returncode == 0 else None


def _ip_forwarding_setup_hint(machine: str, current_value: str | None) -> str:
    state = "Az aktuális érték 0." if current_value == "0" else "Az aktuális érték nem olvasható."
    return (
        f" {state} A lab.conf fájlban állítsd be ezt a Kathará opciót: "
        f'{machine}[sysctl]="net.ipv4.ip_forward=1", majd indítsd újra a labort.'
    )


def execute_generated(kind: object, values: object) -> dict:
    if kind == "autoRoute":
        if not isinstance(values, dict) or values:
            raise ValueError("Az automata routing nem fogad konfigurációs mezőket.")
        state = read_lab_state()
        routers = sorted(
            (node["name"] for node in state.get("nodes", []) if ROUTER_NAME_RE.fullmatch(node.get("name", ""))),
            key=lambda name: (int(ROUTER_NAME_RE.fullmatch(name).group(1)), name.casefold()),
        )
        command_jobs = build_auto_route_commands(state)
        if not command_jobs:
            return {
                "machine": "összes router",
                "routers": routers,
                "results": [],
                "ok": True,
                "message": "Nincs szükség statikus útvonalra: minden hálózat közvetlenül elérhető.",
            }
        machine = "összes router"
        continue_after_failure = True
    else:
        machine, commands = build_commands(kind, values)
        command_jobs = [(machine, command) for command in commands]
        routers = []
        continue_after_failure = kind == "dhcp"
    kathara = shutil.which("kathara")
    if not kathara:
        raise RuntimeError("A Kathará CLI (kathara) nem található a PATH-ban.")
    results = []
    for command_machine, command in command_jobs:
        argv = [kathara, "exec", "-d", str(LAB_DIR), command_machine, "--", *command]
        try:
            proc = subprocess.run(argv, capture_output=True, text=True, errors="replace", timeout=30, check=False)
        except subprocess.TimeoutExpired:
            _append_command_log(command_machine, command)
            results.append({
                "machine": command_machine,
                "command": shlex.join(command),
                "ok": False,
                "error": "A parancs 30 másodperc után időtúllépéssel leállt.",
            })
            if not continue_after_failure:
                break
            continue
        except OSError as exc:
            raise RuntimeError(f"A Kathará exec nem indítható: {exc}") from exc
        _append_command_log(command_machine, command)
        command_ok = proc.returncode == 0
        error = proc.stderr.strip()[:1000] if proc.returncode else ""
        output = (proc.stdout or "").strip()[:3000]
        stderr = (proc.stderr or "").strip()[:3000]
        if (
            not command_ok
            and kind in {"nat", "forward"}
            and command == ["sysctl", "-w", "net.ipv4.ip_forward=1"]
            and "permission denied" in stderr.casefold()
        ):
            current_value = _read_ip_forwarding(kathara, command_machine)
            if current_value == "1":
                command_ok = True
                error = ""
                output = "Az IP forwarding már engedélyezve van; a beállító sysctl írási tiltása nem akadályozza a NAT-szabályt."
            else:
                error = f"{error}{_ip_forwarding_setup_hint(command_machine, current_value)}"[:1000]
        results.append({
            "machine": command_machine,
            "command": shlex.join(command),
            "ok": command_ok,
            "error": error,
            "output": output,
            "stderr": stderr,
        })
        if not command_ok and not continue_after_failure:
            break
    return {"machine": machine, "routers": routers, "results": results, "ok": all(item["ok"] for item in results)}


def _run_kathara_exec(machine: str, command: list[str], timeout: int = 15) -> subprocess.CompletedProcess:
    kathara = shutil.which("kathara")
    if not kathara:
        raise RuntimeError("A Kathará CLI (kathara) nem található a PATH-ban.")
    argv = [kathara, "exec", "-d", str(LAB_DIR), machine, "--", *command]
    try:
        return subprocess.run(
            argv,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"A Kathará parancs időtúllépés miatt leállt: {shlex.join(command)}") from exc
    except OSError as exc:
        raise RuntimeError(f"A Kathará parancs nem indítható: {exc}") from exc


def test_ping(source: object, target: object) -> dict:
    source = _require_machine(source)
    target = _require_machine(target)
    if source == target:
        raise ValueError("A forrás és a cél különböző gép legyen.")
    address_result = _run_kathara_exec(target, ["ip", "-o", "-4", "addr", "show", "scope", "global"])
    if address_result.returncode:
        detail = (address_result.stderr or address_result.stdout).strip()
        raise RuntimeError(f"A célgép IPv4 címei nem kérdezhetők le. {detail[:500]}")
    addresses = []
    for address in re.findall(r"\binet\s+(\d{1,3}(?:\.\d{1,3}){3})/\d{1,2}\b", address_result.stdout):
        try:
            parsed = ipaddress.IPv4Address(address)
        except ipaddress.AddressValueError:
            continue
        if not parsed.is_loopback and str(parsed) not in addresses:
            addresses.append(str(parsed))
    if not addresses:
        return {
            "source": source,
            "target": target,
            "reachable": False,
            "results": [],
            "message": "A célgépen nem található aktív IPv4-cím.",
        }
    results = []
    for address in addresses[:8]:
        result = _run_kathara_exec(source, ["ping", "-n", "-c", "1", "-W", "2", address], timeout=8)
        output = (result.stdout or result.stderr).strip()[:1000]
        results.append({"address": address, "ok": result.returncode == 0, "output": output})
        if result.returncode == 0:
            break
    return {
        "source": source,
        "target": target,
        "reachable": any(result["ok"] for result in results),
        "results": results,
    }


def _read_windows_connect_output(process: object, output: queue.Queue, reader_done: threading.Event) -> None:
    try:
        while True:
            chunk = process.read(65536)
            if chunk:
                output.put(chunk)
            else:
                time.sleep(0.01)
    except EOFError:
        pass
    except (OSError, UnicodeError) as exc:
        output.put(exc)
    finally:
        reader_done.set()
        output.put(None)


def _start_windows_connect(kathara: str, machine: str) -> str:
    try:
        from winpty import PtyProcess
    except ImportError as exc:
        raise RuntimeError("Windows alatt a Connect funkcióhoz telepítsd: py -m pip install -r requirements.txt") from exc
    with _PTY_LOCK:
        if len(_PTY_SESSIONS) >= 8:
            raise RuntimeError("Legfeljebb 8 interaktív shell futhat egyszerre.")
        try:
            process = PtyProcess.spawn(
                [kathara, "connect", "-d", str(LAB_DIR), machine],
                cwd=str(LAB_DIR),
            )
        except OSError as exc:
            raise RuntimeError(f"A Kathará shell nem indítható: {exc}") from exc
        output: queue.Queue = queue.Queue(maxsize=64)
        reader_done = threading.Event()
        session_id = secrets.token_urlsafe(24)
        _PTY_SESSIONS[session_id] = {
            "process": process,
            "output": output,
            "reader_done": reader_done,
            "lock": threading.Lock(),
            "created": time.monotonic(),
        }
    threading.Thread(
        target=_read_windows_connect_output,
        args=(process, output, reader_done),
        name=f"kathara-connect-{session_id}",
        daemon=True,
    ).start()
    return session_id


def start_connect(machine: object) -> str:
    machine = _require_machine(machine)
    kathara = shutil.which("kathara")
    if not kathara:
        raise RuntimeError("A Kathará CLI (kathara) nem található a PATH-ban.")
    if _IS_WINDOWS:
        return _start_windows_connect(kathara, machine)
    with _PTY_LOCK:
        if len(_PTY_SESSIONS) >= 8:
            raise RuntimeError("Legfeljebb 8 interaktív shell futhat egyszerre.")
        pid, fd = pty.fork()
        if pid != 0:
            os.set_blocking(fd, False)
            session_id = secrets.token_urlsafe(24)
            _PTY_SESSIONS[session_id] = {"pid": pid, "fd": fd, "lock": threading.Lock(), "created": time.monotonic()}
            return session_id
    if pid == 0:
        try:
            os.execv(kathara, [kathara, "connect", "-d", str(LAB_DIR), machine])
        except OSError as exc:
            os.write(2, f"A Kathará shell nem indítható: {exc}\r\n".encode("utf-8", errors="replace"))
            os._exit(127)
    raise RuntimeError("A Kathará shell nem indítható el.")


def read_connect_output(session_id: str) -> tuple[str, bool]:
    with _PTY_LOCK:
        session = _PTY_SESSIONS.get(session_id)
    if not session:
        raise KeyError("A shell munkamenet nem található.")
    if _IS_WINDOWS:
        chunks = []
        with session["lock"]:
            try:
                item = session["output"].get(timeout=0.15)
            except queue.Empty:
                item = None
            if isinstance(item, (OSError, UnicodeError)):
                raise RuntimeError(f"A Kathará shell kimenete nem olvasható: {item}") from item
            if isinstance(item, str):
                chunks.append(item)
            while True:
                try:
                    item = session["output"].get_nowait()
                except queue.Empty:
                    break
                if isinstance(item, (OSError, UnicodeError)):
                    raise RuntimeError(f"A Kathará shell kimenete nem olvasható: {item}") from item
                if isinstance(item, str):
                    chunks.append(item)
            exited = not session["process"].isalive() and session["reader_done"].is_set()
            if exited:
                with _PTY_LOCK:
                    _PTY_SESSIONS.pop(session_id, None)
                try:
                    session["process"].close()
                except OSError as exc:
                    raise RuntimeError(f"A Kathará shell nem zárható le: {exc}") from exc
        return "".join(chunks), exited
    chunks = []
    with session["lock"]:
        try:
            ready, _, _ = select.select([session["fd"]], [], [], 0.15)
            if ready:
                while True:
                    try:
                        chunk = os.read(session["fd"], 65536)
                    except BlockingIOError:
                        break
                    if not chunk:
                        break
                    chunks.append(chunk)
                    if len(chunk) < 65536:
                        break
        except OSError as exc:
            if exc.errno not in (errno.EIO, errno.EBADF):
                raise
        exited = False
        try:
            exited = os.waitpid(session["pid"], os.WNOHANG)[0] != 0
        except ChildProcessError:
            exited = True
        if exited:
            _PTY_SESSIONS.pop(session_id, None)
            try:
                os.close(session["fd"])
            except OSError:
                pass
    return b"".join(chunks).decode("utf-8", errors="replace"), exited


def write_connect_input(session_id: str, data: object) -> None:
    if not isinstance(data, str) or len(data.encode("utf-8")) > 8192:
        raise ValueError("A shell input legfeljebb 8 KB lehet.")
    with _PTY_LOCK:
        session = _PTY_SESSIONS.get(session_id)
    if not session:
        raise KeyError("A shell munkamenet nem található.")
    with session["lock"]:
        if _IS_WINDOWS:
            try:
                session["process"].write(data)
            except OSError as exc:
                raise RuntimeError(f"A Kathará shell inputja nem írható: {exc}") from exc
        else:
            os.write(session["fd"], data.encode("utf-8"))


def stop_connect(session_id: str) -> bool:
    with _PTY_LOCK:
        session = _PTY_SESSIONS.pop(session_id, None)
    if not session:
        return False
    if _IS_WINDOWS:
        try:
            session["process"].close(force=True)
        except OSError as exc:
            raise RuntimeError(f"A Kathará shell nem állítható le: {exc}") from exc
        return True
    try:
        os.killpg(session["pid"], signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        os.close(session["fd"])
    except OSError:
        pass
    return True


def _stop_all_connect_shells() -> None:
    with _PTY_LOCK:
        session_ids = list(_PTY_SESSIONS)
    for session_id in session_ids:
        stop_connect(session_id)


atexit.register(_stop_all_connect_shells)


def _safe_lab_file(path: Path) -> bool:
    try:
        path.resolve().relative_to(LAB_DIR)
        return path.is_file() and path.stat().st_size <= 1_000_000
    except (OSError, ValueError):
        return False


def _require_lab_directory() -> Path:
    if LAB_DIR is None:
        raise RuntimeError(LAB_DIR_REQUIRED_ERROR)
    return LAB_DIR


def start_lab() -> None:
    lab_dir = _require_lab_directory()
    if not _safe_lab_file(lab_dir / "lab.conf"):
        print(f"Kathará laborindítás kihagyva: nem található lab.conf itt: {lab_dir}", flush=True)
        return
    start_script = lab_dir.parent / "tests.py"
    if start_script.is_file():
        print(f"Labor indítása: {start_script.parent / 'tests.py'} start", flush=True)
        try:
            result = subprocess.run(
                [sys.executable, "-u", "tests.py", "start"],
                cwd=start_script.parent,
                stdout=None,
                stderr=None,
                check=False,
            )
        except OSError as exc:
            raise RuntimeError(f"A laborindító tests.py nem indítható: {exc}") from exc
        if result.returncode:
            raise RuntimeError(f"A python tests.py start sikertelen (kilépési kód: {result.returncode}).")
        return
    kathara = shutil.which("kathara")
    if not kathara:
        raise RuntimeError("A Kathará CLI (kathara) nem található a PATH-ban; a labor nem indítható.")
    argv = [kathara, "lstart", "-d", str(lab_dir)]
    print(f"Kathará labor indítása: {lab_dir}", flush=True)
    try:
        result = subprocess.run(argv, check=False)
    except OSError as exc:
        raise RuntimeError(f"A Kathará labor nem indítható: {exc}") from exc
    if result.returncode:
        raise RuntimeError(f"A kathara lstart sikertelen (kilépési kód: {result.returncode}).")


def prompt_check_code() -> str:
    while True:
        try:
            code = input("Add meg a feladat ellenőrző kódját (12 betű/szám): ").strip()
        except EOFError as exc:
            raise RuntimeError("A Check funkció kódját indítás előtt meg kell adni.") from exc
        if CHECK_CODE_RE.fullmatch(code):
            return code
        print("Érvénytelen kód. Pontosan 12 betűből és számból álló kódot adj meg.", flush=True)


def _read_tests_check_output(session: dict) -> None:
    try:
        for line in session["process"].stdout:
            session["output"].put(line)
    except OSError as exc:
        session["output"].put(f"\nA tests.py kimenete nem olvasható: {exc}\n")
    finally:
        session["returncode"] = session["process"].wait()
        session["process"].stdout.close()
        session["reader_done"].set()


def start_tests_check() -> str:
    if not CHECK_CODE or not CHECK_CODE_RE.fullmatch(CHECK_CODE):
        raise RuntimeError("Az ellenőrző kód nincs beállítva. Indítsd újra az alkalmazást, és add meg a kódot.")
    start_script = LAB_DIR.parent / "tests.py"
    if not start_script.is_file():
        raise RuntimeError(f"Nem található a labor melletti tests.py: {start_script}")

    with _CHECK_LOCK:
        for session_id, session in list(_CHECK_SESSIONS.items()):
            if session["reader_done"].is_set():
                del _CHECK_SESSIONS[session_id]
        if _CHECK_SESSIONS:
            raise RuntimeError("Egy tests.py check már fut.")
        env = dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8")
        try:
            process = subprocess.Popen(
                [sys.executable, "-u", "tests.py", "check", CHECK_CODE],
                cwd=start_script.parent,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                env=env,
            )
        except OSError as exc:
            raise RuntimeError(f"A tests.py check nem indítható: {exc}") from exc
        session_id = secrets.token_urlsafe(24)
        session = {
            "process": process,
            "output": queue.Queue(),
            "reader_done": threading.Event(),
            "returncode": None,
            "lock": threading.Lock(),
        }
        _CHECK_SESSIONS[session_id] = session
    threading.Thread(
        target=_read_tests_check_output,
        args=(session,),
        name=f"tests-check-{session_id}",
        daemon=True,
    ).start()
    return session_id


def read_tests_check_output(session_id: str) -> dict:
    with _CHECK_LOCK:
        session = _CHECK_SESSIONS.get(session_id)
    if not session:
        raise KeyError("A Check munkamenet nem található.")
    with session["lock"]:
        chunks = []
        while True:
            try:
                chunks.append(session["output"].get_nowait())
            except queue.Empty:
                break
        exited = session["reader_done"].is_set()
        result = {
            "output": "".join(chunks),
            "exited": exited,
            "returncode": session["returncode"] if exited else None,
        }
        if exited:
            with _CHECK_LOCK:
                _CHECK_SESSIONS.pop(session_id, None)
    return result


def wipe_kathara() -> None:
    global _WIPE_COMPLETED
    with _WIPE_LOCK:
        if _WIPE_COMPLETED:
            return
        kathara = shutil.which("kathara")
        if not kathara:
            raise RuntimeError("A Kathará CLI (kathara) nem található a PATH-ban; a wipe nem hajtható végre.")
        try:
            result = subprocess.run(
                [kathara, "wipe", "--force"],
                capture_output=True,
                text=True,
                errors="replace",
                timeout=120,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("A kathara wipe 120 másodperc után időtúllépéssel leállt.") from exc
        except OSError as exc:
            raise RuntimeError(f"A kathara wipe nem indítható: {exc}") from exc
        if result.returncode:
            details = (result.stderr or result.stdout).strip()
            message = f"A kathara wipe sikertelen (kilépési kód: {result.returncode})."
            raise RuntimeError(f"{message} {details[:1000]}" if details else message)
        _WIPE_COMPLETED = True
        print("A Kathará wipe sikeresen lefutott.", flush=True)


def _exit_on_signal(signum: int, _frame: object) -> None:
    raise SystemExit(128 + signum)


def _install_shutdown_signal_handlers() -> None:
    for name in ("SIGTERM", "SIGHUP", "SIGQUIT"):
        signum = getattr(signal, name, None)
        if signum is not None:
            signal.signal(signum, _exit_on_signal)


def _schedule_server_shutdown(server: ThreadingHTTPServer) -> None:
    def shutdown() -> None:
        time.sleep(0.3)
        server.shutdown()

    threading.Thread(target=shutdown, name="server-shutdown", daemon=True).start()


def _read_machine_ips(machine: str, live: bool = False) -> dict[str, str]:
    result: dict[str, str] = {}
    if live:
        try:
            proc = _run_kathara_exec(machine, ["ip", "-o", "-4", "addr", "show", "scope", "global"], timeout=8)
        except RuntimeError:
            proc = None
        if proc and proc.returncode == 0:
            for line in (proc.stdout or "").splitlines():
                fields = line.split()
                try:
                    interface = fields[1].split("@", 1)[0]
                    address = fields[fields.index("inet") + 1]
                    ipaddress.IPv4Interface(address)
                except (IndexError, ValueError):
                    continue
                result[interface] = address
            return result
    candidates = [LAB_DIR / f"{machine}.startup", LAB_DIR / machine / "startup"]
    for path in candidates:
        if not _safe_lab_file(path):
            continue
        try:
            for line in path.read_text(errors="replace").splitlines():
                match = IP_COMMAND_RE.search(line)
                if match:
                    address, interface = match.groups()
                    result[interface] = address
                    continue
                match = IFCONFIG_RE.search(line)
                if match:
                    interface, address = match.groups()
                    result[interface] = address
        except OSError:
            continue
    return result


def _decode_cli_output(output: bytes | str | None) -> str:
    if isinstance(output, str):
        return output
    if not output:
        return ""
    try:
        return output.decode("utf-8")
    except UnicodeDecodeError:
        if os.name == "nt":
            import ctypes

            code_page = ctypes.windll.kernel32.GetACP()
            return output.decode(f"cp{code_page}", errors="replace")
        return output.decode("utf-8", errors="replace")


def _container_status(machine_names: set[str]) -> dict[str, str]:
    """Read this lab's device statuses through Kathará's configured container backend."""
    kathara = shutil.which("kathara")
    if not machine_names or not kathara:
        return {}
    try:
        proc = subprocess.run(
            [kathara, "linfo", "-d", str(LAB_DIR)],
            capture_output=True,
            timeout=8,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return {}
    if proc.returncode:
        return {}
    statuses: dict[str, str] = {}
    device_column = None
    status_column = None
    for line in _decode_cli_output(proc.stdout).splitlines():
        if not any(separator in line for separator in ("║", "│", "|")):
            continue
        cells = [cell.strip(" +-") for cell in re.split(r"[║│|]", line)]
        normalized = [re.sub(r"\s+", " ", cell).upper() for cell in cells]
        name_column = next((i for i, cell in enumerate(normalized) if cell in {"DEVICE NAME", "NAME"}), None)
        current_status_column = next(
            (i for i, cell in enumerate(normalized) if cell.startswith("STATUS") or cell.startswith("STA")),
            None,
        )
        if name_column is not None and current_status_column is not None:
            device_column = name_column
            status_column = current_status_column
            continue
        if device_column is None or status_column is None or max(device_column, status_column) >= len(cells):
            continue
        machine = cells[device_column]
        status = cells[status_column].lower()
        if status.startswith("run"):
            status = "running"
        elif status.startswith("exi"):
            status = "exited"
        elif status.startswith("dea"):
            status = "dead"
        elif status.startswith("pau"):
            status = "paused"
        elif status.startswith("res"):
            status = "restarting"
        if machine in machine_names and status:
            statuses[machine] = status
    return statuses


def read_lab_state() -> dict:
    """Parse lab.conf and discover matching container statuses."""
    conf = LAB_DIR / "lab.conf"
    if not _safe_lab_file(conf):
        return {
            "source": "demo",
            "labName": "Példa hálózat",
            "labPath": str(LAB_DIR),
            "error": "Nem található olvasható lab.conf. Állítsd be a KATHARA_LAB_DIR változót.",
            "nodes": [
                {"name": "r1", "interfaces": ["eth0", "eth1"], "ips": {"eth0": "10.0.0.1/24"}, "status": "unknown"},
                {"name": "sw1", "interfaces": ["eth0", "eth1"], "ips": {}, "status": "unknown"},
                {"name": "pc1", "interfaces": ["eth0"], "ips": {"eth0": "10.0.0.10/24"}, "status": "unknown"},
            ],
            "links": [
                {"name": "lan0", "endpoints": [{"node": "r1", "interface": "eth0"}, {"node": "sw1", "interface": "eth0"}]},
                {"name": "lan1", "endpoints": [{"node": "sw1", "interface": "eth1"}, {"node": "pc1", "interface": "eth0"}]},
            ],
        }

    nodes: dict[str, dict] = {}
    links: dict[str, dict] = {}
    try:
        lines = conf.read_text(errors="replace").splitlines()
    except OSError as exc:
        return {
            "source": "error",
            "labName": LAB_DIR.name,
            "labPath": str(LAB_DIR),
            "error": f"A lab.conf nem olvasható: {exc}",
            "nodes": [],
            "links": [],
        }
    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        machine_match = MACHINE_LINK_RE.match(line)
        if machine_match:
            machine, interface_number, link_name = machine_match.groups()
            link_name = link_name.split("#", 1)[0].strip()
            if not link_name:
                continue
            nodes.setdefault(machine, {"name": machine, "interfaces": []})
            links.setdefault(link_name, {"name": link_name, "endpoints": []})
            links[link_name]["endpoints"].append(
                {"node": machine, "interface": f"eth{interface_number}"}
            )
            continue
        # Kathara's optional link attributes use [link_name] = value.
        attr_match = re.match(r"^\s*\[([^\]]+)\]\s*=\s*(.*?)\s*$", line)
        if attr_match:
            links.setdefault(attr_match.group(1), {"name": attr_match.group(1), "endpoints": []})

    machine_names = set(nodes)
    statuses = _container_status(machine_names)
    for node in nodes.values():
        node["ips"] = _read_machine_ips(node["name"], live=statuses.get(node["name"]) == "running")
        node["interfaces"] = sorted({
            endpoint["interface"]
            for link in links.values()
            for endpoint in link["endpoints"]
            if endpoint["node"] == node["name"]
        })
    for name, node in nodes.items():
        node["status"] = statuses.get(name, "unknown")
    return {
        "source": "kathara",
        "labName": LAB_DIR.name,
        "labPath": str(LAB_DIR),
        "error": None,
        "nodes": list(nodes.values()),
        "links": list(links.values()),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "KatharaViz/1.0"

    def _write_body(self, content: bytes) -> None:
        try:
            self.wfile.write(content)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _send_json(self, status: int, payload: dict) -> None:
        content = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self._write_body(content)

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ValueError("Érvénytelen kérésméret.") from exc
        if length < 1 or length > 32768:
            raise ValueError("A kérés legfeljebb 32 KB lehet.")
        try:
            payload = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise ValueError("Érvénytelen JSON kérés.") from exc
        if not isinstance(payload, dict):
            raise ValueError("Az API kérés objektum legyen.")
        return payload

    def _local_request(self) -> bool:
        host = self.headers.get("Host", "").split(":", 1)[0].strip("[]").lower()
        if host not in {"127.0.0.1", "localhost", "::1"}:
            return False
        origin = self.headers.get("Origin")
        return not origin or urlparse(origin).netloc.lower() == self.headers.get("Host", "").lower()

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/api/state":
            payload = json.dumps(read_lab_state(), ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self._write_body(payload)
            return
        match = re.fullmatch(r"/api/connect/([A-Za-z0-9_-]+)/output", path)
        if match:
            try:
                output, exited = read_connect_output(match.group(1))
                self._send_json(200, {"output": output, "exited": exited})
            except KeyError as exc:
                self._send_json(404, {"error": str(exc)})
            except RuntimeError as exc:
                self._send_json(503, {"error": str(exc)})
            return
        match = re.fullmatch(r"/api/check/([A-Za-z0-9_-]+)/output", path)
        if match:
            try:
                self._send_json(200, read_tests_check_output(match.group(1)))
            except KeyError as exc:
                self._send_json(404, {"error": str(exc)})
            return
        if path == "/commands.log":
            if COMMAND_LOG.is_symlink() or not COMMAND_LOG.is_file():
                self.send_error(404)
                return
            content = COMMAND_LOG.read_bytes()[-1_000_000:]
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self._write_body(content)
            return
        if path in ("/", "/index.html"):
            target = ROOT / "index.html"
        elif path in ("/app.css", "/app.js"):
            target = ROOT / path.lstrip("/")
        else:
            self.send_error(404)
            return
        if not target.is_file():
            self.send_error(404)
            return
        content = target.read_bytes()
        content_type = "text/html; charset=utf-8" if target.suffix == ".html" else (
            "text/css; charset=utf-8" if target.suffix == ".css" else "text/javascript; charset=utf-8"
        )
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self._write_body(content)

    def do_POST(self) -> None:
        if not self._local_request():
            self._send_json(403, {"error": "Csak helyi, saját eredetű kérés engedélyezett."})
            return
        path = urlparse(self.path).path
        try:
            payload = self._read_json()
            if path == "/api/execute":
                result = execute_generated(payload.get("kind"), payload.get("values"))
                self._send_json(200 if result["ok"] else 422, result)
                return
            if path == "/api/check":
                session_id = start_tests_check()
                self._send_json(201, {"sessionId": session_id})
                return
            if path == "/api/wipe":
                _stop_all_connect_shells()
                try:
                    wipe_kathara()
                except RuntimeError as exc:
                    self._send_json(503, {"error": str(exc), "shuttingDown": True})
                else:
                    self._send_json(200, {"ok": True, "shuttingDown": True})
                _schedule_server_shutdown(self.server)
                return
            if path == "/api/ping":
                result = test_ping(payload.get("source"), payload.get("target"))
                self._send_json(200, result)
                return
            if path == "/api/connect":
                session_id = start_connect(payload.get("device"))
                self._send_json(201, {"sessionId": session_id})
                return
            match = re.fullmatch(r"/api/connect/([A-Za-z0-9_-]+)/(input|close)", path)
            if match and match.group(2) == "input":
                write_connect_input(match.group(1), payload.get("data"))
                self._send_json(200, {"ok": True})
                return
            if match and match.group(2) == "close":
                stop_connect(match.group(1))
                self._send_json(200, {"ok": True})
                return
            self._send_json(404, {"error": "Ismeretlen API útvonal."})
        except ValueError as exc:
            self._send_json(400, {"error": str(exc)})
        except KeyError as exc:
            self._send_json(404, {"error": str(exc)})
        except RuntimeError as exc:
            self._send_json(503, {"error": str(exc)})
        except OSError as exc:
            self._send_json(500, {"error": f"A művelet nem hajtható végre: {exc}"})

    def log_message(self, fmt: str, *args) -> None:
        print(f"[http] {self.address_string()} - {fmt % args}")


if __name__ == "__main__":
    try:
        lab_dir = _require_lab_directory()
    except RuntimeError as exc:
        raise SystemExit(str(exc)) from exc
    _install_shutdown_signal_handlers()
    try:
        if _safe_lab_file(lab_dir / "lab.conf") and (lab_dir.parent / "tests.py").is_file():
            CHECK_CODE = prompt_check_code()
        start_lab()
    except RuntimeError as exc:
        raise SystemExit(str(exc)) from exc
    print(f"Kathará Topológia: http://{HOST}:{PORT}")
    print(f"Labor könyvtár: {lab_dir}")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("Leállítás kérése Ctrl+C-vel.", flush=True)
    finally:
        server.server_close()
