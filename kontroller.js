"use strict";

const spaStatus = document.querySelector("#spa-status");
const readings = {
  water: document.querySelector("#spa-water"),
  target: document.querySelector("#spa-target"),
  heater: document.querySelector("#spa-heater"),
  measured: document.querySelector("#spa-measured"),
};
const numberFormat = new Intl.NumberFormat("nb-NO", { maximumFractionDigits: 1 });
const timeFormat = new Intl.DateTimeFormat("nb-NO", {
  dateStyle: "short", timeStyle: "short", timeZone: "Europe/Oslo",
});
const staleAfter = 5 * 60 * 1000;
let spaSnapshot;
let pendingTemperature;

function formatTemperature(value) {
  return Number.isFinite(value) ? numberFormat.format(value) + " °C" : "–";
}

function displaySpa(snapshot, requestFailed = false) {
  const measured = Date.parse(snapshot?.waterMeasuredAt);
  const fetched = Date.parse(snapshot?.fetchedAt);
  const stale = !Number.isFinite(fetched) || Date.now() - fetched > staleAfter;
  const heaterLabels = { ON: "På", OFF: "Av" };
  readings.water.textContent = formatTemperature(snapshot?.waterC);
  renderDial(snapshot, !requestFailed && !stale && snapshot?.online === true);
  readings.heater.textContent = heaterLabels[snapshot?.heater] ?? "–";
  readings.measured.textContent = Number.isFinite(measured) ? timeFormat.format(measured) : "–";

  let message = "Tilkoblet";
  if (!snapshot) message = "Venter på status fra Pi-en.";
  else if (requestFailed || stale) message = "Viser sist mottatte status.";
  else if (snapshot.online === false) message = "Spabadet er frakoblet. Viser sist rapporterte verdier.";
  else if (snapshot.online !== true) message = "Tilkoblingsstatus er ukjent.";

  if (spaStatus.textContent !== message) spaStatus.textContent = message;
  spaStatus.dataset.warning = String(requestFailed || stale || snapshot?.online !== true);
}

async function refreshSpa() {
  try {
    const result = await fetch("spa-data/status.json", { cache: "no-store" });
    if (!result.ok) throw new Error("Status unavailable");
    const snapshot = await result.json();
    if (!Number.isFinite(Date.parse(snapshot?.fetchedAt))) throw new Error("Invalid status");
    if (spaSnapshot && Date.parse(snapshot.fetchedAt) < Date.parse(spaSnapshot.fetchedAt)) return;
    spaSnapshot = snapshot;
    displaySpa(spaSnapshot);
    confirmPendingTemperature(snapshot);
  } catch {
    displaySpa(spaSnapshot, true);
  } finally {
    setTimeout(refreshSpa, 30000);
  }
}

const dial = document.querySelector("#temperature-dial");
const minus = document.querySelector("#temperature-minus");
const plus = document.querySelector("#temperature-plus");
const commandStatus = document.querySelector("#spa-command-status");
let desired;
let sending = false;
let editTimer;
let lastEdit = 0;
let dragPointer;
let ready = false;
let min = 27;
let max = 40;

function renderDial(snapshot, online) {
  ready = online && Number.isFinite(snapshot?.targetC) &&
    Number.isFinite(snapshot?.minTargetC) && Number.isFinite(snapshot?.maxTargetC);
  if (ready) {
    min = snapshot.minTargetC;
    max = snapshot.maxTargetC;
  }
  const value = desired ?? pendingTemperature?.target ?? snapshot?.targetC;
  const progress = Number.isFinite(value) && max > min ?
    Math.max(0, Math.min(270, (value - min) / (max - min) * 270)) : 0;
  dial.style.setProperty("--dial-progress", progress + "deg");
  dial.setAttribute("aria-disabled", String(!ready));
  dial.setAttribute("aria-valuemin", min);
  dial.setAttribute("aria-valuemax", max);
  dial.setAttribute("aria-valuenow", Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min);
  dial.setAttribute("aria-valuetext", formatTemperature(value));
  readings.target.textContent = formatTemperature(value);
  minus.disabled = !ready || value <= min;
  plus.disabled = !ready || value >= max;
}

function queueTemperature(value) {
  if (!ready || !Number.isFinite(value)) return;
  const rounded = Math.max(min, Math.min(max, Math.round(value * 2) / 2));
  if (rounded === desired) return;
  desired = rounded;
  pendingTemperature = undefined;
  lastEdit = Date.now();
  commandStatus.textContent = "Venter på siste justering …";
  renderDial(spaSnapshot, true);
  scheduleTemperature();
}

function scheduleTemperature() {
  clearTimeout(editTimer);
  if (!sending && desired !== undefined && dragPointer === undefined) {
    editTimer = setTimeout(sendTemperature, Math.max(0, 3000 - (Date.now() - lastEdit)));
  }
}

function showConfirmedTemperature(target) {
  commandStatus.textContent = "Bekreftet måltemperatur: " + formatTemperature(target) + ".";
}

function confirmPendingTemperature(snapshot) {
  if (pendingTemperature && snapshot?.online === true &&
      snapshot.targetC === pendingTemperature.target &&
      Date.parse(snapshot.fetchedAt) >= pendingTemperature.requestedAt) {
    pendingTemperature = undefined;
    showConfirmedTemperature(snapshot.targetC);
  }
}

async function sendTemperature() {
  if (sending || desired === undefined || dragPointer !== undefined) return;
  const target = desired;
  if (!ready) {
    desired = undefined;
    commandStatus.textContent = "Spabadet er utilgjengelig.";
    renderDial(spaSnapshot, false);
    return;
  }
  sending = true;
  commandStatus.textContent = "Venter på bekreftelse fra SmartTub …";
  try {
    const response = await fetch("/api/spa/temperature", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetC: target }),
    });
    const result = await response.json();
    if (!response.ok) {
      if (desired === target) commandStatus.textContent = result.message;
    } else if (response.status === 202) {
      if (desired === target) {
        pendingTemperature = { target, requestedAt: Date.parse(result.requestedAt) };
        commandStatus.textContent = "Endringen er sendt. Venter på bekreftelse fra spabadet.";
        confirmPendingTemperature(spaSnapshot);
      }
    } else {
      if (!spaSnapshot || Date.parse(result.fetchedAt) >= Date.parse(spaSnapshot.fetchedAt)) spaSnapshot = result;
      if (desired === target) showConfirmedTemperature(result.targetC);
    }
  } catch {
    if (desired === target) commandStatus.textContent = "Kunne ikke bekrefte endringen. Sjekk måltemperaturen i appen.";
  } finally {
    if (desired === target) desired = undefined;
    sending = false;
    displaySpa(spaSnapshot);
    scheduleTemperature();
  }
}

function stepTemperature(step) {
  queueTemperature((desired ?? pendingTemperature?.target ?? spaSnapshot?.targetC) + step);
}

function pointOnDial(event) {
  const bounds = dial.getBoundingClientRect();
  const x = event.clientX - bounds.left - bounds.width / 2;
  const y = event.clientY - bounds.top - bounds.height / 2;
  const clockwise = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
  const angle = (clockwise - 225 + 360) % 360;
  return { radius: Math.hypot(x, y) / (bounds.width / 2), fraction: (angle <= 270 ? angle : angle < 315 ? 270 : 0) / 270 };
}

dial.addEventListener("pointerdown", (event) => {
  if (!ready || dragPointer !== undefined || event.button !== 0) return;
  const point = pointOnDial(event);
  if (point.radius < .68 || point.radius > 1.07) return;
  dragPointer = event.pointerId;
  dial.setPointerCapture(dragPointer);
  queueTemperature(min + point.fraction * (max - min));
});

dial.addEventListener("pointermove", (event) => {
  if (event.pointerId === dragPointer) queueTemperature(min + pointOnDial(event).fraction * (max - min));
});

for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
  dial.addEventListener(name, (event) => {
    if (event.pointerId !== dragPointer) return;
    dragPointer = undefined;
    scheduleTemperature();
  });
}

dial.addEventListener("keydown", (event) => {
  if (!ready) return;
  switch (event.key) {
    case "ArrowUp":
    case "ArrowRight": stepTemperature(.5); break;
    case "ArrowDown":
    case "ArrowLeft": stepTemperature(-.5); break;
    case "Home": queueTemperature(min); break;
    case "End": queueTemperature(max); break;
    default: return;
  }
  event.preventDefault();
});

minus.addEventListener("click", () => stepTemperature(-.5));
plus.addEventListener("click", () => stepTemperature(.5));
refreshSpa();
