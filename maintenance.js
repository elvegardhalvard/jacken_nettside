"use strict";

const intervals = [
  { id: "inner-change", name: "Indre filter bytte", max: 90, alert: "Indre filter må byttes" },
  { id: "outer-clean", name: "Ytre filter rens", max: 30, alert: "Ytre filter må renses" },
  { id: "outer-change", name: "Ytre filter bytte", max: 365, alert: "Ytre filter må byttes" },
  { id: "uv-change", name: "UV-lampe bytte", max: 365, alert: "UV-lampe må byttes" },
];
const storageKey = "highjacken-maintenance-v1";
const dateFormat = new Intl.DateTimeFormat("nb-NO", {
  timeZone: "Europe/Oslo", year: "numeric", month: "numeric", day: "numeric",
});
const list = document.querySelector("#intervals");
const status = document.querySelector("#status");
const alerts = document.querySelector("#maintenance-alerts");

function calendarDay(date = new Date()) {
  const parts = Object.fromEntries(dateFormat.formatToParts(date).map(({ type, value }) => [type, value]));
  return Date.UTC(parts.year, parts.month - 1, parts.day) / 86400000;
}

function load() {
  try {
    return JSON.parse(localStorage.getItem(storageKey)) || {};
  } catch {
    return {};
  }
}

function remaining(due, max, today = calendarDay()) {
  return Math.min(max, Math.max(0, due - today));
}

let deadlines = load();
for (const { id, max } of intervals) {
  if (!Number.isInteger(deadlines[id])) deadlines[id] = calendarDay() + max;
}
save();

function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(deadlines));
    status.textContent = "";
  } catch {
    status.textContent = "Nettleseren kunne ikke lagre endringene.";
  }
}

function updateDeadline(id, days) {
  deadlines = { ...deadlines, ...load(), [id]: calendarDay() + days };
  save();
  refreshAlerts();
}

function makeRow({ id, name, max }) {
  const row = document.createElement("li");
  row.className = "interval";
  row.innerHTML = `
    <button class="interval-toggle" type="button" aria-expanded="false">
      <span class="interval-name"></span>
      <span class="counter"><strong></strong> dager</span>
      <span class="chevron" aria-hidden="true"></span>
    </button>
    <div class="actions" hidden>
      <button type="button">Nullstill</button>
      <button type="button">Rediger</button>
    </div>`;
  row.querySelector(".interval-name").textContent = name;
  const counter = row.querySelector(".counter");
  const number = counter.querySelector("strong");
  const toggle = row.querySelector(".interval-toggle");
  const actions = row.querySelector(".actions");
  const [reset, edit] = actions.querySelectorAll("button");
  actions.id = id + "-actions";
  toggle.setAttribute("aria-controls", actions.id);
  reset.setAttribute("aria-label", "Nullstill " + name);
  edit.setAttribute("aria-label", "Rediger " + name);

  const input = document.createElement("input");
  input.type = "number";
  input.min = "0";
  input.max = String(max);
  input.step = "1";
  input.required = true;
  input.hidden = true;
  input.setAttribute("aria-label", name + ", dager (0–" + max + ")");
  edit.before(input);

  toggle.addEventListener("click", () => {
    if (!actions.hidden) closeEditor();
    actions.hidden = !actions.hidden;
    toggle.setAttribute("aria-expanded", String(!actions.hidden));
  });

  function refresh() {
    const days = remaining(deadlines[id], max);
    number.textContent = String(days);
    counter.dataset.due = String(days === 0);
  }

  function closeEditor() {
    input.hidden = true;
    edit.textContent = "Rediger";
    edit.setAttribute("aria-label", "Rediger " + name);
    refresh();
  }

  function commit() {
    if (!input.reportValidity()) return;
    updateDeadline(id, input.valueAsNumber);
    closeEditor();
    edit.focus();
  }

  edit.addEventListener("click", () => {
    if (!input.hidden) {
      commit();
      return;
    }
    input.value = String(remaining(deadlines[id], max));
    input.hidden = false;
    edit.textContent = "Lagre";
    edit.setAttribute("aria-label", "Lagre " + name);
    input.focus();
    input.select();
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") commit();
    if (event.key === "Escape") {
      closeEditor();
      edit.focus();
    }
  });

  reset.addEventListener("click", () => {
    updateDeadline(id, max);
    closeEditor();
  });

  refresh();
  list.append(row);
  return refresh;
}

let renderedAlerts;
function refreshAlerts() {
  if (!alerts) return;
  const today = calendarDay();
  const dueAlerts = intervals
    .filter(({ id, max }) => remaining(deadlines[id], max, today) === 0)
    .map(({ alert }) => alert);
  const signature = dueAlerts.join("|");
  if (signature === renderedAlerts) return;
  renderedAlerts = signature;

  if (dueAlerts.length === 0) {
    const message = document.createElement("p");
    message.textContent = "Ingen vedlikeholdsvarsler.";
    alerts.replaceChildren(message);
    return;
  }

  const notices = document.createElement("ul");
  for (const text of dueAlerts) {
    const item = document.createElement("li");
    item.textContent = text;
    notices.append(item);
  }
  alerts.replaceChildren(notices);
}

const refreshers = intervals.map(makeRow);
function refreshAll() {
  refreshers.forEach((refresh) => refresh());
  refreshAlerts();
}
refreshAll();
setInterval(refreshAll, 15000);
document.addEventListener("visibilitychange", refreshAll);
window.addEventListener("storage", (event) => {
  if (event.key !== storageKey) return;
  deadlines = { ...deadlines, ...load() };
  refreshAll();
});
