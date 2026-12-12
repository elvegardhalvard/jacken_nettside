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
  readings.target.textContent = formatTemperature(snapshot?.targetC);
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

const temperatureForm = document.querySelector("#spa-temperature-form");
const commandStatus = document.querySelector("#spa-command-status");
const submitTemperature = temperatureForm.querySelector("button");

function showConfirmedTemperature(target) {
  commandStatus.textContent = "Bekreftet måltemperatur: " + formatTemperature(target) + ".";
}

function confirmPendingTemperature(snapshot) {
  if (pendingTemperature && snapshot?.online === true &&
      snapshot.targetC === pendingTemperature.target &&
      Date.parse(snapshot.fetchedAt) >= pendingTemperature.requestedAt) {
    showConfirmedTemperature(snapshot.targetC);
    pendingTemperature = undefined;
  }
}

refreshSpa();

temperatureForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitTemperature.disabled) return;
  const target = temperatureForm.elements.target.valueAsNumber;
  pendingTemperature = undefined;
  submitTemperature.disabled = true;
  commandStatus.textContent = "Venter på bekreftelse fra SmartTub …";
  try {
    const response = await fetch("/api/spa/temperature", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetC: target }),
    });
    const result = await response.json();
    if (!response.ok) {
      commandStatus.textContent = result.message;
      return;
    }
    if (response.status === 202) {
      pendingTemperature = { target, requestedAt: Date.parse(result.requestedAt) };
      commandStatus.textContent = "Endringen er sendt. Venter fortsatt på bekreftelse fra spabadet.";
      confirmPendingTemperature(spaSnapshot);
      return;
    }
    spaSnapshot = result;
    displaySpa(spaSnapshot);
    showConfirmedTemperature(result.targetC);
  } catch {
    commandStatus.textContent = "Kunne ikke bekrefte endringen. Sjekk måltemperaturen i appen.";
  } finally {
    submitTemperature.disabled = false;
  }
});
