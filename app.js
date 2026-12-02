const $ = (selector) => document.querySelector(selector);
let state = { nodes: [], links: [], source: "demo" };
let activeType = "ipv4";
let pickingDevice = false;
let pickingConnect = false;
let pingPickStep = null;
let pingSource = null;
let pingResult = null;
let topologyCanvasHeight = 0;
let connectSessionId = null;
let checkSessionId = null;
let terminalPollTimer = null;
let checkPollTimer = null;
let checkPollPending = false;
let terminalRawOutput = "";
let checkRawOutput = "";
const staticIpOffsets = new Map();
const staticIpInterfaces = new Map();
const staticIpSelectedDevices = new Set();
let staticIpPicking = false;

const forms = {
  ipv4: {
    fields: [
      { key: "device", label: "Célgép", type: "node", value: "r1" },
      { key: "interface", label: "Interfész", placeholder: "eth0", value: "eth0" },
      { key: "address", label: "IPv4 cím / prefix", placeholder: "192.168.10.1/24", value: "192.168.10.1/24", help: "CIDR prefix: például /24 (255.255.255.0)." },
    ],
  },
  route: { fields: [
    { key: "device", label: "Célgép", type: "node", value: "r1" },
    { key: "destination", label: "Célhálózat vagy default", placeholder: "default vagy 10.10.0.0/16", value: "10.10.0.0/16", help: "Alapértelmezett útvonalhoz add meg: default." },
    { key: "gateway", label: "Következő ugrás", placeholder: "192.168.1.1", value: "192.168.1.1" },
    { key: "interface", label: "Interfész (opcionális)", placeholder: "eth0", value: "" },
  ] },
  autoRoute: {
    description: "Az rN nevű routerek beállított IPv4 interfészeiből felméri a hálózatokat, majd minden távoli hálózathoz a legrövidebb routerútvonalat állítja be.",
    fields: [],
  },
  firewall: { fields: [
    { key: "device", label: "Célgép", type: "node", value: "r1" },
    { key: "chain", label: "Lánc", type: "select", options: [["INPUT", "INPUT"], ["OUTPUT", "OUTPUT"], ["FORWARD", "FORWARD"]] },
    { key: "action", label: "Művelet", type: "select", options: [["ACCEPT", "Engedélyezés"], ["DROP", "Eldobás"], ["REJECT", "Elutasítás"]] },
    { key: "protocol", label: "Protokoll", type: "select", options: [["", "Bármely"], ["tcp", "TCP"], ["udp", "UDP"], ["icmp", "ICMP"]] },
    { key: "icmpType", label: "ICMP típus", type: "select", options: [["", "Bármely"], ["echo-reply", "echo-reply"]], icmpOnly: true },
    { key: "port", label: "Célport (opcionális)", placeholder: "22", value: "" },
    { key: "source", label: "Forrás IPv4/CIDR (opcionális)", placeholder: "95.140.44.2 vagy 192.168.1.0/24", value: "" },
  ] },
  nat: {
    description: 'Ha a konténer nem engedi az ip_forward futás közbeni módosítását, a lab.conf-ban állítsd be: rN[sysctl]="net.ipv4.ip_forward=1", majd indítsd újra a labort.',
    fields: [
    { key: "device", label: "Célgép", type: "node", value: "r1" },
    { key: "interface", label: "Kimenő interfész", placeholder: "eth0", value: "eth0" },
    { key: "source", label: "Belső hálózat (opcionális)", placeholder: "192.168.1.0/24", value: "" },
  ] },
  forward: {
    description: 'Ha a konténer nem engedi az ip_forward futás közbeni módosítását, a lab.conf-ban állítsd be: rN[sysctl]="net.ipv4.ip_forward=1", majd indítsd újra a labort.',
    fields: [
    { key: "device", label: "Célgép", type: "node", value: "r1" },
    { key: "protocol", label: "Protokoll", type: "select", options: [["tcp", "TCP"], ["udp", "UDP"]] },
    { key: "externalAddress", label: "Külső IPv4 cím", placeholder: "218.112.156.2", value: "218.112.156.2" },
    { key: "externalPort", label: "Külső port", placeholder: "80", value: "80" },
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
  kea: { fields: [
    { key: "device", label: "DHCP szerver gép", type: "node", value: "r3" },
    { key: "interfaces", label: "Kiszolgáló interfészek", placeholder: "eth1 eth2", value: "eth1 eth2", help: "Az interfészekről érkező klienseknek oszt IP-címet." },
    { key: "validLifetime", label: "Alapértelmezett bérleti idő (mp)", type: "number", value: "600" },
    { key: "maxValidLifetime", label: "Maximális bérleti idő (mp)", type: "number", value: "7200" },
    { key: "subnetCount", label: "Alhálózatok száma (1–3)", type: "number", min: "1", max: "3", value: "2", help: "Válaszd ki, hány alhálózatot szolgáljon ki a Kea." },
    { key: "subnet1", label: "1. alhálózat", placeholder: "172.16.0.0/24", value: "172.16.0.0/24", subnet: 1 },
    { key: "poolStart1", label: "1. pool kezdete", placeholder: "172.16.0.2", value: "172.16.0.2", subnet: 1 },
    { key: "poolEnd1", label: "1. pool vége", placeholder: "172.16.0.200", value: "172.16.0.200", subnet: 1 },
    { key: "router1", label: "1. router IPv4 címe", placeholder: "172.16.0.1", value: "172.16.0.1", subnet: 1 },
    { key: "dns1", label: "1. DNS szerverek (opcionális, vesszővel)", placeholder: "üresen hagyható", value: "", subnet: 1 },
    { key: "subnet2", label: "2. alhálózat", placeholder: "172.16.1.0/24", value: "172.16.1.0/24", subnet: 2 },
    { key: "poolStart2", label: "2. pool kezdete", placeholder: "172.16.1.2", value: "172.16.1.2", subnet: 2 },
    { key: "poolEnd2", label: "2. pool vége", placeholder: "172.16.1.200", value: "172.16.1.200", subnet: 2 },
    { key: "router2", label: "2. router IPv4 címe", placeholder: "172.16.1.1", value: "172.16.1.1", subnet: 2 },
    { key: "dns2", label: "2. DNS szerverek (opcionális, vesszővel)", placeholder: "üresen hagyható", value: "", subnet: 2 },
    { key: "subnet3", label: "3. alhálózat", placeholder: "172.16.2.0/24", value: "172.16.2.0/24", subnet: 3 },
    { key: "poolStart3", label: "3. pool kezdete", placeholder: "172.16.2.2", value: "172.16.2.2", subnet: 3 },
    { key: "poolEnd3", label: "3. pool vége", placeholder: "172.16.2.200", value: "172.16.2.200", subnet: 3 },
    { key: "router3", label: "3. router IPv4 címe", placeholder: "172.16.2.1", value: "172.16.2.1", subnet: 3 },
    { key: "dns3", label: "3. DNS szerverek (opcionális, vesszővel)", placeholder: "üresen hagyható", value: "", subnet: 3 },
  ] },
};

function esc(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}
function terminalText(raw) {
  let text = "";
  for (let i = 0; i < raw.length;) {
    const code = raw.charCodeAt(i);
    if (code === 0x1b) {
      const next = raw[i + 1];
      if (!next) break;
      if (next === "[") {
        let end = i + 2;
        while (end < raw.length && !(raw.charCodeAt(end) >= 0x40 && raw.charCodeAt(end) <= 0x7e)) end++;
        if (end === raw.length) break;
        i = end + 1;
        continue;
      }
      if (["]", "P", "X", "^", "_"].includes(next)) {
        let end = i + 2;
        let terminated = false;
        while (end < raw.length) {
          if (next === "]" && raw.charCodeAt(end) === 0x07) {
            end++;
            terminated = true;
            break;
          }
          if (raw.charCodeAt(end) === 0x1b && raw[end + 1] === "\\") {
            end += 2;
            terminated = true;
            break;
          }
          end++;
        }
        if (!terminated) break;
        i = end;
        continue;
      }
      i += 2;
      continue;
    }
    if (code === 0x07 || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      i++;
      continue;
    }
    if (raw[i] === "\r") {
      if (raw[i + 1] === "\n") {
        text += "\n";
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    text += raw[i];
    i++;
  }
  return text;
}
function machineOptions(selected) {
  const nodes = state.nodes.length ? state.nodes : [{ name: "r1" }, { name: "pc1" }, { name: "sw1" }];
  return nodes.map((node) => `<option value="${esc(node.name)}" ${node.name === selected ? "selected" : ""}>${esc(node.name)}</option>`).join("");
}
function updateDeviceOptions(selectedDevices = null) {
  const select = document.querySelector('#config-form [name="device"]');
  if (select) {
    const previous = select.value;
    select.innerHTML = machineOptions(previous);
    if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  }
  const multiSelect = $("#static-ip-devices");
  if (multiSelect) {
    const selected = selectedDevices
      ? new Set(selectedDevices)
      : new Set([...multiSelect.selectedOptions].map((option) => option.value));
    multiSelect.innerHTML = state.nodes.map((node) =>
      `<option value="${esc(node.name)}" ${selected.has(node.name) ? "selected" : ""}>${esc(node.name)}</option>`
    ).join("");
  }
}
function renderForm(type) {
  if (staticIpPicking) cancelStaticIpPicker();
  pickingDevice = false;
  activeType = type;
  document.querySelectorAll(".config-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.type === type));
  const config = forms[type];
  const description = config.description ? `<p class="panel-description">${esc(config.description)}</p>` : "";
  $("#config-form").innerHTML = `${description}<div class="fields">${config.fields.map((field) => {
    const cls = field.help ? "field full" : "field";
    let input;
    if (field.type === "select") input = `<select id="f-${field.key}" name="${field.key}">${field.options.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("")}</select>`;
    else if (field.type === "node") input = `<div class="device-field-control"><select id="f-${field.key}" name="${field.key}">${machineOptions(field.value)}</select><button class="pick-device-button" type="button" data-pick-device="${field.key}">Kijelölés az ábrán</button></div>`;
    else input = `<input id="f-${field.key}" name="${field.key}" type="${field.type === "number" ? "number" : "text"}" ${field.type === "number" ? `min="${esc(field.min || "1")}" max="${esc(field.max || "4294967295")}"` : ""} placeholder="${esc(field.placeholder || "")}" value="${esc(field.value || "")}" spellcheck="false">`;
    const subnetClass = field.subnet ? " kea-subnet-field" : "";
    const subnetData = field.subnet ? ` data-subnet="${field.subnet}"` : "";
    const icmpClass = field.icmpOnly ? " firewall-icmp-field" : "";
    const icmpData = field.icmpOnly ? " data-firewall-icmp" : "";
    return `<div class="${cls}${subnetClass}${icmpClass}"${subnetData}${icmpData}><label for="f-${field.key}">${esc(field.label)}</label>${input}${field.help ? `<small>${esc(field.help)}</small>` : ""}</div>`;
  }).join("")}</div><p id="device-picker-status" class="device-picker-status" role="status" hidden></p><div class="generate-row"><button type="button" class="copy-button static-ip-batch-button" data-static-ip-batch ${type !== "ipv4" ? "hidden" : ""}>Több eszköz statikus címzése</button><button type="submit" class="generate-button">${type === "autoRoute" ? "Útvonalak beállítása" : "Execute"}</button><span class="validation" id="validation" role="alert"></span></div>`;
  updateFirewallFields();
  updateKeaSubnetFields();
  updateStaticIpBatchButton();
  setDevicePicker(false);
}
function updateFirewallFields() {
  const field = document.querySelector("[data-firewall-icmp]");
  if (!field) return;
  const enabled = document.querySelector('#config-form [name="protocol"]')?.value === "icmp";
  field.hidden = !enabled;
  if (!enabled) field.querySelector("select").value = "";
}
function updateKeaSubnetFields() {
  const countInput = document.querySelector('#config-form [name="subnetCount"]');
  if (!countInput) return;
  const count = Number(countInput.value);
  document.querySelectorAll(".kea-subnet-field").forEach((field) => {
    field.hidden = !Number.isInteger(count) || count < 1 || count > 3 || Number(field.dataset.subnet) > count;
  });
}
$("#config-form").addEventListener("input", (event) => {
  if (event.target.name === "subnetCount") updateKeaSubnetFields();
});
$("#config-form").addEventListener("change", (event) => {
  if (event.target.name === "protocol") updateFirewallFields();
});
function updateStaticIpBatchButton() {
  const button = document.querySelector("[data-static-ip-batch]");
  if (!button) return;
  button.hidden = activeType !== "ipv4";
  button.classList.toggle("active", staticIpPicking);
  button.setAttribute("aria-pressed", String(staticIpPicking));
  button.textContent = staticIpPicking
    ? staticIpSelectedDevices.size
      ? `Címek megadása (${staticIpSelectedDevices.size})`
      : "Kijelölés mégse"
    : "Több eszköz statikus címzése";
}
function updateStaticIpPickerView() {
  const svg = $("#topology");
  svg.classList.toggle("picking-static-ip", staticIpPicking);
  svg.querySelectorAll(".topology-node").forEach((node) => {
    node.classList.toggle("static-ip-selected", staticIpSelectedDevices.has(node.dataset.node));
    node.classList.toggle("pick-target", staticIpPicking);
  });
  const status = $("#connect-picker-status");
  status.hidden = !staticIpPicking;
  status.textContent = staticIpPicking
    ? "Kattints a statikusan címzendő eszközökre. Ezután válaszd a „Címek megadása” gombot."
    : "";
  updateStaticIpBatchButton();
}
function cancelStaticIpPicker() {
  staticIpPicking = false;
  staticIpSelectedDevices.clear();
  updateStaticIpPickerView();
}
function startStaticIpPicker() {
  if (staticIpPicking) {
    if (staticIpSelectedDevices.size) {
      openStaticIpDialog([...staticIpSelectedDevices]);
    } else {
      cancelStaticIpPicker();
    }
    return;
  }
  if (pickingDevice) setDevicePicker(false);
  if (pickingConnect) setConnectPicker(false);
  if (pingPickStep) setPingPicker(false);
  staticIpSelectedDevices.clear();
  staticIpPicking = true;
  updateStaticIpPickerView();
}
function parseStaticIpNetwork(value) {
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(value.trim());
  if (!match) throw new Error("Hálózati cím/prefix formátum szükséges, például 172.23.200.0/24.");
  const octets = match[1].split(".").map(Number);
  const prefix = Number(match[2]);
  if (octets.some((octet) => octet > 255) || prefix > 30) {
    throw new Error("Érvényes IPv4 hálózat szükséges, legalább két használható címmel (/0–/30).");
  }
  const address = octets.reduce((value, octet) => value * 256 + octet, 0);
  const size = 2 ** (32 - prefix);
  const base = Math.floor(address / size) * size;
  if (address !== base) throw new Error("A megadott cím a hálózat címe legyen, ne egy eszköz címe.");
  return { base, prefix, maxHost: size - 2 };
}
function formatIPv4(address) {
  return [24, 16, 8, 0].map((shift) => Math.floor(address / (2 ** shift)) % 256).join(".");
}
function updateStaticIpPreviews(network) {
  document.querySelectorAll("[data-static-ip-offset]").forEach((input) => {
    const preview = document.querySelector(`[data-static-ip-preview="${CSS.escape(input.dataset.device)}"]`);
    const offset = Number(input.value);
    preview.textContent = Number.isInteger(offset) && offset >= 1 && offset <= network.maxHost
      ? `${formatIPv4(network.base + offset)}/${network.prefix}`
      : "Érvénytelen hostrész";
  });
}
function renderStaticIpAssignments() {
  const deviceSelect = $("#static-ip-devices");
  const addressList = $("#static-ip-addresses");
  const error = $("#static-ip-error");
  const previous = new Map(
    [...addressList.querySelectorAll("[data-static-ip-offset]")]
      .map((input) => [input.dataset.device, input.value]),
  );
  const selected = [...deviceSelect.selectedOptions].map((option) => option.value);
  addressList.replaceChildren();
  error.hidden = true;
  error.textContent = "";
  if (!selected.length) return;
  let network;
  try {
    network = parseStaticIpNetwork($("#static-ip-network").value);
    if (selected.length > network.maxHost) {
      throw new Error(`Ebben a hálózatban legfeljebb ${network.maxHost} eszköz címezhető.`);
    }
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
    return;
  }
  const firstOffset = network.maxHost >= selected.length + 1 ? 2 : 1;
  addressList.innerHTML = selected.map((device, index) => {
    const defaultOffset = Math.min(firstOffset + index, network.maxHost);
    const savedOffset = Number(previous.get(device) || staticIpOffsets.get(device) || defaultOffset);
    const offset = Math.min(Math.max(savedOffset, 1), network.maxHost);
    staticIpOffsets.set(device, offset);
    const nodeInterfaces = state.nodes.find((node) => node.name === device)?.interfaces || [];
    const savedInterface = staticIpInterfaces.get(device);
    const interfaceName = nodeInterfaces.length
      ? nodeInterfaces.includes(savedInterface)
        ? savedInterface
        : nodeInterfaces.length === 1
          ? nodeInterfaces[0]
          : ""
      : savedInterface || "";
    if (interfaceName) staticIpInterfaces.set(device, interfaceName);
    const interfaceField = nodeInterfaces.length
      ? `<select data-static-ip-interface data-device="${esc(device)}" required><option value="" disabled ${interfaceName ? "" : "selected"}>Válassz portot</option>${nodeInterfaces.map((name) =>
        `<option value="${esc(name)}" ${name === interfaceName ? "selected" : ""}>${esc(name)}</option>`
      ).join("")}</select>`
      : `<input type="text" value="${esc(interfaceName)}" placeholder="eth0" pattern="[A-Za-z0-9_.:-]{1,15}" data-static-ip-interface data-device="${esc(device)}" required>`;
    return `<div class="static-ip-assignment"><strong>${esc(device)}</strong><label>Port${interfaceField}</label><label>Hostrész<input type="number" min="1" max="${network.maxHost}" step="1" value="${offset}" data-static-ip-offset data-device="${esc(device)}" required></label><output data-static-ip-preview="${esc(device)}"></output></div>`;
  }).join("");
  updateStaticIpPreviews(network);
}
function openStaticIpDialog(selectedDevices) {
  staticIpPicking = false;
  updateDeviceOptions(selectedDevices);
  staticIpSelectedDevices.clear();
  updateStaticIpPickerView();
  renderStaticIpAssignments();
  $("#static-ip-dialog").showModal();
}
async function applyStaticIpBatch(event) {
  event.preventDefault();
  const error = $("#static-ip-error");
  const selected = [...$("#static-ip-devices").selectedOptions].map((option) => option.value);
  let network;
  let addresses;
  try {
    if (!selected.length) throw new Error("Jelölj ki legalább egy eszközt.");
    network = parseStaticIpNetwork($("#static-ip-network").value);
    const offsets = [...document.querySelectorAll("[data-static-ip-offset]")].map((input) => {
      const offset = Number(input.value);
      if (!Number.isInteger(offset) || offset < 1 || offset > network.maxHost) {
        throw new Error(`${input.dataset.device}: a hostrész 1 és ${network.maxHost} közötti egész szám legyen.`);
      }
      return [input.dataset.device, offset];
    });
    if (offsets.length !== selected.length) throw new Error("Ellenőrizd a kiválasztott eszközök címeit.");
    if (new Set(offsets.map(([, offset]) => offset)).size !== offsets.length) {
      throw new Error("Minden eszköznek külön hostrészt adj meg.");
    }
    const interfaces = new Map(
      [...document.querySelectorAll("[data-static-ip-interface]")]
        .map((input) => [input.dataset.device, input.value.trim()]),
    );
    if (interfaces.size !== selected.length) throw new Error("Minden eszközhöz válassz csatlakozási portot.");
    addresses = offsets.map(([device, offset]) => {
      const interfaceName = interfaces.get(device);
      if (!interfaceName || !/^[A-Za-z0-9_.:-]{1,15}$/.test(interfaceName)) {
        throw new Error(`${device}: érvényes csatlakozási portot adj meg.`);
      }
      const nodeInterfaces = state.nodes.find((node) => node.name === device)?.interfaces || [];
      if (nodeInterfaces.length && !nodeInterfaces.includes(interfaceName)) {
        throw new Error(`${device}: a kiválasztott port nem tartozik ehhez az eszközhöz.`);
      }
      staticIpInterfaces.set(device, interfaceName);
      return {
        device,
        interface: interfaceName,
        address: `${formatIPv4(network.base + offset)}/${network.prefix}`,
      };
    });
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
    return;
  }
  error.hidden = true;
  const button = $("#static-ip-apply");
  button.disabled = true;
  button.textContent = "Címek beállítása…";
  const results = [];
  for (const item of addresses) {
    try {
      const response = await fetch("/api/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "ipv4",
          values: { device: item.device, interface: item.interface, address: item.address },
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "A cím beállítása sikertelen.");
      if (!result.ok) throw new Error("A parancs végrehajtása nem volt sikeres.");
      const failed = result.results.find((command) => !command.ok);
      if (failed) throw new Error(failed.error || failed.command);
      results.push({ ...item, ok: true });
    } catch (err) {
      results.push({ ...item, ok: false, error: err.message });
    }
  }
  button.disabled = false;
  button.textContent = "Címek beállítása";
  $("#static-ip-dialog").close();
  const succeeded = results.filter((item) => item.ok);
  const failed = results.filter((item) => !item.ok);
  const resultPanel = $("#execution-result");
  resultPanel.hidden = false;
  resultPanel.classList.toggle("error", failed.length > 0);
  $("#execution-message").textContent = failed.length
    ? `${succeeded.length}/${results.length} cím beállítva; hiba: ${failed.map((item) => `${item.device} (${item.error})`).join(", ")}`
    : `${results.length} statikus IP-cím beállítva.`;
  $("#execution-output").textContent = results.map((item) =>
    `${item.device} (${item.interface}): ${item.address}${item.ok ? " · sikeres" : ` · hiba: ${item.error}`}`
  ).join("\n");
  $("#execution-output").hidden = false;
  if (succeeded.length) await refreshState();
}
function setDevicePicker(active, message = "") {
  if (active && staticIpPicking) cancelStaticIpPicker();
  pickingDevice = active;
  if (active && pickingConnect) setConnectPicker(false);
  if (active && pingPickStep) setPingPicker(false);
  if (active && pingResult) clearSelection();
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
function setConnectPicker(active) {
  if (active && staticIpPicking) cancelStaticIpPicker();
  if (active && pickingDevice) setDevicePicker(false);
  if (active && pingPickStep) setPingPicker(false);
  pickingConnect = active;
  const svg = $("#topology");
  svg.classList.toggle("picking-connect", active);
  svg.querySelectorAll(".topology-node").forEach((node) => node.classList.toggle("pick-target", active));
  $("#connect-button").textContent = active ? "Mégse" : "Connect";
  $("#connect-picker-status").hidden = !active;
  $("#connect-picker-status").textContent = active ? "Válassz egy eszközt a topológián (Esc: mégse)." : "";
}
function setPingPicker(active) {
  if (active && staticIpPicking) cancelStaticIpPicker();
  if (active && pickingDevice) setDevicePicker(false);
  if (active && pickingConnect) setConnectPicker(false);
  pingPickStep = active ? "source" : null;
  pingSource = null;
  const svg = $("#topology");
  svg.classList.toggle("picking-ping", active);
  svg.querySelectorAll(".topology-node").forEach((node) => node.classList.toggle("pick-target", active));
  $("#ping-button").textContent = active ? "Mégse" : "Ping";
  $("#connect-picker-status").hidden = !active;
  $("#connect-picker-status").textContent = active ? "Válaszd ki a kiinduló eszközt a topológián (Esc: mégse)." : "";
  if (active) {
    pingResult = null;
    updateReachabilityView();
  }
}
function choosePingNode(name) {
  if (pingPickStep === "source") {
    pingSource = name;
    pingPickStep = "target";
    $("#connect-picker-status").textContent = `Kiinduló eszköz: ${name}. Most válaszd ki a célgépet.`;
    return;
  }
  if (name === pingSource) {
    $("#connect-picker-status").textContent = "A célgép legyen másik eszköz, mint a kiinduló.";
    return;
  }
  const source = pingSource;
  setPingPicker(false);
  runPingTest(source, name);
}
async function runPingTest(source, target) {
  const button = $("#ping-button");
  const status = $("#connect-picker-status");
  button.disabled = true;
  status.hidden = false;
  status.textContent = `Ping teszt: ${source} → ${target}…`;
  try {
    const response = await fetch("/api/ping", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, target }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "A ping teszt nem futtatható.");
    pingResult = result;
    updateReachabilityView();
    status.textContent = result.reachable
      ? `Ping sikeres: ${source} → ${target}.`
      : `Ping sikertelen: ${source} → ${target}.`;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}
async function openConnectShell(device) {
  setConnectPicker(false);
  $("#connect-button").disabled = true;
  $("#connect-picker-status").hidden = false;
  $("#connect-picker-status").textContent = `${device} shell indítása…`;
  try {
    const response = await fetch("/api/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "A Kathará shell nem indítható.");
    connectSessionId = result.sessionId;
    $("#terminal-title").textContent = `${device} — kathara connect`;
    $("#terminal-status").textContent = "Csatlakozva";
    terminalRawOutput = "";
    $("#terminal-output").textContent = "";
    $("#terminal-panel").hidden = false;
    $("#connect-picker-status").hidden = true;
    $("#terminal-input").focus();
    terminalPollTimer = setInterval(pollConnectShell, 250);
    await pollConnectShell();
  } catch (error) {
    $("#connect-picker-status").textContent = error.message;
    $("#connect-picker-status").hidden = false;
  } finally {
    $("#connect-button").disabled = false;
  }
}
async function pollTestsCheck() {
  if (!checkSessionId || checkPollPending) return;
  checkPollPending = true;
  try {
    const response = await fetch(`/api/check/${encodeURIComponent(checkSessionId)}/output`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "A tests.py ellenőrzés megszakadt.");
    if (result.output) {
      checkRawOutput = (checkRawOutput + result.output).slice(-200000);
      const output = $("#check-terminal-output");
      output.textContent = terminalText(checkRawOutput);
      output.scrollTop = output.scrollHeight;
    }
    if (result.exited) {
      $("#check-terminal-status").textContent = `Lezárult (kilépési kód: ${result.returncode})`;
      clearInterval(checkPollTimer);
      checkPollTimer = null;
      checkSessionId = null;
      $("#check-button").disabled = false;
    }
  } catch (error) {
    $("#check-terminal-status").textContent = error.message;
    $("#check-terminal-output").textContent += `\n${error.message}`;
    clearInterval(checkPollTimer);
    checkPollTimer = null;
    checkSessionId = null;
    $("#check-button").disabled = false;
  } finally {
    checkPollPending = false;
  }
}
async function runTestsCheck() {
  const button = $("#check-button");
  button.disabled = true;
  $("#check-terminal-panel").hidden = false;
  $("#check-terminal-status").textContent = "Ellenőrzés indítása…";
  $("#check-terminal-output").textContent = "";
  checkRawOutput = "";
  try {
    const response = await fetch("/api/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "A tests.py check nem indítható.");
    checkSessionId = result.sessionId;
    $("#check-terminal-status").textContent = "Fut…";
    checkPollTimer = setInterval(pollTestsCheck, 250);
    await pollTestsCheck();
  } catch (error) {
    $("#check-terminal-status").textContent = "Sikertelen";
    $("#check-terminal-output").textContent = error.message;
    button.disabled = false;
  }
}
async function getDhcpAddress() {
  const button = $("#dhcp-button");
  const device = document.querySelector('#config-form [name="device"]')?.value;
  const panel = $("#dhcp-terminal-panel");
  const status = $("#dhcp-terminal-status");
  const output = $("#dhcp-terminal-output");
  button.disabled = true;
  panel.hidden = false;
  status.textContent = "DHCP-címkérés fut…";
  output.textContent = "";
  try {
    if (!device) throw new Error("Válassz ki egy célgépet a konfigurációs űrlapon.");
    const response = await fetch("/api/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "dhcp", values: { device } }),
    });
    const result = await response.json();
    if (!Array.isArray(result.results)) throw new Error(result.error || "A DHCP-címkérés nem indítható.");
    output.textContent = result.results.map((item) => {
      const details = [item.output, item.stderr, item.error && !item.stderr ? item.error : ""].filter(Boolean);
      return [`$ ${item.command} (${item.ok ? "OK" : "HIBA"})`, ...details].join("\n");
    }).join("\n\n");
    status.textContent = result.ok
      ? `${device}: a DHCP-kérés és az interfészek lekérdezése sikeres.`
      : `${device}: a művelet hibával zárult; a második parancs is lefutott.`;
    await refreshState();
  } catch (error) {
    status.textContent = "Sikertelen";
    output.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}
async function pollConnectShell() {
  if (!connectSessionId) return;
  try {
    const response = await fetch(`/api/connect/${encodeURIComponent(connectSessionId)}/output`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Shell kapcsolat megszakadt.");
    if (result.output) {
      const output = $("#terminal-output");
      terminalRawOutput = (terminalRawOutput + result.output).slice(-200000);
      output.textContent = terminalText(terminalRawOutput);
      output.scrollTop = output.scrollHeight;
    }
    if (result.exited) {
      $("#terminal-status").textContent = "A shell lezárult";
      clearInterval(terminalPollTimer);
      terminalPollTimer = null;
    }
  } catch (error) {
    $("#terminal-status").textContent = error.message;
    clearInterval(terminalPollTimer);
    terminalPollTimer = null;
  }
}
async function closeConnectShell() {
  if (terminalPollTimer) clearInterval(terminalPollTimer);
  terminalPollTimer = null;
  const sessionId = connectSessionId;
  if (sessionId) {
    try {
      const response = await fetch(`/api/connect/${encodeURIComponent(sessionId)}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!response.ok) throw new Error("A shell munkamenet nem zárható le.");
    } catch (error) {
      $("#terminal-status").textContent = error.message;
      terminalPollTimer = setInterval(pollConnectShell, 250);
      return;
    }
  }
  connectSessionId = null;
  $("#terminal-panel").hidden = true;
}
function getValues(form) {
  return Object.fromEntries(new FormData(form).entries());
}
$("#config-nav").addEventListener("click", (event) => {
  const tab = event.target.closest("[data-type]");
  if (tab) renderForm(tab.dataset.type);
});
$("#config-form").addEventListener("click", (event) => {
  const button = event.target.closest("[data-pick-device]");
  if (button) setDevicePicker(!pickingDevice);
  if (event.target.closest("[data-static-ip-batch]")) startStaticIpPicker();
});
$("#config-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const validation = $("#validation");
  const resultPanel = $("#execution-result");
  const resultMessage = $("#execution-message");
  const button = event.currentTarget.querySelector('[type="submit"]');
  const submittedType = activeType;
  validation.textContent = "";
  resultPanel.classList.remove("error");
  resultPanel.hidden = false;
  resultMessage.textContent = "Parancsok végrehajtása…";
  button.disabled = true;
  fetch("/api/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: submittedType, values: getValues(event.currentTarget) }),
  }).then(async (response) => {
    const result = await response.json();
    if (!response.ok && result.error) throw new Error(result.error);
    const failed = result.results.filter((item) => !item.ok);
    resultPanel.classList.toggle("error", failed.length > 0);
    if (submittedType === "autoRoute") {
      resultMessage.textContent = failed.length
        ? `Automata routing: ${failed.length} / ${result.results.length} útvonal hibázott. Első hiba: ${failed[0].error || failed[0].command}`
        : result.message || `${result.results.length} útvonal beállítva az összes routeren. Napló: commands.log`;
      const outputs = result.results.map((item) =>
        `${item.machine} > ${item.command}${item.output ? `\n${item.output}` : ""}${item.error ? `\nHIBA: ${item.error}` : ""}`
      );
      $("#execution-output").textContent = outputs.join("\n\n");
      $("#execution-output").hidden = !outputs.length;
    } else {
      resultMessage.textContent = failed.length
        ? `${result.machine}: ${result.results.length} parancsból ${failed.length} hibával zárult: ${failed[0].error || failed[0].command}`
        : `${result.results.length} parancs sikeresen lefutott a(z) ${result.machine} gépen. Napló: commands.log`;
      const outputs = result.results.filter((item) => item.output).map((item) => item.output);
      $("#execution-output").textContent = outputs.join("\n\n");
      $("#execution-output").hidden = !outputs.length;
    }
    await refreshState();
  }).catch((error) => {
    validation.textContent = error.message;
    resultPanel.hidden = true;
    $("#execution-output").hidden = true;
  }).finally(() => {
    button.disabled = false;
  });
});
$("#static-ip-devices").addEventListener("change", renderStaticIpAssignments);
$("#static-ip-network").addEventListener("input", renderStaticIpAssignments);
$("#static-ip-addresses").addEventListener("input", (event) => {
  if (event.target.matches("[data-static-ip-interface]")) {
    staticIpInterfaces.set(event.target.dataset.device, event.target.value);
    return;
  }
  if (!event.target.matches("[data-static-ip-offset]")) return;
  staticIpOffsets.set(event.target.dataset.device, event.target.value);
  try {
    updateStaticIpPreviews(parseStaticIpNetwork($("#static-ip-network").value));
  } catch {
    renderStaticIpAssignments();
  }
});
$("#static-ip-cancel").addEventListener("click", () => $("#static-ip-dialog").close());
$("#static-ip-form").addEventListener("submit", applyStaticIpBatch);
$("#connect-button").addEventListener("click", () => setConnectPicker(!pickingConnect));
$("#dhcp-button").addEventListener("click", getDhcpAddress);
$("#check-button").addEventListener("click", runTestsCheck);
$("#wipe-exit-button").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const confirmed = window.confirm(
    "A kathara wipe törli a jelenlegi felhasználó ÖSSZES Kathará eszközét és collision domainjét, nem csak ezt a labort, majd leállítja a webalkalmazást. Folytatod?",
  );
  if (!confirmed) return;
  button.disabled = true;
  button.textContent = "Wipe folyamatban…";
  try {
    const response = await fetch("/api/wipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "A Kathará wipe sikertelen; az alkalmazás leáll.");
    button.textContent = "Leállítás…";
  } catch (error) {
    button.textContent = "Leállítás…";
    window.alert(error.message);
  }
});
$("#close-terminal").addEventListener("click", closeConnectShell);
$("#terminal-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#terminal-input");
  if (!connectSessionId || !input.value) return;
  const data = `${input.value}\n`;
  input.value = "";
  try {
    const response = await fetch(`/api/connect/${encodeURIComponent(connectSessionId)}/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "A shell input nem küldhető el.");
    input.focus();
  } catch (error) {
    $("#terminal-status").textContent = error.message;
  }
});
$("#terminal-input").addEventListener("keydown", async (event) => {
  if (!connectSessionId || !event.ctrlKey || !["c", "d"].includes(event.key.toLowerCase())) return;
  event.preventDefault();
  const data = event.key.toLowerCase() === "c" ? "\u0003" : "\u0004";
  try {
    const response = await fetch(`/api/connect/${encodeURIComponent(connectSessionId)}/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    });
    if (!response.ok) throw new Error("A vezérlőkarakter nem küldhető el.");
  } catch (error) {
    $("#terminal-status").textContent = error.message;
  }
});

function renderTopology() {
  const svg = $("#topology");
  const wrap = $("#topology-wrap");
  const width = Math.max(wrap.clientWidth, 1);
  const narrow = width < 620;
  const nodes = state.nodes;
  const links = state.links;
  for (const name of staticIpSelectedDevices) {
    if (!nodes.some((node) => node.name === name)) staticIpSelectedDevices.delete(name);
  }
  const currentLayout = narrow ? "vertical" : "grid";
  if (topologyLayoutMode !== currentLayout) {
    nodePositions.clear();
    topologyCanvasHeight = 0;
    wrap.style.height = "";
    svg.style.height = "";
    topologyLayoutMode = currentLayout;
  }
  wrap.style.height = "";
  svg.style.height = "";
  const baseHeight = narrow ? Math.max(wrap.clientHeight, nodes.length * 170 + 80) : wrap.clientHeight;
  const height = Math.max(baseHeight, topologyCanvasHeight);
  wrap.style.height = `${height}px`;
  svg.style.height = `${height}px`;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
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
      const a = endpoints[i], b = endpoints[i + 1];
      edgeParts.push(`<g class="topology-edge" data-from="${esc(a.node)}" data-to="${esc(b.node)}">
        <line stroke="#50736e" stroke-width="2"/>
      </g>`);
      for (const [endpoint, side] of [[a, "a"], [b, "b"]]) {
        if (isSwitchNode(endpoint.node)) continue;
        const ip = nodeByName.get(endpoint.node)?.ips?.[endpoint.interface] || "";
        labelParts.push(`<g class="endpoint-label" data-from="${esc(a.node)}" data-to="${esc(b.node)}" data-node="${esc(endpoint.node)}" data-interface="${esc(endpoint.interface)}" data-ip="${esc(ip)}" data-side="${side}">
          <rect y="-17" height="34" rx="6"/>
          <text class="endpoint-node-label" text-anchor="middle" y="-14">${esc(endpoint.node)}</text>
          <text class="interface-label" text-anchor="middle" y="-3">${esc(endpoint.interface)}</text>
          <text class="ip-label" text-anchor="middle" y="11">${esc(ip || "IP nem ismert")}</text>
        </g>`);
      }
    }
  }
  for (const node of nodes) {
    const status = node.status || "unknown";
    const color = status === "running" ? "#51d5b2"
      : status === "exited" || status === "dead" ? "#f27474"
        : status === "paused" || status === "restarting" ? "#f4bd62" : "#82909b";
    nodeParts.push(`<g class="topology-node" data-node="${esc(node.name)}" role="button" tabindex="0" aria-label="${esc(node.name)} eszköz; Ping gombbal vizsgálható, húzással áthelyezhető">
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
  if (pickingConnect) setConnectPicker(true);
  if (staticIpPicking) updateStaticIpPickerView();
  else svg.querySelectorAll(".topology-node").forEach((node) => {
    node.classList.toggle("static-ip-selected", staticIpSelectedDevices.has(node.dataset.node));
  });
  if (pingPickStep) {
    svg.classList.add("picking-ping");
    svg.querySelectorAll(".topology-node").forEach((node) => node.classList.add("pick-target"));
  }
}

const nodePositions = new Map();
let topologyLayoutMode = null;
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
    for (const position of nodePositions.values()) position.y *= previousHeight / nextHeight;
    topologyCanvasHeight = nextHeight;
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
      for (const position of nodePositions.values()) position.y *= previousHeight / requiredHeight;
      topologyCanvasHeight = requiredHeight;
      $("#topology-wrap").style.height = `${requiredHeight}px`;
      svg.style.height = `${requiredHeight}px`;
      svg.setAttribute("viewBox", `0 0 ${viewBox.width} ${requiredHeight}`);
      updateTopologyGeometry(1);
    }
  }
}

function updateReachabilityView() {
  const svg = $("#topology");
  const reachability = $("#reachability");
  svg.querySelectorAll(".topology-node").forEach((group) => {
    const source = pingResult?.source === group.dataset.node;
    const target = pingResult?.target === group.dataset.node;
    group.classList.toggle("selected", source || target);
    group.classList.toggle("ping-source", source);
    group.classList.toggle("ping-target", target);
    group.classList.toggle("ping-failed", target && !pingResult.reachable);
  });
  svg.querySelectorAll(".topology-edge, .endpoint-label").forEach((group) => group.classList.remove("unreachable"));
  if (!pingResult) {
    reachability.hidden = true;
    reachability.textContent = "";
    return;
  }
  const resultClass = pingResult.reachable ? "ping-success" : "ping-failure";
  const summary = pingResult.reachable ? "Elérhető" : "Nem érhető el";
  const details = pingResult.results.map((result) =>
    `<span>${esc(result.address)}: ${result.ok ? "válasz érkezett" : "nincs válasz"}${result.output ? `<small>${esc(result.output)}</small>` : ""}</span>`
  ).join("");
  reachability.hidden = false;
  reachability.innerHTML = `<strong>Valódi ping: ${esc(pingResult.source)} → ${esc(pingResult.target)}</strong><span class="${resultClass}">${summary}${pingResult.results.length ? ` · cél IP: ${pingResult.results.map((result) => esc(result.address)).join(", ")}` : ""}</span>${pingResult.message ? `<span class="ping-failure">${esc(pingResult.message)}</span>` : ""}${details}`;
}

function statusLabel(status) {
  return ({
    running: "Fut",
    exited: "Leállítva",
    dead: "Hibás/leállt",
    created: "Létrehozva",
    paused: "Szüneteltetve",
    restarting: "Újraindul",
  })[status] || "Ismeretlen állapot";
}

function isSwitchNode(name) {
  return name.toLowerCase().startsWith("sw");
}

function showNodeTooltip(name, event) {
  const node = state.nodes.find((item) => item.name === name);
  if (!node) return;
  const links = state.links.filter((link) => link.endpoints.some((endpoint) => endpoint.node === name));
  const addresses = isSwitchNode(name) ? [] : Object.entries(node.ips || {}).map(([iface, ip]) => `${iface}: ${ip}`);
  const tooltip = $("#node-tooltip");
  const status = statusLabel(node.status);
  tooltip.innerHTML = `<strong>${esc(node.name)}</strong><span>Állapot: ${status}</span><span>Csatlakozók: ${esc((node.interfaces || []).join(", ") || "nincs")}</span><span>IP-címek: ${addresses.length ? addresses.map(esc).join("<br>") : "nincs ismert IP"}</span><span>Kapcsolatok: ${links.length ? links.map((link) => esc(link.name)).join(", ") : "nincs"}</span>`;
  const bounds = $("#topology-wrap").getBoundingClientRect();
  const x = Math.min(Math.max(event.clientX - bounds.left + 12, 8), bounds.width - 230);
  const y = Math.min(Math.max(event.clientY - bounds.top + 12, 8), bounds.height - 135);
  tooltip.style.left = `${x}px`;
  tooltip.style.top = `${y}px`;
  tooltip.hidden = false;
}

function clearSelection() {
  pingResult = null;
  $("#node-tooltip").hidden = true;
  updateReachabilityView();
}

$("#topology").addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  if (pickingDevice || pickingConnect || pingPickStep || staticIpPicking) return;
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
  if (!moved) $("#node-tooltip").hidden = true;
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
  if (node && staticIpPicking) {
    event.preventDefault();
    event.stopPropagation();
    if (staticIpSelectedDevices.has(node.dataset.node)) staticIpSelectedDevices.delete(node.dataset.node);
    else staticIpSelectedDevices.add(node.dataset.node);
    updateStaticIpPickerView();
    return;
  }
  if (node && pingPickStep) {
    event.preventDefault();
    event.stopPropagation();
    choosePingNode(node.dataset.node);
    return;
  }
  if (node && pickingConnect) {
    event.preventDefault();
    event.stopPropagation();
    openConnectShell(node.dataset.node);
    return;
  }
  if (node && pickingDevice) {
    event.preventDefault();
    event.stopPropagation();
    chooseDevice(node.dataset.node);
    return;
  }
  if (!node && pickingConnect) {
    setConnectPicker(false);
    return;
  }
  if (!node && pickingDevice) {
    setDevicePicker(false);
    return;
  }
  if (!node && pingPickStep) {
    setPingPicker(false);
    return;
  }
  if (!node && staticIpPicking) {
    cancelStaticIpPicker();
    return;
  }
  if (!node) clearSelection();
});
$("#topology").addEventListener("keydown", (event) => {
  const node = event.target.closest(".topology-node");
  if (node && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    if (staticIpPicking) {
      if (staticIpSelectedDevices.has(node.dataset.node)) staticIpSelectedDevices.delete(node.dataset.node);
      else staticIpSelectedDevices.add(node.dataset.node);
      updateStaticIpPickerView();
      return;
    }
    if (pickingConnect) {
      openConnectShell(node.dataset.node);
      return;
    }
    if (pickingDevice) {
      chooseDevice(node.dataset.node);
      return;
    }
    if (pingPickStep) choosePingNode(node.dataset.node);
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (staticIpPicking) cancelStaticIpPicker();
    else if (pickingConnect) setConnectPicker(false);
    else if (pickingDevice) setDevicePicker(false);
    else if (pingPickStep) setPingPicker(false);
    else clearSelection();
  }
});
$("#ping-button").addEventListener("click", () => setPingPicker(!pingPickStep));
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
