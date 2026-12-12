"use strict";

const endpoint = "/api/spa/lights";
const photo = document.querySelector("#spa-photo");
const feedback = document.querySelector("#lighting-status");
const buttons = document.querySelectorAll("button[data-zone]");
let zones = [];
let online = false;
let busy = false;
let pending;

function zoneFor(id) {
  return zones.find((zone) => zone.id === id);
}

function matches(zone, mode) {
  return mode === "ON" || mode === "OFF" ? zone?.state === mode : zone?.mode === mode;
}

function render() {
  const exterior = pending?.id === "1" ? pending.mode : zoneFor("1")?.state;
  photo.dataset.exterior = exterior === "ON" ? "on" : "off";
  for (const button of buttons) {
    const id = button.dataset.zone;
    const zone = zoneFor(id);
    const selected = matches(zone, button.dataset.mode);
    button.disabled = !online || !zone || busy || selected || Boolean(pending);
    button.setAttribute("aria-pressed", String(selected));
  }
}

function apply(data) {
  zones = data.devices;
  online = data.online === true;
}

async function refreshLights() {
  if (busy) return;
  busy = true;
  try {
    const response = await fetch(endpoint, {cache: "no-store"});
    if (!response.ok) throw new Error("Lights unavailable");
    apply(await response.json());
    if (pending && online && matches(zoneFor(pending.id), pending.mode)) {
      pending = undefined;
      feedback.textContent = "Endringen er bekreftet.";
    } else if (pending && Date.now() >= pending.until) {
      pending = undefined;
      feedback.textContent = "Spabadet har ennå ikke bekreftet endringen.";
    } else if (!pending) {
      feedback.textContent = !online ? "Spabadet er frakoblet." :
        !zoneFor("1") || !zoneFor("3") ? "SmartTub rapporterte ikke begge lyssonene." : "";
    }
  } catch {
    online = false;
    feedback.textContent = "Kunne ikke hente lysstatus fra SmartTub.";
  } finally {
    busy = false;
    render();
  }
}

async function setLight(id, mode) {
  const zone = zoneFor(id);
  if (busy || !online || !zone || pending || matches(zone, mode)) return;
  busy = true;
  pending = {id, mode, until: Date.now() + 30000};
  feedback.textContent = "Sender lysendringen …";
  render();
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({id, action: mode, expected: zone.state}),
    });
    const result = await response.json();
    if (response.status === 202) {
      pending.until = Date.now() + 30000;
      feedback.textContent = "Venter på bekreftelse fra spabadet …";
      setTimeout(refreshLights, 2000);
      return;
    }
    pending = undefined;
    if (response.ok) {
      apply(result);
      feedback.textContent = "Endringen er bekreftet.";
    } else {
      feedback.textContent = result.message;
    }
  } catch {
    pending = undefined;
    feedback.textContent = "Kunne ikke bekrefte lysendringen.";
  } finally {
    busy = false;
    render();
  }
}

for (const button of buttons) {
  button.addEventListener("click", () => setLight(button.dataset.zone, button.dataset.mode));
}

refreshLights();
setInterval(refreshLights, 15000);
