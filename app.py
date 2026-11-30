#!/usr/bin/env python3
"""Read-only Kathara topology viewer and network command generator."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))
LAB_DIR = Path(os.environ.get("KATHARA_LAB_DIR", ROOT)).expanduser().resolve()
MACHINE_LINK_RE = re.compile(r"^\s*([A-Za-z0-9_.-]+)\[(\d+)\]\s*=\s*(.*?)\s*$")
IP_COMMAND_RE = re.compile(
    r"\bip\s+(?:addr(?:ess)?\s+add)\s+"
    r"(\d{1,3}(?:\.\d{1,3}){3}(?:/\d{1,2})?)\s+dev\s+([A-Za-z0-9_.:-]+)"
)
IFCONFIG_RE = re.compile(
    r"\bifconfig\s+([A-Za-z0-9_.:-]+)\s+"
    r"(\d{1,3}(?:\.\d{1,3}){3}(?:/\d{1,2})?)"
)


def _safe_lab_file(path: Path) -> bool:
    try:
        path.resolve().relative_to(LAB_DIR)
        return path.is_file() and path.stat().st_size <= 1_000_000
    except (OSError, ValueError):
        return False


def _read_machine_ips(machine: str) -> dict[str, str]:
    result: dict[str, str] = {}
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


def _container_status(machine_names: set[str], lab_name: str) -> dict[str, str]:
    """Read Docker inventory only; never start, stop, or modify containers."""
    if not machine_names or not shutil.which("docker"):
        return {}
    try:
        proc = subprocess.run(
            ["docker", "ps", "-a", "--format", "{{json .}}"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return {}
    if proc.returncode:
        return {}
    statuses: dict[str, str] = {}
    for line in proc.stdout.splitlines():
        try:
            container = json.loads(line)
        except json.JSONDecodeError:
            continue
        name = str(container.get("Names", ""))
        state = str(container.get("State", "unknown"))
        lowered = name.lower()
        if lab_name.lower() not in lowered:
            continue
        for machine in machine_names:
            if re.search(rf"(?<![a-z0-9]){re.escape(machine.lower())}(?![a-z0-9])", lowered):
                statuses[machine] = state
    return statuses


def read_lab_state() -> dict:
    """Parse lab.conf and discover matching read-only container status."""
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
    for node in nodes.values():
        node["ips"] = _read_machine_ips(node["name"])
        node["interfaces"] = sorted({
            endpoint["interface"]
            for link in links.values()
            for endpoint in link["endpoints"]
            if endpoint["node"] == node["name"]
        })
    statuses = _container_status(machine_names, LAB_DIR.name)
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

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/api/state":
            payload = json.dumps(read_lab_state(), ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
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
        self.wfile.write(content)

    def log_message(self, fmt: str, *args) -> None:
        print(f"[http] {self.address_string()} - {fmt % args}")


if __name__ == "__main__":
    print(f"Kathará Topológia — csak olvasás: http://{HOST}:{PORT}")
    print(f"Labor könyvtár: {LAB_DIR}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
