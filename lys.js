"use strict";

const endpoint = "/api/spa/lights";
const photo = document.querySelector("#spa-photo");
const interiorGlow = photo.querySelector(".spa-interior");
const feedback = document.querySelector("#lighting-status");
const buttons = document.querySelectorAll("button[data-zone]");
let zones = [];
let online = false;
const refreshButton = document.querySelector("#refresh-spa-status");
let busy = false;
let pending;
const colorKey = "highjacken-indoor-color";
const colors = new Set([...document.querySelectorAll(".light-colors button")].map((button) => button.dataset.mode));
let savedColor;
try {
  const stored = localStorage.getItem(colorKey);
  if (colors.has(stored)) savedColor = stored;
} catch {
  // A browser without storage still remembers the selection while the page is open.
}

function rememberColor(mode) {
  savedColor = mode;
  try {
    localStorage.setItem(colorKey, mode);
  } catch {
    // The in-memory preference remains available.
  }
}

function indoorColor() {
  const reported = zoneForRole("interior")?.mode;
  return savedColor ?? (colors.has(reported) ? reported : "AQUA");
}

function zoneFor(id) {
  return zones.find((zone) => zone.id === id);
}

function zoneForRole(role) {
  // The previous controls numbered zones in the order returned by SmartTub.
  return role === "exterior" ? zones[0] : zones[2] ?? zones[1];
}

function matches(zone, mode) {
  return mode === "ON" || mode === "OFF" ? zone?.state === mode : zone?.mode === mode;
}

function render() {
  refreshButton.disabled = busy;
  const outsideZone = zoneForRole("exterior");
  const exterior = pending && pending.id === outsideZone?.id ? pending.mode : outsideZone?.state;
  photo.dataset.exterior = exterior === "ON" ? "on" : "off";
  const insideZone = zoneForRole("interior");
  const insidePending = pending && pending.id === insideZone?.id;
  const insideOn = insidePending ? pending.mode !== "OFF" : insideZone?.state === "ON";
  const insideMode = insidePending ? pending.mode : insideZone?.mode;
  photo.dataset.interior = insideOn ? "on" : "off";
  interiorGlow.dataset.mode = insideMode === "ON" ? indoorColor() : insideMode ?? "";
  for (const button of buttons) {
    const zone = zoneForRole(button.dataset.zone);
    const mode = button.dataset.mode;
    const isColor = colors.has(mode);
    const selected = isColor ? Boolean(zone) && indoorColor() === mode : matches(zone, mode);
    button.disabled = !online || !zone || busy || Boolean(pending) || (!isColor && selected);
    button.setAttribute("aria-pressed", String(selected));
  }
}

function apply(data) {
  zones = data.devices;
  online = data.online === true;
}

async function refreshLights(manual = false) {
  if (busy) return;
  busy = true;
  refreshButton.disabled = true;
  if (manual) feedback.textContent = "Henter status …";
  try {
    const response = await fetch(endpoint, {cache: "no-store"});
    if (!response.ok) throw new Error("Lights unavailable");
    apply(await response.json());
    if (pending && online && matches(zoneFor(pending.id), pending.mode)) {
      pending = undefined;
      feedback.textContent = "Endringen er bekreftet.";
    } else if (pending && Date.now() >= pending.until) {
      pending = undefined;
      feedback.textContent = "SmartTub har ikke oppdatert lysstatusen ennå.";
    } else if (!pending) {
      feedback.textContent = !online ? "Spabadet er frakoblet." :
        zones.length === 0 ? "SmartTub rapporterte ingen lyssoner." :
        zones.length === 1 ? "SmartTub rapporterte bare én lyssone (ID: " + zones[0].id + "). Utelyset kan styres her." :
        manual ? "Status er oppdatert." : "";
    }
  } catch {
    online = false;
    feedback.textContent = "Kunne ikke hente lysstatus fra SmartTub.";
  } finally {
    busy = false;
    render();
  }
}

async function setLight(role, mode) {
  const zone = zoneForRole(role);
  if (busy || !online || !zone || pending) return;
  if (role === "interior" && mode === "ON") mode = indoorColor();
  if (role === "interior" && colors.has(mode)) rememberColor(mode);
  if (role === "interior" && mode === "OFF" && !savedColor && colors.has(zone.mode)) {
    rememberColor(zone.mode);
  }
  if (matches(zone, mode)) {
    render();
    return;
  }
  const {id} = zone;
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
      pending.until = Date.now() + 60000;
      feedback.textContent = "Sendt til SmartTub. Venter på oppdatert lysstatus …";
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

refreshButton.addEventListener("click", () => refreshLights(true));
refreshLights();
setInterval(refreshLights, 15000);
