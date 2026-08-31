/* Daily Log — local-only entry tracker.
 * Everything lives in IndexedDB (via Dexie) in this browser, on this device.
 * No network calls are made anywhere in this file. */

// ---------- Database ----------
const db = new Dexie("DailyLogDB");
db.version(1).stores({
  entries: "date", // date = "YYYY-MM-DD", primary key
  settings: "key"
});

const DEFAULT_MOOD_TAGS = ["Anxious", "Calm", "Tired", "Energized", "Irritable", "Content", "Stressed", "Happy"];
const DEFAULT_SUBSTANCE_TYPES = ["Caffeine", "Alcohol", "Nicotine"];
const BLOATING_TIMINGS = ["Morning", "Afternoon", "Evening", "All day"];
// Sliders that follow the same 1-10 "how much" pattern, wired generically below.
const SCALE_FIELDS = ["mood", "energy", "anxiety", "stress"];

// ---------- Small helpers ----------
const $ = (sel) => document.querySelector(sel);
const $all = (sel) => Array.from(document.querySelectorAll(sel));

function todayStr() {
  return formatDate(new Date());
}
function formatDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function addDays(dateStr, delta) {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + delta);
  return formatDate(d);
}
function niceDate(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}
function emptyEntry(date) {
  return {
    date,
    mood: null,
    energy: null,
    anxiety: null,
    stress: null,
    moodTags: [],
    moodNotes: "",
    substances: [],
    food: [],
    period: false,
    flow: "light",
    bloating: null,
    bloatingTiming: [],
    bloatingNotes: "",
    generalNotes: "",
    updatedAt: null
  };
}

// ---------- App state ----------
let currentDate = todayStr();
let currentEntry = emptyEntry(currentDate);
let moodTags = DEFAULT_MOOD_TAGS.slice();
let substanceTypes = DEFAULT_SUBSTANCE_TYPES.slice();

// ---------- Init ----------
async function init() {
  await loadSettings();
  renderSettingsLists();
  buildDatalist();

  $("#entryDate").value = currentDate;
  await loadEntryForDate(currentDate);

  wireTabs();
  wireDateNav();
  wireEntryForm();
  wireHistory();
  wireSettings();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

// ---------- Settings ----------
async function loadSettings() {
  const tagsRow = await db.settings.get("moodTags");
  const typesRow = await db.settings.get("substanceTypes");
  moodTags = tagsRow ? tagsRow.value : DEFAULT_MOOD_TAGS.slice();
  substanceTypes = typesRow ? typesRow.value : DEFAULT_SUBSTANCE_TYPES.slice();
  if (!tagsRow) await db.settings.put({ key: "moodTags", value: moodTags });
  if (!typesRow) await db.settings.put({ key: "substanceTypes", value: substanceTypes });
}

async function saveMoodTags() {
  await db.settings.put({ key: "moodTags", value: moodTags });
}
async function saveSubstanceTypes() {
  await db.settings.put({ key: "substanceTypes", value: substanceTypes });
}

function buildDatalist() {
  let dl = document.getElementById("substanceTypeOptions");
  if (!dl) {
    dl = document.createElement("datalist");
    dl.id = "substanceTypeOptions";
    document.body.appendChild(dl);
  }
  dl.innerHTML = substanceTypes.map((t) => `<option value="${escapeHtml(t)}">`).join("");
}

function renderSettingsLists() {
  const tagList = $("#moodTagList");
  tagList.innerHTML = moodTags
    .map(
      (t, i) => `<div class="settings-tag" data-index="${i}"><span>${escapeHtml(t)}</span><button type="button" class="remove-tag-btn" data-index="${i}">Remove</button></div>`
    )
    .join("") || `<p class="hint">None yet.</p>`;

  const typeList = $("#substanceTypeList");
  typeList.innerHTML = substanceTypes
    .map(
      (t, i) => `<div class="settings-tag" data-index="${i}"><span>${escapeHtml(t)}</span><button type="button" class="remove-type-btn" data-index="${i}">Remove</button></div>`
    )
    .join("") || `<p class="hint">None yet.</p>`;
}

function wireSettings() {
  $("#addMoodTagBtn").addEventListener("click", async () => {
    const input = $("#newMoodTag");
    const val = input.value.trim();
    if (!val || moodTags.includes(val)) return;
    moodTags.push(val);
    input.value = "";
    await saveMoodTags();
    renderSettingsLists();
    renderMoodTags();
  });

  $("#addSubstanceTypeBtn").addEventListener("click", async () => {
    const input = $("#newSubstanceType");
    const val = input.value.trim();
    if (!val || substanceTypes.includes(val)) return;
    substanceTypes.push(val);
    input.value = "";
    await saveSubstanceTypes();
    renderSettingsLists();
    buildDatalist();
  });

  $("#moodTagList").addEventListener("click", async (e) => {
    if (!e.target.classList.contains("remove-tag-btn")) return;
    const i = Number(e.target.dataset.index);
    moodTags.splice(i, 1);
    await saveMoodTags();
    renderSettingsLists();
    renderMoodTags();
  });

  $("#substanceTypeList").addEventListener("click", async (e) => {
    if (!e.target.classList.contains("remove-type-btn")) return;
    const i = Number(e.target.dataset.index);
    substanceTypes.splice(i, 1);
    await saveSubstanceTypes();
    renderSettingsLists();
    buildDatalist();
  });

  $("#clearAllData").addEventListener("click", async () => {
    const ok = confirm("This permanently erases every entry stored on this device. This cannot be undone. Continue?");
    if (!ok) return;
    await db.entries.clear();
    currentEntry = emptyEntry(currentDate);
    renderEntryForm();
    renderHistory();
    $("#saveStatus").textContent = "All data erased.";
  });
}

// ---------- Tabs ----------
function wireTabs() {
  $all(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
}
function switchTab(tab) {
  $all(".tab-btn").forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });
  $all(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tab}`));
  if (tab === "history") renderHistory();
}

// ---------- Date navigation ----------
function wireDateNav() {
  $("#entryDate").addEventListener("change", async (e) => {
    currentDate = e.target.value || todayStr();
    await loadEntryForDate(currentDate);
  });
  $("#prevDay").addEventListener("click", async () => {
    currentDate = addDays(currentDate, -1);
    $("#entryDate").value = currentDate;
    await loadEntryForDate(currentDate);
  });
  $("#nextDay").addEventListener("click", async () => {
    currentDate = addDays(currentDate, 1);
    $("#entryDate").value = currentDate;
    await loadEntryForDate(currentDate);
  });
}

// ---------- Entry load / render ----------
async function loadEntryForDate(date) {
  const existing = await db.entries.get(date);
  currentEntry = existing ? JSON.parse(JSON.stringify(existing)) : emptyEntry(date);
  renderEntryForm();
  $("#saveStatus").textContent = existing ? "Loaded a saved entry for this day." : "";
}

function renderMoodTags() {
  const wrap = $("#moodTags");
  wrap.innerHTML = moodTags
    .map((t) => `<button type="button" class="chip${currentEntry.moodTags.includes(t) ? " selected" : ""}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`)
    .join("");
  wrap.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const tag = chip.dataset.tag;
      const idx = currentEntry.moodTags.indexOf(tag);
      if (idx === -1) currentEntry.moodTags.push(tag);
      else currentEntry.moodTags.splice(idx, 1);
      chip.classList.toggle("selected");
    });
  });
}

// Single-select chip row (e.g. "when did the bloating happen") — clicking a
// selected chip again clears it, so "no answer" stays possible.
function renderBloatingTiming() {
  const wrap = $("#bloatingTiming");
  wrap.innerHTML = BLOATING_TIMINGS.map(
    (t) => `<button type="button" class="chip${currentEntry.bloatingTiming.includes(t) ? " selected" : ""}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`
  ).join("");
  wrap.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const tag = chip.dataset.tag;
      const wasSelected = currentEntry.bloatingTiming.includes(tag);
      currentEntry.bloatingTiming = wasSelected ? [] : [tag];
      wrap.querySelectorAll(".chip").forEach((c) => c.classList.toggle("selected", !wasSelected && c === chip));
    });
  });
}

function makeDynRow(container, kind, data) {
  const row = document.createElement("div");
  row.className = "dyn-row";
  if (kind === "substance") {
    row.innerHTML = `
      <input type="text" class="row-type" list="substanceTypeOptions" placeholder="Type" value="${escapeHtml(data.type || "")}" />
      <input type="text" class="row-detail" placeholder="Amount / notes" value="${escapeHtml(data.notes || "")}" />
      <button type="button" class="remove-row" aria-label="Remove">&times;</button>`;
  } else {
    row.innerHTML = `
      <input type="text" class="row-type" placeholder="Meal (e.g. lunch)" value="${escapeHtml(data.meal || "")}" />
      <input type="text" class="row-detail" placeholder="What / notes" value="${escapeHtml(data.notes || "")}" />
      <button type="button" class="remove-row" aria-label="Remove">&times;</button>`;
  }
  row.querySelector(".remove-row").addEventListener("click", () => row.remove());
  container.appendChild(row);
}

function renderRows(containerId, kind, items) {
  const container = $(containerId);
  container.innerHTML = "";
  items.forEach((item) => makeDynRow(container, kind, item));
}

function collectRows(containerId, kind) {
  const rows = $all(`${containerId} .dyn-row`);
  return rows
    .map((row) => {
      const type = row.querySelector(".row-type").value.trim();
      const detail = row.querySelector(".row-detail").value.trim();
      if (!type && !detail) return null;
      return kind === "substance" ? { type, notes: detail } : { meal: type, notes: detail };
    })
    .filter(Boolean);
}

function renderEntryForm() {
  SCALE_FIELDS.forEach((field) => {
    const val = currentEntry[field] || 5;
    $(`#${field}Scale`).value = val;
    $(`#${field}ScaleValue`).textContent = val;
  });
  renderMoodTags();
  $("#moodNotes").value = currentEntry.moodNotes || "";

  renderRows("#substanceRows", "substance", currentEntry.substances || []);
  renderRows("#foodRows", "food", currentEntry.food || []);

  $("#periodToggle").checked = !!currentEntry.period;
  $("#flowLevel").value = currentEntry.flow || "light";
  $("#flowRow").classList.toggle("hidden", !currentEntry.period);

  const bloatingVal = currentEntry.bloating || 0;
  $("#bloatingScale").value = bloatingVal;
  $("#bloatingScaleValue").textContent = bloatingVal;
  renderBloatingTiming();
  $("#bloatingNotes").value = currentEntry.bloatingNotes || "";

  $("#generalNotes").value = currentEntry.generalNotes || "";

  updateCycleHint();
}

// ---------- Cycle hint ----------
async function updateCycleHint() {
  const hint = $("#cycleDayHint");
  const all = await db.entries.orderBy("date").toArray();
  // Merge in the currently-edited (possibly unsaved) entry for the selected date.
  const merged = all.filter((e) => e.date !== currentEntry.date).concat([currentEntry]).sort((a, b) => (a.date < b.date ? -1 : 1));

  let periodStart = null;
  for (const e of merged) {
    if (e.date > currentEntry.date) break;
    if (e.period) {
      const prevIdx = merged.indexOf(e) - 1;
      const prev = prevIdx >= 0 ? merged[prevIdx] : null;
      const isStart = !prev || !prev.period || addDays(prev.date, 1) !== e.date;
      if (isStart) periodStart = e.date;
    }
  }

  if (!periodStart) {
    hint.textContent = "No period logged yet — once you do, cycle day tracking starts automatically.";
    return;
  }
  const dayNum = Math.round((new Date(currentEntry.date) - new Date(periodStart)) / 86400000) + 1;
  hint.textContent = `Cycle day ${dayNum} (period last started ${niceDate(periodStart)}).`;
}

// ---------- Entry form wiring ----------
function wireEntryForm() {
  SCALE_FIELDS.forEach((field) => {
    $(`#${field}Scale`).addEventListener("input", (e) => {
      $(`#${field}ScaleValue`).textContent = e.target.value;
    });
  });
  $("#bloatingScale").addEventListener("input", (e) => {
    $("#bloatingScaleValue").textContent = e.target.value;
  });

  $("#addSubstanceRow").addEventListener("click", () => makeDynRow($("#substanceRows"), "substance", {}));
  $("#addFoodRow").addEventListener("click", () => makeDynRow($("#foodRows"), "food", {}));

  $("#periodToggle").addEventListener("change", (e) => {
    $("#flowRow").classList.toggle("hidden", !e.target.checked);
  });

  $("#entryForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const entry = {
      date: currentDate,
      mood: Number($("#moodScale").value),
      energy: Number($("#energyScale").value),
      anxiety: Number($("#anxietyScale").value),
      stress: Number($("#stressScale").value),
      moodTags: Array.from(document.querySelectorAll("#moodTags .chip.selected")).map((c) => c.dataset.tag),
      moodNotes: $("#moodNotes").value.trim(),
      substances: collectRows("#substanceRows", "substance"),
      food: collectRows("#foodRows", "food"),
      period: $("#periodToggle").checked,
      flow: $("#flowLevel").value,
      bloating: Number($("#bloatingScale").value),
      bloatingTiming: Array.from(document.querySelectorAll("#bloatingTiming .chip.selected")).map((c) => c.dataset.tag),
      bloatingNotes: $("#bloatingNotes").value.trim(),
      generalNotes: $("#generalNotes").value.trim(),
      updatedAt: new Date().toISOString()
    };
    await db.entries.put(entry);
    currentEntry = entry;
    $("#saveStatus").textContent = `Saved ${niceDate(currentDate)}.`;
    updateCycleHint();
  });
}

// ---------- History ----------
function summarize(entry) {
  const parts = [];
  if (entry.mood) parts.push(`mood ${entry.mood}/10`);
  if (entry.energy) parts.push(`energy ${entry.energy}/10`);
  if (entry.anxiety) parts.push(`anxiety ${entry.anxiety}/10`);
  if (entry.stress) parts.push(`stress ${entry.stress}/10`);
  if (entry.moodTags && entry.moodTags.length) parts.push(entry.moodTags.join(", "));
  if (entry.substances && entry.substances.length) parts.push(`${entry.substances.length} substance entr${entry.substances.length === 1 ? "y" : "ies"}`);
  if (entry.food && entry.food.length) parts.push(`${entry.food.length} food entr${entry.food.length === 1 ? "y" : "ies"}`);
  if (entry.period) parts.push(`period (${entry.flow})`);
  if (entry.bloating) parts.push(`bloating ${entry.bloating}/10${entry.bloatingTiming && entry.bloatingTiming.length ? ` (${entry.bloatingTiming.join(", ")})` : ""}`);
  return parts.join(" · ") || "No details logged";
}

async function renderHistory(filterText = "") {
  const all = await db.entries.orderBy("date").reverse().toArray();
  const filtered = filterText
    ? all.filter((e) => {
        const haystack = [e.moodNotes, e.generalNotes, e.bloatingNotes, ...(e.substances || []).map((s) => `${s.type} ${s.notes}`), ...(e.food || []).map((f) => `${f.meal} ${f.notes}`)]
          .join(" ")
          .toLowerCase();
        return haystack.includes(filterText.toLowerCase());
      })
    : all;

  const list = $("#historyList");
  $("#historyEmpty").classList.toggle("hidden", all.length !== 0);
  list.innerHTML = filtered
    .map(
      (e) => `
    <li class="history-item" data-date="${e.date}">
      <div class="h-date">${niceDate(e.date)}</div>
      <div class="h-summary">${escapeHtml(summarize(e))}</div>
      <div class="h-actions">
        <button type="button" class="edit-btn" data-date="${e.date}">Edit</button>
        <button type="button" class="delete-btn" data-date="${e.date}">Delete</button>
      </div>
    </li>`
    )
    .join("");
}

function wireHistory() {
  $("#historySearch").addEventListener("input", (e) => renderHistory(e.target.value));

  $("#historyList").addEventListener("click", async (e) => {
    const date = e.target.dataset.date;
    if (!date) return;
    if (e.target.classList.contains("edit-btn")) {
      currentDate = date;
      $("#entryDate").value = date;
      await loadEntryForDate(date);
      switchTab("today");
    } else if (e.target.classList.contains("delete-btn")) {
      const ok = confirm(`Delete the entry for ${niceDate(date)}? This cannot be undone.`);
      if (!ok) return;
      await db.entries.delete(date);
      if (date === currentDate) {
        currentEntry = emptyEntry(currentDate);
        renderEntryForm();
      }
      renderHistory($("#historySearch").value);
    }
  });

  $("#exportJson").addEventListener("click", async () => {
    const all = await db.entries.orderBy("date").toArray();
    downloadFile(JSON.stringify(all, null, 2), "daily-log-export.json", "application/json");
  });

  $("#exportCsv").addEventListener("click", async () => {
    const all = await db.entries.orderBy("date").toArray();
    downloadFile(toCsv(all), "daily-log-export.csv", "text/csv");
  });
}

function toCsv(entries) {
  const header = ["date", "mood", "energy", "anxiety", "stress", "moodTags", "moodNotes", "substances", "food", "period", "flow", "bloating", "bloatingTiming", "bloatingNotes", "generalNotes"];
  const rows = entries.map((e) => [
    e.date,
    e.mood ?? "",
    e.energy ?? "",
    e.anxiety ?? "",
    e.stress ?? "",
    (e.moodTags || []).join("; "),
    e.moodNotes || "",
    (e.substances || []).map((s) => `${s.type}: ${s.notes}`).join("; "),
    (e.food || []).map((f) => `${f.meal}: ${f.notes}`).join("; "),
    e.period ? "yes" : "no",
    e.period ? e.flow || "" : "",
    e.bloating ?? "",
    (e.bloatingTiming || []).join("; "),
    e.bloatingNotes || "",
    e.generalNotes || ""
  ]);
  const escapeCell = (v) => `"${String(v).replace(/"/g, '""')}"`;
  return [header, ...rows].map((r) => r.map(escapeCell).join(",")).join("\n");
}

function downloadFile(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

init();
