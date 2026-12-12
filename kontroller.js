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
    spaSnapshot = snapshot;
    displaySpa(spaSnapshot);
  } catch {
    displaySpa(spaSnapshot, true);
  } finally {
    setTimeout(refreshSpa, 30000);
  }
}

refreshSpa();
