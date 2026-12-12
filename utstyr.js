"use strict";

const kind = document.querySelector("[data-equipment]").dataset.equipment;
const endpoint = "/api/spa/" + kind;
const list = document.querySelector("#equipment-list");
const status = document.querySelector("#equipment-status");
const lights = kind === "lights";
const stateLabels = { ON: "På", OFF: "Av", LOW: "Lav", HIGH: "Høy" };
let devices = [];
let online = false;
let busy = false;
let pending;

function render() {
  const focused = document.activeElement?.dataset.command;
  list.replaceChildren();
  devices.forEach((device, index) => {
    const row = document.createElement("li");
    row.className = "equipment-row";
    const title = document.createElement("h3");
    title.textContent = (lights ? "Lyssone " : "Jetpumpe ") + (index + 1) + " · " + (stateLabels[device.state] ?? "Ukjent");
    const options = document.createElement("div");
    options.className = "equipment-options";
    const commands = lights ? [["ON", "På"], ["OFF", "Av"]] : [["NEXT", device.state === "OFF" ? "Start" : "Bytt trinn"]];
    for (const [action, label] of commands) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.dataset.command = device.id + ":" + action;
      if (lights) button.setAttribute("aria-pressed", String(action === device.state));
      button.disabled = !online || busy || pending?.id === device.id || action === device.state;
      button.addEventListener("click", () => send(device, action));
      options.append(button);
    }
    row.append(title, options);
    list.append(row);
  });
  if (focused) {
    [...list.querySelectorAll("button")].find((button) => button.dataset.command === focused)?.focus();
  }
}

function apply(result) {
  devices = result.devices;
  online = result.online;
}

async function loadEquipment() {
  if (busy) return;
  busy = true;
  try {
    const response = await fetch(endpoint, { cache: "no-store" });
    if (!response.ok) throw new Error("Equipment unavailable");
    apply(await response.json());
    if (pending) {
      const state = devices.find((device) => device.id === pending.id)?.state;
      const confirmed = online && state && (lights ? state === pending.action : state !== pending.expected);
      if (confirmed) {
        pending = undefined;
        status.textContent = "Endringen er bekreftet.";
      } else if (Date.now() >= pending.expires) {
        pending = undefined;
        status.textContent = "Endringen er ennå ikke bekreftet. Sjekk status før du prøver igjen.";
      }
    } else {
      status.textContent = !online ? "Spabadet er frakoblet." : devices.length ? "" :
        lights ? "SmartTub rapporterte ingen lyssoner." : "SmartTub rapporterte ingen jetpumper.";
    }
  } catch {
    online = false;
    status.textContent = "Kunne ikke hente status fra SmartTub.";
  } finally {
    busy = false;
    render();
  }
}

async function send(device, action) {
  if (busy || pending?.id === device.id) return;
  busy = true;
  status.textContent = "Venter på spabadet …";
  render();
  let checkAgain = false;
  try {
    const payload = { id: device.id, action, expected: device.state };
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (response.status === 202) {
      pending = { ...payload, expires: Date.now() + 30000 };
      status.textContent = "Venter fortsatt på bekreftelse.";
      checkAgain = true;
    } else if (response.ok) {
      apply(result);
      status.textContent = "Endringen er bekreftet.";
    } else {
      status.textContent = result.message;
      if (response.status === 422) checkAgain = true;
    }
  } catch {
    online = false;
    status.textContent = "Kunne ikke bekrefte endringen. Sjekk status før du prøver igjen.";
  } finally {
    busy = false;
    render();
    if (checkAgain) setTimeout(loadEquipment, 2000);
  }
}

loadEquipment();
setInterval(loadEquipment, 15000);
