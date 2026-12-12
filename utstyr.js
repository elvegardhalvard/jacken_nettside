"use strict";

const endpoint = "/api/spa/jets";
const status = document.querySelector("#equipment-status");
const buttons = document.querySelectorAll(".jet-button");
const effects = document.querySelectorAll(".jet-effects [data-control]");
const stateLabels = { ON: "På", OFF: "Av", LOW: "Lav", HIGH: "Høy" };
let devices = [];
let online = false;
const refreshButton = document.querySelector("#refresh-spa-status");
let busy = false;
let pending;

function deviceFor(control) {
  if (control === "blower") return devices.find((device) => device.type === "BLOWER");
  const jets = devices.filter((device) => device.type === "JET");
  return jets[Number(control.slice(3)) - 1];
}

function active(device) {
  return device?.state === "LOW" || device?.state === "HIGH" || device?.state === "ON";
}

function render() {
  refreshButton.disabled = busy;
  for (const button of buttons) {
    const device = deviceFor(button.dataset.control);
    const waiting = Boolean(pending && pending.id === device?.id);
    const label = button.dataset.label + " · " + (stateLabels[device?.state] ?? "Utilgjengelig");
    button.disabled = !online || !device || busy || Boolean(pending);
    button.setAttribute("aria-label", label);
    button.title = label;
    button.setAttribute("aria-pressed", String(active(device)));
    button.setAttribute("aria-busy", String(waiting));
  }
  for (const effect of effects) {
    effect.dataset.active = String(active(deviceFor(effect.dataset.control)));
  }
}

function apply(result) {
  devices = result.devices;
  online = result.online === true;
}

async function loadEquipment(manual = false) {
  if (busy) return;
  busy = true;
  refreshButton.disabled = true;
  if (manual) status.textContent = "Henter status …";
  try {
    const response = await fetch(endpoint, {cache: "no-store"});
    if (!response.ok) throw new Error("Equipment unavailable");
    apply(await response.json());
    if (pending) {
      const device = devices.find(({id}) => id === pending.id);
      if (online && device && device.state !== pending.expected) {
        pending = undefined;
        status.textContent = "Endringen er bekreftet.";
      } else if (Date.now() >= pending.expires) {
        pending = undefined;
        status.textContent = "SmartTub har ennå ikke oppdatert pumpestatusen.";
      }
    } else {
      status.textContent = !online ? "Spabadet er frakoblet." :
        !deviceFor("jet1") ? "SmartTub rapporterte ingen jetpumper." :
        !deviceFor("blower") ? "SmartTub rapporterte ingen separat boblepumpe." :
        manual ? "Status er oppdatert." : "";
    }
  } catch {
    online = false;
    status.textContent = "Kunne ikke hente status fra SmartTub.";
  } finally {
    busy = false;
    render();
  }
}

async function send(control) {
  const device = deviceFor(control);
  if (!online || !device || busy || pending) return;
  busy = true;
  status.textContent = "Venter på spabadet …";
  render();
  let retryRead = false;
  try {
    const payload = {id: device.id, action: "NEXT", expected: device.state};
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (response.status === 202) {
      pending = {id: device.id, expected: device.state, expires: Date.now() + 60000};
      status.textContent = "Venter på oppdatert pumpestatus …";
      retryRead = true;
    } else if (response.ok) {
      apply(result);
      status.textContent = "Endringen er bekreftet.";
    } else {
      status.textContent = result.message;
      retryRead = response.status === 422;
    }
  } catch {
    status.textContent = "Kunne ikke bekrefte endringen. Henter pumpestatus på nytt …";
    retryRead = true;
  } finally {
    busy = false;
    render();
    if (retryRead) setTimeout(loadEquipment, 2000);
  }
}

for (const button of buttons) {
  button.addEventListener("click", () => send(button.dataset.control));
}
refreshButton.addEventListener("click", () => loadEquipment(true));
loadEquipment();
setInterval(loadEquipment, 15000);
