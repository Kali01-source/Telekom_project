const $ = (selector) => document.querySelector(selector);
let state = { nodes: [], links: [], source: "demo" };
let activeType = "ipv4";
let pickingDevice = false;
let extraTopologyHeight = 0;

const forms = {
  ipv4: {
    fields: [
      { key: "device", label: "Célgép", type: "node", value: "r1" },
      { key: "interface", label: "Interfész", placeholder: "eth0", value: "eth0" },
      { key: "mode", label: "Címzés módja", type: "select", options: [["static", "Statikus"], ["dhcp", "DHCP"]] },
      { key: "address", label: "IPv4 cím / prefix", placeholder: "192.168.10.1/24", value: "192.168.10.1/24", help: "CIDR prefix: például /24 (255.255.255.0)." },
    ],
  },
  route: { fields: [
    { key: "device", label: "Célgép", type: "node", value: "r1" },
    { key: "destination", label: "Célhálózat", placeholder: "10.10.0.0/16", value: "10.10.0.0/16" },
    { key: "gateway", label: "Következő ugrás", placeholder: "192.168.1.1", value: "192.168.1.1" },
    { key: "interface", label: "Interfész (opcionális)", placeholder: "eth0", value: "" },
  ] },
  firewall: { fields: [
    { key: "device", label: "Célgép", type: "node", value: "r1" },
    { key: "chain", label: "Lánc", type: "select", options: [["INPUT", "INPUT"], ["OUTPUT", "OUTPUT"], ["FORWARD", "FORWARD"]] },
    { key: "action", label: "Művelet", type: "select", options: [["ACCEPT", "Engedélyezés"], ["DROP", "Eldobás"], ["REJECT", "Elutasítás"]] },
    { key: "protocol", label: "Protokoll", type: "select", options: [["", "Bármely"], ["tcp", "TCP"], ["udp", "UDP"], ["icmp", "ICMP"]] },
    { key: "port", label: "Célport (opcionális)", placeholder: "22", value: "" },
    { key: "source", label: "Forrás (opcionális)", placeholder: "192.168.1.0/24", value: "" },
  ] },
  nat: { fields: [
    { key: "device", label: "Célgép", type: "node", value: "r1" },
    { key: "interface", label: "Kimenő interfész", placeholder: "eth0", value: "eth0" },
    { key: "source", label: "Belső hálózat (opcionális)", placeholder: "192.168.1.0/24", value: "" },
  ] },
  forward: { fields: [
    { key: "device", label: "Célgép", type: "node", value: "r1" },
    { key: "protocol", label: "Protokoll", type: "select", options: [["tcp", "TCP"], ["udp", "UDP"]] },
    { key: "externalPort", label: "Külső port", placeholder: "8080", value: "8080" },
    { key: "target", label: "Belső cím:port", placeholder: "192.168.1.10:80", value: "192.168.1.10:80" },
    { key: "interface", label: "WAN interfész (opcionális)", placeholder: "eth0", value: "" },
  ] },
  stp: { fields: [
    { key: "device", label: "Célgép", type: "node", value: "sw1" },
    { key: "bridge", label: "Bridge név", placeholder: "br0", value: "br0" },
    { key: "interfaces", label: "Bridge interfészek", placeholder: "eth0 eth1", value: "eth0 eth1", help: "Szóközzel elválasztva." },
  ] },
  ospf: { fields: [
    { key: "device", label: "Célgép (FRRouting)", type: "node", value: "r1" },
    { key: "process", label: "OSPF folyamat", placeholder: "1", value: "1" },
    { key: "network", label: "Hirdetett hálózat", placeholder: "10.0.0.0/8", value: "10.0.0.0/8" },
    { key: "area", label: "Area ID", placeholder: "0.0.0.0", value: "0.0.0.0" },
    { key: "routerId", label: "Router ID (opcionális)", placeholder: "1.1.1.1", value: "" },
  ] },
  dns: { fields: [
    { key: "device", label: "Célgép", type: "node", value: "pc1" },
    { key: "interface", label: "Interfész", placeholder: "eth0", value: "eth0" },
    { key: "server", label: "DNS szerver IPv4", placeholder: "1.1.1.1", value: "1.1.1.1" },
    { key: "search", label: "Keresési tartomány (opcionális)", placeholder: "lab.local", value: "" },
  ] },
};

function esc(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}
function machineOptions(selected) {
  const nodes = state.nodes.length ? state.nodes : [{ name: "r1" }, { name: "pc1" }, { name: "sw1" }];
  return nodes.map((node) => `<option value="${esc(node.name)}" ${node.name === selected ? "selected" : ""}>${esc(node.name)}</option>`).join("");
}
function updateDeviceOptions() {
  const select = document.querySelector('#config-form [name="device"]');
  if (!select) return;
  const previous = select.value;
  select.innerHTML = machineOptions(previous);
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
}
function renderForm(type) {
  pickingDevice = false;
  activeType = type;
  document.querySelectorAll(".config-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.type === type));
  const config = forms[type];
  $("#config-form").innerHTML = `<div class="fields">${config.fields.map((field) => {
    const cls = field.help ? "field full" : "field";
    let input;
    if (field.type === "select") input = `<select id="f-${field.key}" name="${field.key}">${field.options.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("")}</select>`;
    else if (field.type === "node") input = `<div class="device-field-control"><select id="f-${field.key}" name="${field.key}">${machineOptions(field.value)}</select><button class="pick-device-button" type="button" data-pick-device="${field.key}">Kijelölés az ábrán</button></div>`;
    else input = `<input id="f-${field.key}" name="${field.key}" placeholder="${esc(field.placeholder || "")}" value="${esc(field.value || "")}" spellcheck="false">`;
    return `<div class="${cls}"><label for="f-${field.key}">${esc(field.label)}</label>${input}${field.help ? `<small>${esc(field.help)}</small>` : ""}</div>`;
  }).join("")}</div><p id="device-picker-status" class="device-picker-status" role="status" hidden></p><div class="generate-row"><button type="submit" class="generate-button">Parancs generálása</button><span class="validation" id="validation" role="alert"></span></div>`;
  $("#command-result").textContent = "Töltsd ki a mezőket, majd generáld le a kézzel futtatható parancsot.";
  setDevicePicker(false);
}
function setDevicePicker(active, message = "") {
  pickingDevice = active;
  if (active && selectedNode) clearSelection();
  const svg = $("#topology");
  svg.classList.toggle("picking-device", active);
  svg.querySelectorAll(".topology-node").forEach((node) => node.classList.toggle("pick-target", active));
  const button = document.querySelector("[data-pick-device]");
  const status = $("#device-picker-status");
  if (button) {
    button.textContent = active ? "Mégse" : "Kijelölés az ábrán";
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  if (status) {
    status.hidden = !active;
    status.textContent = active ? (message || "Kattints egy eszközre a topológián. Esc vagy háttérkattintás: mégse.") : "";
  }
}
function chooseDevice(name) {
  const select = document.querySelector('#config-form [name="device"]');
  if (!select || ![...select.options].some((option) => option.value === name)) {
    setDevicePicker(false);
    return;
  }
  select.value = name;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  setDevicePicker(false);
  $("#node-tooltip").hidden = true;
}
function getValues(form) {
  return Object.fromEntries(new FormData(form).entries());
}
function validInterface(value) {
  return /^[A-Za-z0-9_.:-]{1,15}$/.test(value);
}
function ipv4(value, cidr = false) {
  const parts = value.split("/");
  if (parts.length > (cidr ? 2 : 1) || (cidr && parts.length !== 2)) return false;
  const octets = parts[0].split(".");
  if (octets.length !== 4 || octets.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
  return !cidr || (/^\d{1,2}$/.test(parts[1]) && Number(parts[1]) <= 32);
}
function requireValue(value, label) {
  if (!value || /[\s;&|`$<>]/.test(value)) throw new Error(`${label}: adj meg egy érvényes értéket.`);
}
function port(value, label) {
  if (!/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535) throw new Error(`${label}: 1 és 65535 közötti port szükséges.`);
}
function generate(type, v) {
  const iface = (key = "interface") => {
    requireValue(v[key], "Interfész");
    if (!validInterface(v[key])) throw new Error("Érvénytelen interfésznév.");
    return v[key];
  };
  const target = () => { requireValue(v.device, "Célgép"); return `# Futtatás a(z) ${v.device} gépen`; };
  if (type === "ipv4") {
    const name = iface();
    if (v.mode === "dhcp") return `${target()}\nudhcpc -i ${name}`;
    requireValue(v.address, "IPv4 cím");
    if (!ipv4(v.address, true)) throw new Error("IPv4 cím/prefix formátum szükséges (például 192.168.1.10/24).");
    return `${target()}\nip link set dev ${name} up\nip addr add ${v.address} dev ${name}`;
  }
  if (type === "route") {
    requireValue(v.destination, "Célhálózat"); requireValue(v.gateway, "Következő ugrás");
    if (!ipv4(v.destination, true) || !ipv4(v.gateway)) throw new Error("Érvényes IPv4 CIDR célhálózat és IPv4 gateway szükséges.");
    const via = v.interface ? ` dev ${iface()}` : "";
    return `${target()}\nip route add ${v.destination} via ${v.gateway}${via}`;
  }
  if (type === "firewall") {
    if (v.port) port(v.port, "Célport");
    if (v.port && !["tcp", "udp"].includes(v.protocol)) throw new Error("Portszabályhoz TCP vagy UDP protokollt válassz.");
    if (v.source && !ipv4(v.source, true)) throw new Error("A forrás érvényes IPv4 CIDR legyen.");
    const parts = ["iptables -A", v.chain, v.protocol ? `-p ${v.protocol}` : "", v.source ? `-s ${v.source}` : "", v.port ? `--dport ${v.port}` : "", "-j", v.action].filter(Boolean);
    return `${target()}\n${parts.join(" ")}`;
  }
  if (type === "nat") {
    const name = iface();
    if (v.source && !ipv4(v.source, true)) throw new Error("A belső hálózat érvényes IPv4 CIDR legyen.");
    return `${target()}\n# IPv4 továbbítás engedélyezése (futásidejű beállítás)\nsysctl -w net.ipv4.ip_forward=1\niptables -t nat -A POSTROUTING${v.source ? ` -s ${v.source}` : ""} -o ${name} -j MASQUERADE`;
  }
  if (type === "forward") {
    port(v.externalPort, "Külső port");
    const [address, targetPort, extra] = v.target.split(":");
    if (extra !== undefined || !ipv4(address) || !/^\d{1,5}$/.test(targetPort || "") || Number(targetPort) < 1 || Number(targetPort) > 65535) throw new Error("A cél IPv4:port formátumú legyen (például 192.168.1.10:80).");
    const input = v.interface ? ` -i ${iface()}` : "";
    return `${target()}\nsysctl -w net.ipv4.ip_forward=1\niptables -t nat -A PREROUTING${input} -p ${v.protocol} --dport ${v.externalPort} -j DNAT --to-destination ${address}:${targetPort}\niptables -A FORWARD -p ${v.protocol} -d ${address} --dport ${targetPort} -j ACCEPT`;
  }
  if (type === "stp") {
    requireValue(v.bridge, "Bridge név");
    if (!validInterface(v.bridge) || !v.interfaces.trim()) throw new Error("Érvényes bridge és legalább egy interfész szükséges.");
    const interfaces = v.interfaces.trim().split(/\s+/);
    if (interfaces.some((name) => !validInterface(name))) throw new Error("Érvénytelen interfésznév.");
    return `${target()}\nip link add name ${v.bridge} type bridge stp_state 1\n${interfaces.map((name) => `ip link set dev ${name} master ${v.bridge}`).join("\n")}\nip link set dev ${v.bridge} up`;
  }
  if (type === "ospf") {
    requireValue(v.process, "OSPF folyamat"); requireValue(v.network, "Hirdetett hálózat"); requireValue(v.area, "Area ID");
    if (!/^\d+$/.test(v.process) || !ipv4(v.network, true) || !ipv4(v.area) || (v.routerId && !ipv4(v.routerId))) throw new Error("Ellenőrizd a process ID-t, az IPv4 CIDR hálózatot és az area/router ID IPv4 címeket.");
    return `${target()}\n# FRRouting vtysh – a gépen az FRR-nek telepítve kell lennie\nvtysh <<'EOF'\nconfigure terminal\nrouter ospf ${v.process}\n${v.routerId ? ` ospf router-id ${v.routerId}\n` : ""} network ${v.network} area ${v.area}\nend\nwrite memory\nEOF`;
  }
  if (type === "dns") {
    requireValue(v.server, "DNS szerver");
    if (!ipv4(v.server)) throw new Error("Érvényes IPv4 DNS szerver szükséges.");
    if (v.search && !/^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*$/.test(v.search)) throw new Error("Érvényes DNS keresési tartomány szükséges.");
    const search = v.search ? `\nresolvectl domain ${iface("interface")} ${v.search}` : "";
    return `${target()}\nresolvectl dns ${iface()} ${v.server}${search}`;
  }
  return "";
}

$("#config-nav").addEventListener("click", (event) => {
  const tab = event.target.closest("[data-type]");
  if (tab) renderForm(tab.dataset.type);
});
$("#config-form").addEventListener("click", (event) => {
  const button = event.target.closest("[data-pick-device]");
  if (button) setDevicePicker(!pickingDevice);
});
$("#config-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const message = $("#validation");
  message.textContent = "";
  try { $("#command-result").textContent = generate(activeType, getValues(event.currentTarget)); }
  catch (error) { message.textContent = error.message; }
});
$("#copy-command").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("#command-result").textContent);
    $("#copy-command span").textContent = "Másolva";
    setTimeout(() => { $("#copy-command span").textContent = "Másolás"; }, 1200);
  } catch { $("#copy-command span").textContent = "Nem sikerült"; }
});

function renderTopology() {
  const svg = $("#topology");
  const wrap = $("#topology-wrap");
  const width = Math.max(wrap.clientWidth, 1);
  const narrow = width < 620;
  const nodes = state.nodes;
  const links = state.links;
  const currentLayout = narrow ? "vertical" : "grid";
  if (topologyLayoutMode !== currentLayout) {
    nodePositions.clear();
    extraTopologyHeight = 0;
    wrap.style.height = "";
    svg.style.height = "";
    topologyLayoutMode = currentLayout;
  }
  wrap.style.height = "";
  svg.style.height = "";
  const baseHeight = narrow ? Math.max(wrap.clientHeight, nodes.length * 170 + 80) : wrap.clientHeight;
  const height = baseHeight + extraTopologyHeight;
  wrap.style.height = `${height}px`;
  svg.style.height = `${height}px`;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  if (selectedNode && !nodes.some((node) => node.name === selectedNode)) selectedNode = null;
  $("#node-tooltip").hidden = true;
  $("#empty-state").hidden = nodes.length !== 0;
  const getPosition = (name) => {
    const position = nodePositions.get(name);
    return position ? { x: position.x * width, y: position.y * height } : null;
  };
  for (const [index, node] of nodes.entries()) {
    if (!nodePositions.has(node.name)) {
      if (narrow) {
        nodePositions.set(node.name, { x: .5, y: (index + 1) / (nodes.length + 1) });
      } else {
        const columns = Math.min(4, Math.max(1, nodes.length));
        const rows = Math.ceil(nodes.length / columns);
        const row = Math.floor(index / columns), column = index % columns;
        nodePositions.set(node.name, { x: (column + 1) / (columns + 1), y: (row + 1) / (rows + 1) });
      }
    }
  }
  for (const name of nodePositions.keys()) {
    if (!nodes.some((node) => node.name === name)) nodePositions.delete(name);
  }
  const positions = new Map(nodes.map((node) => [node.name, getPosition(node.name)]));
  const edgeParts = [];
  const labelParts = [];
  const nodeParts = [];
  const nodeByName = new Map(nodes.map((node) => [node.name, node]));
  for (const link of links) {
    const endpoints = link.endpoints.filter((endpoint) => positions.has(endpoint.node));
    for (let i = 0; i < endpoints.length - 1; i++) {
      const a = endpoints[i], b = endpoints[i + 1], p1 = positions.get(a.node), p2 = positions.get(b.node);
      edgeParts.push(`<g class="topology-edge" data-from="${esc(a.node)}" data-to="${esc(b.node)}">
        <line stroke="#50736e" stroke-width="2"/>
      </g>`);
      labelParts.push(`<g class="endpoint-label" data-from="${esc(a.node)}" data-to="${esc(b.node)}" data-node="${esc(a.node)}" data-interface="${esc(a.interface)}" data-ip="${esc(nodeByName.get(a.node)?.ips?.[a.interface] || "")}" data-side="a">
          <rect y="-17" height="34" rx="6"/>
          <text class="endpoint-node-label" text-anchor="middle" y="-14">${esc(a.node)}</text>
          <text class="interface-label" text-anchor="middle" y="-3">${esc(a.interface)}</text>
          <text class="ip-label" text-anchor="middle" y="11">${esc(nodeByName.get(a.node)?.ips?.[a.interface] || "IP nem ismert")}</text>
        </g>
        <g class="endpoint-label" data-from="${esc(a.node)}" data-to="${esc(b.node)}" data-node="${esc(b.node)}" data-interface="${esc(b.interface)}" data-ip="${esc(nodeByName.get(b.node)?.ips?.[b.interface] || "")}" data-side="b">
          <rect y="-17" height="34" rx="6"/>
          <text class="endpoint-node-label" text-anchor="middle" y="-14">${esc(b.node)}</text>
          <text class="interface-label" text-anchor="middle" y="-3">${esc(b.interface)}</text>
          <text class="ip-label" text-anchor="middle" y="11">${esc(nodeByName.get(b.node)?.ips?.[b.interface] || "IP nem ismert")}</text>
        </g>`);
    }
  }
  for (const node of nodes) {
    const status = node.status || "unknown";
    const color = status === "running" ? "#51d5b2" : status === "exited" || status === "dead" ? "#f27474" : "#82909b";
    nodeParts.push(`<g class="topology-node" data-node="${esc(node.name)}" role="button" tabindex="0" aria-label="${esc(node.name)} eszköz; kattints az elérhetőség vizsgálatához, húzd az áthelyezéshez">
      <circle class="node-halo" r="44" fill="transparent"/>
      <circle class="node-circle" r="34" fill="#1e3037" stroke="${color}" stroke-width="2"/>
      <circle cx="23" cy="-23" r="5" fill="${color}"/>
      <text y="4" text-anchor="middle" fill="#e8f0f2" font-size="12" font-weight="600">${esc(node.name)}</text>
    </g>`);
  }
  svg.innerHTML = `${edgeParts.join("")}${nodeParts.join("")}${labelParts.join("")}`;
  updateTopologyGeometry();
  updateReachabilityView();
  if (pickingDevice) setDevicePicker(true);
}

const nodePositions = new Map();
let topologyLayoutMode = null;
let selectedNode = null;
let dragState = null;

function updateTopologyGeometry(expandAttempts = 0) {
  const svg = $("#topology");
  const viewBox = svg.viewBox.baseVal;
  svg.querySelectorAll(".topology-node").forEach((group) => {
    const position = nodePositions.get(group.dataset.node);
    if (position) group.setAttribute("transform", `translate(${position.x * viewBox.width} ${position.y * viewBox.height})`);
  });
  svg.querySelectorAll(".topology-edge").forEach((group) => {
    const from = nodePositions.get(group.dataset.from), to = nodePositions.get(group.dataset.to);
    if (!from || !to) return;
    const x1 = from.x * viewBox.width, y1 = from.y * viewBox.height;
    const x2 = to.x * viewBox.width, y2 = to.y * viewBox.height;
    const line = group.querySelector("line");
    line.setAttribute("x1", x1); line.setAttribute("y1", y1);
    line.setAttribute("x2", x2); line.setAttribute("y2", y2);
  });
  const labels = [...svg.querySelectorAll(".endpoint-label")];
  const labelPositions = [];
  const nodes = [...svg.querySelectorAll(".topology-node")].map((node) => {
    const position = nodePositions.get(node.dataset.node);
    return position && { x: position.x * viewBox.width, y: position.y * viewBox.height };
  }).filter(Boolean);
  const endpointsPerNode = new Map();
  for (const label of labels) endpointsPerNode.set(label.dataset.node, (endpointsPerNode.get(label.dataset.node) || 0) + 1);
  labels.sort((a, b) => endpointsPerNode.get(b.dataset.node) - endpointsPerNode.get(a.dataset.node));

  const overlaps = (rect, other) =>
    rect.left < other.right + 8 && rect.right + 8 > other.left &&
    rect.top < other.bottom + 8 && rect.bottom + 8 > other.top;
  const hitsNode = (rect, point) => {
    const nearestX = Math.max(rect.left, Math.min(point.x, rect.right));
    const nearestY = Math.max(rect.top, Math.min(point.y, rect.bottom));
    return (nearestX - point.x) ** 2 + (nearestY - point.y) ** 2 < 48 ** 2;
  };
  const deferred = [];
  for (const label of labels) {
    const from = nodePositions.get(label.dataset.from), to = nodePositions.get(label.dataset.to);
    if (!from || !to) continue;
    const x1 = from.x * viewBox.width, y1 = from.y * viewBox.height;
    const x2 = to.x * viewBox.width, y2 = to.y * viewBox.height;
    const dx = x2 - x1, dy = y2 - y1;
    const length = Math.hypot(dx, dy) || 1;
    const ipText = label.querySelector(".ip-label").textContent;
    const desiredWidth = Math.max(100, Math.min(176, Math.max(label.dataset.interface.length * 6, ipText.length * 6.2) + 18));
    const labelWidth = Math.min(desiredWidth, viewBox.width * .42);
    label.querySelector("rect").setAttribute("x", -labelWidth / 2);
    label.querySelector("rect").setAttribute("width", labelWidth);
    const start = label.dataset.side === "a";
    const ratio = start ? .2 : .8;
    const nodePoint = start ? { x: x1, y: y1 } : { x: x2, y: y2 };
    const otherPoint = start ? { x: x2, y: y2 } : { x: x1, y: y1 };
    const baseAngle = Math.atan2(otherPoint.y - nodePoint.y, otherPoint.x - nodePoint.x);
    const width = labelWidth, height = 34;
    const insideBounds = (point) =>
      point.x >= width / 2 + 6 && point.x <= viewBox.width - width / 2 - 6 &&
      point.y >= height / 2 + 6 && point.y <= viewBox.height - height / 2 - 6;
    const candidates = [];
    for (const t of [ratio, .14, .28, .36]) {
      for (const side of [-1, 1]) {
        const offset = height / 2 + 12;
        candidates.push({
          x: x1 + dx * t + (-dy / length) * offset * side,
          y: y1 + dy * t + (dx / length) * offset * side,
        });
      }
    }
    const angles = [];
    for (let degree = 0; degree < 360; degree += 22.5) angles.push((degree * Math.PI) / 180);
    angles.sort((a, b) =>
      Math.abs(Math.atan2(Math.sin(a - baseAngle), Math.cos(a - baseAngle))) -
      Math.abs(Math.atan2(Math.sin(b - baseAngle), Math.cos(b - baseAngle)))
    );
    for (const radius of [82, 112, 145, 180, 220]) {
      for (const angle of angles) {
        candidates.push({ x: nodePoint.x + Math.cos(angle) * radius, y: nodePoint.y + Math.sin(angle) * radius });
      }
    }
    let chosen = null;
    const isFree = (point) => {
      if (!insideBounds(point)) return false;
      const rect = { left: point.x - width / 2, right: point.x + width / 2, top: point.y - height / 2, bottom: point.y + height / 2 };
      if (nodes.some((circle) => hitsNode(rect, circle)) || labelPositions.some((placed) => overlaps(rect, placed))) return false;
      return rect;
    };
    for (const point of candidates) {
      const rect = isFree(point);
      if (rect) {
        chosen = { ...point, rect };
        break;
      }
    }
    if (!chosen) {
      deferred.push({ label, width, height });
      continue;
    }
    labelPositions.push(chosen.rect);
    label.setAttribute("transform", `translate(${chosen.x} ${chosen.y})`);
  }
  if (deferred.length && expandAttempts === 0) {
    const previousHeight = viewBox.height;
    const maxNodeY = Math.max(0, ...nodes.map((node) => node.y));
    const maxLabelBottom = Math.max(0, ...labelPositions.map((placed) => placed.bottom));
    const neededBottom = Math.max(
      maxNodeY + 79 + deferred.length * 56,
      maxLabelBottom + 31 + deferred.length * 56
    );
    const nextHeight = Math.max(previousHeight + deferred.length * 48 + 100, neededBottom + 25);
    const growth = nextHeight - previousHeight;
    for (const position of nodePositions.values()) position.y *= previousHeight / nextHeight;
    extraTopologyHeight += growth;
    $("#topology-wrap").style.height = `${nextHeight}px`;
    svg.style.height = `${nextHeight}px`;
    svg.setAttribute("viewBox", `0 0 ${viewBox.width} ${nextHeight}`);
    updateTopologyGeometry(1);
    return;
  }
  if (deferred.length) {
    const maxNodeY = Math.max(0, ...nodes.map((node) => node.y));
    const maxLabelBottom = Math.max(0, ...labelPositions.map((placed) => placed.bottom));
    let y = Math.max(maxNodeY + 79, maxLabelBottom + 31);
    const x = viewBox.width / 2;
    for (const { label, width } of deferred) {
      const fallbackWidth = Math.min(viewBox.width * .42, Math.max(width, label.dataset.node.length * 6 + 18));
      label.classList.add("fallback");
      label.querySelector("rect").setAttribute("x", -fallbackWidth / 2);
      label.querySelector("rect").setAttribute("width", fallbackWidth);
      label.querySelector(".endpoint-node-label").setAttribute("y", "-14");
      label.querySelector(".interface-label").setAttribute("y", "0");
      label.querySelector(".ip-label").setAttribute("y", "14");
      label.setAttribute("transform", `translate(${x} ${y})`);
      labelPositions.push({ left: x - fallbackWidth / 2, right: x + fallbackWidth / 2, top: y - 23, bottom: y + 23 });
      y += 56;
    }
    const requiredHeight = y + 8;
    if (requiredHeight > viewBox.height) {
      const previousHeight = viewBox.height;
      const growth = requiredHeight - previousHeight;
      for (const position of nodePositions.values()) position.y *= previousHeight / requiredHeight;
      extraTopologyHeight += growth;
      $("#topology-wrap").style.height = `${requiredHeight}px`;
      svg.style.height = `${requiredHeight}px`;
      svg.setAttribute("viewBox", `0 0 ${viewBox.width} ${requiredHeight}`);
      updateTopologyGeometry(1);
    }
  }
}

function connectedNodes(source) {
  const visited = new Set([source]);
  const queue = [source];
  while (queue.length) {
    const current = queue.shift();
    for (const link of state.links) {
      const connected = link.endpoints.filter((endpoint) => endpoint.node !== current).map((endpoint) => endpoint.node);
      if (link.endpoints.some((endpoint) => endpoint.node === current)) {
        for (const name of connected) {
          if (!visited.has(name)) {
            visited.add(name);
            queue.push(name);
          }
        }
      }
    }
  }
  return visited;
}

function updateReachabilityView() {
  const svg = $("#topology");
  const reachability = $("#reachability");
  const reachableNodes = selectedNode ? connectedNodes(selectedNode) : new Set();
  svg.querySelectorAll(".topology-node").forEach((group) => {
    group.classList.toggle("selected", group.dataset.node === selectedNode);
    group.classList.toggle("unreachable", Boolean(selectedNode) && !reachableNodes.has(group.dataset.node));
  });
  svg.querySelectorAll(".topology-edge, .endpoint-label").forEach((group) => {
    const reachable = !selectedNode || (reachableNodes.has(group.dataset.from) && reachableNodes.has(group.dataset.to));
    group.classList.toggle("unreachable", !reachable);
  });
  if (!selectedNode) {
    reachability.hidden = true;
    reachability.textContent = "";
    return;
  }
  const destinations = state.nodes.filter((node) => node.name !== selectedNode);
  const ok = destinations.filter((node) => reachableNodes.has(node.name)).map((node) => node.name);
  const failed = destinations.filter((node) => !reachableNodes.has(node.name)).map((node) => node.name);
  reachability.hidden = false;
  reachability.innerHTML = `<strong>Elérhetőség: ${esc(selectedNode)}</strong><span>${ok.length ? `Ping útvonal (topológia alapján): ${esc(selectedNode)} → ${ok.map(esc).join(", ")}` : "Nincs elérhető cél eszköz."}</span>${failed.length ? `<span class="unreachable-label">Nem elérhető: ${failed.map(esc).join(", ")}</span>` : ""}<small>Szimulált kapcsolat a labor linkjei alapján; valódi ping nem fut.</small>`;
}

function showNodeTooltip(name, event) {
  const node = state.nodes.find((item) => item.name === name);
  if (!node) return;
  const links = state.links.filter((link) => link.endpoints.some((endpoint) => endpoint.node === name));
  const addresses = Object.entries(node.ips || {}).map(([iface, ip]) => `${iface}: ${ip}`);
  const tooltip = $("#node-tooltip");
  const status = node.status === "running" ? "Fut" : node.status === "exited" || node.status === "dead" ? "Leállítva" : "Ismeretlen állapot";
  tooltip.innerHTML = `<strong>${esc(node.name)}</strong><span>Állapot: ${status}</span><span>Csatlakozók: ${esc((node.interfaces || []).join(", ") || "nincs")}</span><span>IP-címek: ${addresses.length ? addresses.map(esc).join("<br>") : "nincs ismert IP"}</span><span>Kapcsolatok: ${links.length ? links.map((link) => esc(link.name)).join(", ") : "nincs"}</span>`;
  const bounds = $("#topology-wrap").getBoundingClientRect();
  const x = Math.min(Math.max(event.clientX - bounds.left + 12, 8), bounds.width - 230);
  const y = Math.min(Math.max(event.clientY - bounds.top + 12, 8), bounds.height - 135);
  tooltip.style.left = `${x}px`;
  tooltip.style.top = `${y}px`;
  tooltip.hidden = false;
}

function clearSelection() {
  selectedNode = null;
  $("#node-tooltip").hidden = true;
  updateReachabilityView();
}

$("#topology").addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  if (pickingDevice) return;
  const node = event.target.closest(".topology-node");
  if (!node) return;
  event.preventDefault();
  const point = nodePositions.get(node.dataset.node);
  dragState = { name: node.dataset.node, startX: event.clientX, startY: event.clientY, moved: false };
  node.setPointerCapture?.(event.pointerId);
  if (point) node.classList.add("dragging");
});
$("#topology").addEventListener("pointermove", (event) => {
  if (dragState) {
    const bounds = $("#topology").getBoundingClientRect();
    const viewBox = $("#topology").viewBox.baseVal;
    const dx = (event.clientX - dragState.startX) / bounds.width;
    const dy = (event.clientY - dragState.startY) / bounds.height;
    if (!dragState.moved && Math.hypot(dx * bounds.width, dy * bounds.height) < 4) return;
    dragState.moved = true;
    const current = nodePositions.get(dragState.name);
    current.x = Math.min(.95, Math.max(.05, current.x + dx));
    current.y = Math.min(.95, Math.max(.05, current.y + dy));
    dragState.startX = event.clientX;
    dragState.startY = event.clientY;
    updateTopologyGeometry();
    $("#node-tooltip").hidden = true;
    return;
  }
  const node = event.target.closest(".topology-node");
  if (node) showNodeTooltip(node.dataset.node, event);
  else $("#node-tooltip").hidden = true;
});
$("#topology").addEventListener("pointerup", (event) => {
  if (!dragState) return;
  const { name, moved } = dragState;
  $("#topology").querySelector(`[data-node="${CSS.escape(name)}"]`)?.classList.remove("dragging");
  dragState = null;
  if (!moved) {
    selectedNode = selectedNode === name ? null : name;
    updateReachabilityView();
  }
});
$("#topology").addEventListener("pointercancel", () => {
  if (dragState) $("#topology").querySelector(`[data-node="${CSS.escape(dragState.name)}"]`)?.classList.remove("dragging");
  dragState = null;
});
$("#topology-wrap").addEventListener("pointerleave", () => {
  if (!dragState) $("#node-tooltip").hidden = true;
});
$("#topology").addEventListener("click", (event) => {
  const node = event.target.closest(".topology-node");
  if (node && pickingDevice) {
    event.preventDefault();
    event.stopPropagation();
    chooseDevice(node.dataset.node);
    return;
  }
  if (!node && pickingDevice) {
    setDevicePicker(false);
    return;
  }
  if (!node) clearSelection();
});
$("#topology").addEventListener("keydown", (event) => {
  const node = event.target.closest(".topology-node");
  if (node && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    if (pickingDevice) {
      chooseDevice(node.dataset.node);
      return;
    }
    selectedNode = selectedNode === node.dataset.node ? null : node.dataset.node;
    updateReachabilityView();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (pickingDevice) setDevicePicker(false);
    else clearSelection();
  }
});
async function refreshState() {
  try {
    const response = await fetch("/api/state", { cache: "no-store" });
    if (!response.ok) throw new Error("A helyi szerver nem válaszol.");
    state = await response.json();
    $("#lab-title").textContent = state.labName || "Topológia áttekintése";
    $("#lab-path").textContent = state.labPath || "";
    $("#connection-label").textContent = state.source === "kathara" ? "Élő laboradatok" : "Példa nézet";
    $("#notice").hidden = !state.error;
    $("#notice").textContent = state.error || "";
    renderTopology();
    updateDeviceOptions();
  } catch (error) {
    $("#connection-label").textContent = "Szerverhiba";
    $("#notice").hidden = false;
    $("#notice").textContent = error.message;
  }
}
window.addEventListener("resize", renderTopology);
renderForm("ipv4");
refreshState();
setInterval(refreshState, 5000);
