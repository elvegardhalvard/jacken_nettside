"use strict";

const detailsList = document.querySelector("#spa-details");
const detailsMessage = document.querySelector("#spa-details-message");
const alerts = document.querySelector("#spa-alerts");
const dateFormat = new Intl.DateTimeFormat("nb-NO", {
  dateStyle: "short", timeStyle: "short", timeZone: "Europe/Oslo",
});
let latest;
let lastRendered;
let lastAlertText;

function* statusFields(value, path = "") {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    if (!value.length) yield [path, "Ingen"];
    for (const [index, item] of value.entries()) yield* statusFields(item, path + "[" + (index + 1) + "]");
  } else if (typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length && path) yield [path, "Ingen"];
    for (const [key, item] of entries) yield* statusFields(item, path ? path + "." + key : key);
  } else {
    yield [path, typeof value === "boolean" ? (value ? "Ja" : "Nei") : String(value)];
  }
}

function activeErrors(data) {
  const errors = new Map();
  for (const error of [data.error, ...(Array.isArray(data.errors) ? data.errors : [])]) {
    if (!error || error.active === false || error.code == null || Number(error.code) === 0) continue;
    if (!errors.has(String(error.code))) errors.set(String(error.code), error);
  }
  if (data.errorCode != null && Number(data.errorCode) !== 0 && !errors.has(String(data.errorCode))) {
    errors.set(String(data.errorCode), { code: data.errorCode });
  }
  return [...errors.values()].map(({ code, title, description }) =>
    ["Feilkode " + code, title, description].filter(Boolean).join(" · "));
}

function renderDetails(snapshot, unavailable) {
  const time = Date.parse(snapshot?.fetchedAt);
  const stale = unavailable || !Number.isFinite(time) || Date.now() - time > 5 * 60 * 1000;
  const data = snapshot?.data;
  if (detailsList && snapshot !== lastRendered) {
    const rows = [];
    for (const [label, value] of statusFields(data)) {
      const row = document.createElement("div");
      const name = document.createElement("dt");
      const reading = document.createElement("dd");
      name.textContent = label;
      reading.textContent = value;
      row.append(name, reading);
      rows.push(row);
    }
    detailsList.replaceChildren(...rows);
    lastRendered = snapshot;
  }
  if (detailsMessage) {
    detailsMessage.textContent = !data ? "Status fra spabadet er utilgjengelig." :
      (stale ? "Viser sist mottatte status · " : "Sist hentet · ") + dateFormat.format(time);
  }
  if (!alerts) return;
  const messages = data ? activeErrors(data) : [];
  const note = !data ? "Feilstatus fra spabadet er utilgjengelig." :
    stale || data.online === false ? "Viser sist mottatte feilstatus." :
    !messages.length && (data.errorCode != null || data.error?.code != null || Array.isArray(data.errors)) ?
      "Ingen aktive feilmeldinger fra spabadet." :
    !messages.length ? "Spabadet har ikke rapportert feilstatus." : "";
  const signature = JSON.stringify([note, messages]);
  if (signature === lastAlertText) return;
  lastAlertText = signature;
  alerts.replaceChildren();
  if (note) {
    const paragraph = document.createElement("p");
    paragraph.textContent = note;
    alerts.append(paragraph);
  }
  if (messages.length) {
    const list = document.createElement("ul");
    for (const message of messages) {
      const item = document.createElement("li");
      item.textContent = message;
      list.append(item);
    }
    alerts.append(list);
  }
}

async function refreshDetails() {
  try {
    const response = await fetch("spa-data/details.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Status unavailable");
    const result = await response.json();
    if (!result?.data || !Number.isFinite(Date.parse(result.fetchedAt))) throw new Error("Invalid status");
    if (latest?.fetchedAt !== result.fetchedAt) latest = result;
    renderDetails(latest, false);
  } catch {
    renderDetails(latest, true);
  } finally {
    setTimeout(refreshDetails, 30000);
  }
}

refreshDetails();
