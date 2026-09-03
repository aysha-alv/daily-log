/* Daily Log — local-only entry tracker.
 * Everything lives in IndexedDB (via Dexie) in this browser, on this device.
 * No network calls are made anywhere in this file. */

// ---------- Database ----------
const db = new Dexie("DailyLogDB");
db.version(1).stores({
  entries: "date", // date = "YYYY-MM-DD", primary key
  settings: "key"
});
db.version(2).stores({
  wearableDays: "date" // synced Google Health data, one row per calendar day
});

const DEFAULT_MOOD_TAGS = ["Anxious", "Calm", "Tired", "Energized", "Irritable", "Content", "Stressed", "Happy"];
// Starting list of quick-pick substance types — type any custom name into the
// row itself (it's a plain text field with these as suggestions, not a locked list).
const DEFAULT_SUBSTANCE_TYPES = [
  "Caffeine", "Alcohol", "Nicotine", "Cannabis/THC", "CBD",
  "Prescription medication", "OTC pain reliever", "Antihistamine",
  "Vitamins/Supplements", "Melatonin", "Energy drink",
  "Stimulant medication", "Antidepressant", "Benzodiazepine",
  "Psychedelics", "MDMA", "Cocaine", "Opioid", "Other"
];
const BLOATING_TIMINGS = ["Morning", "Afternoon", "Evening", "All day"];
// Sliders that follow the same 0/1-10 "how much" pattern, wired generically below.
const SCALE_FIELDS = ["mood", "energy", "anxiety", "stress", "social", "sleepQuality"];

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
    social: null,
    sleepQuality: null,
    hydration: null,
    outdoorsMinutes: null,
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
  wireWearable();
  await renderWearableSettings();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  // If we just came back from Google's consent screen, finish the handshake.
  // Otherwise, quietly refresh data in the background if we're due for it.
  if (window.location.search.includes("code=") || window.location.search.includes("error=")) {
    await handleOAuthRedirect();
  } else {
    maybeBackgroundSync();
  }

  // Best-effort catch-up: if today's auto-backup hasn't run yet (e.g. you
  // opened the app but didn't save an entry today), do it now.
  maybeBackupCsv();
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

// Moves a substance type to the front of the list (adding it if it's new),
// so the datalist dropdown always offers your most recently logged
// substances first. Matching is case-insensitive to avoid "Caffeine" and
// "caffeine" drifting into separate entries; the first-seen casing wins.
// Returns true if the in-memory list actually changed (caller decides
// whether that's worth persisting).
function touchSubstanceType(rawType) {
  const trimmed = rawType.trim();
  if (!trimmed) return false;
  const idx = substanceTypes.findIndex((t) => t.toLowerCase() === trimmed.toLowerCase());
  if (idx === 0) return false;
  const value = idx > -1 ? substanceTypes[idx] : trimmed;
  if (idx > -1) substanceTypes.splice(idx, 1);
  substanceTypes.unshift(value);
  return true;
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
// Tracks whether the currently-shown date is "today" *as a concept* rather
// than a specific date string — set false the moment the person manually
// picks a different day (deliberate backlogging, which should stick), and
// true again whenever they land back on today. Used by the visibility
// listener below to tell "backgrounded on today, reopened after midnight"
// (snap forward) apart from "deliberately looking at yesterday" (leave it).
let followingToday = true;

function goToDate(date) {
  currentDate = date;
  followingToday = currentDate === todayStr();
  $("#entryDate").value = currentDate;
  updateDateIndicator();
}

// Makes it unmistakable when you're not looking at today, since the date
// picker alone is easy to glance past — this is what was causing entries
// meant for today to get typed into a leftover "yesterday" view instead.
function updateDateIndicator() {
  const isToday = currentDate === todayStr();
  $("#jumpToday").classList.toggle("hidden", isToday);
  $("#notTodayBanner").classList.toggle("hidden", isToday);
  if (!isToday) {
    $("#notTodayBanner").textContent = `You're viewing ${niceDate(currentDate)}, not today`;
  }
  // The banner toggling changes the topbar's height, and the tabs bar below
  // it is sticky at a height that has to track that exactly — otherwise the
  // tabs either leave a gap or (worse) end up hidden behind the banner once
  // both are stuck at the top of a scrolled page. See the --topbar-h rule
  // on .tabs in style.css.
  syncTopbarHeight();
}

function syncTopbarHeight() {
  const topbar = document.querySelector(".topbar");
  if (topbar) document.documentElement.style.setProperty("--topbar-h", `${topbar.offsetHeight}px`);
}

function wireDateNav() {
  $("#entryDate").addEventListener("change", async (e) => {
    goToDate(e.target.value || todayStr());
    await loadEntryForDate(currentDate);
  });
  $("#prevDay").addEventListener("click", async () => {
    goToDate(addDays(currentDate, -1));
    await loadEntryForDate(currentDate);
  });
  $("#nextDay").addEventListener("click", async () => {
    goToDate(addDays(currentDate, 1));
    await loadEntryForDate(currentDate);
  });
  $("#jumpToday").addEventListener("click", async () => {
    goToDate(todayStr());
    await loadEntryForDate(currentDate);
  });

  // A phone browser/PWA that's backgrounded rather than closed keeps this
  // page's JS state alive — currentDate doesn't reset on its own just
  // because the calendar day rolled over while it sat hidden. If the
  // person was following "today" (not deliberately parked on a past day),
  // bring them forward to the real today the moment the app is visible
  // again; leave a deliberate backlog view exactly where they left it.
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    if (followingToday && currentDate !== todayStr()) {
      goToDate(todayStr());
      await loadEntryForDate(currentDate);
    }
  });

  // Rotating the phone or changing the system text size can change the
  // topbar's height without the banner itself toggling, so keep the tabs
  // bar's sticky offset in sync then too.
  window.addEventListener("resize", syncTopbarHeight);
}

// ---------- Entry load / render ----------
async function loadEntryForDate(date) {
  const existing = await db.entries.get(date);
  currentEntry = existing ? JSON.parse(JSON.stringify(existing)) : emptyEntry(date);
  renderEntryForm();
  $("#saveStatus").textContent = existing ? "Loaded a saved entry for this day." : "";
  updateDateIndicator();
  await renderWearableToday();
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
      <input type="text" class="row-type" list="substanceTypeOptions" placeholder="Type (or type your own)" value="${escapeHtml(data.type || "")}" />
      <input type="text" class="row-amount" placeholder="Amount (e.g. 200mg, 2 cups)" value="${escapeHtml(data.amount || "")}" />
      <input type="text" class="row-detail" placeholder="Notes (optional)" value="${escapeHtml(data.notes || "")}" />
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
      if (kind === "substance") {
        const amount = row.querySelector(".row-amount").value.trim();
        if (!type && !amount && !detail) return null;
        return { type, amount, notes: detail };
      }
      if (!type && !detail) return null;
      return { meal: type, notes: detail };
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

  const hydrationVal = currentEntry.hydration || 0;
  $("#hydrationScale").value = hydrationVal;
  $("#hydrationScaleValue").textContent = hydrationVal;
  $("#outdoorsInput").value = currentEntry.outdoorsMinutes ?? "";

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
  $("#hydrationScale").addEventListener("input", (e) => {
    $("#hydrationScaleValue").textContent = e.target.value;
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
      moodTags: Array.from(document.querySelectorAll("#moodTags .chip.selected")).map((c) => c.dataset.tag),
      moodNotes: $("#moodNotes").value.trim(),
      hydration: Number($("#hydrationScale").value),
      outdoorsMinutes: $("#outdoorsInput").value === "" ? null : Number($("#outdoorsInput").value),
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
    SCALE_FIELDS.forEach((field) => {
      entry[field] = Number($(`#${field}Scale`).value);
    });
    await db.entries.put(entry);
    currentEntry = entry;

    // Remember any substance typed in that isn't already in the list, and
    // bump whatever was used (new or existing) to the front, so the
    // dropdown naturally surfaces your most recently logged substances
    // first without you having to manage it under Settings.
    let substanceTypesChanged = false;
    entry.substances.forEach((s) => {
      if (s.type && touchSubstanceType(s.type)) substanceTypesChanged = true;
    });
    if (substanceTypesChanged) {
      await saveSubstanceTypes();
      renderSettingsLists();
      buildDatalist();
    }

    $("#saveStatus").textContent = `Saved ${niceDate(currentDate)}.`;
    updateCycleHint();

    // Best-effort daily backup: rides this real click's user-activation so
    // the browser reliably allows the auto-triggered download. No-ops if
    // today's backup already ran.
    maybeBackupCsv();
  });
}

// ---------- History ----------
function summarize(entry) {
  const parts = [];
  if (entry.mood) parts.push(`mood ${entry.mood}/10`);
  if (entry.energy) parts.push(`energy ${entry.energy}/10`);
  if (entry.anxiety) parts.push(`anxiety ${entry.anxiety}/10`);
  if (entry.stress) parts.push(`stress ${entry.stress}/10`);
  if (entry.social) parts.push(`social ${entry.social}/10`);
  if (entry.sleepQuality) parts.push(`sleep quality ${entry.sleepQuality}/10`);
  if (entry.hydration != null) parts.push(`${entry.hydration} cup${entry.hydration === 1 ? "" : "s"} water`);
  if (entry.outdoorsMinutes != null) parts.push(`${entry.outdoorsMinutes} min outdoors`);
  if (entry.moodTags && entry.moodTags.length) parts.push(entry.moodTags.join(", "));
  if (entry.substances && entry.substances.length) {
    parts.push(entry.substances.map((s) => `${s.type}${s.amount ? ` (${s.amount})` : ""}`).join(", "));
  }
  if (entry.food && entry.food.length) parts.push(`${entry.food.length} food entr${entry.food.length === 1 ? "y" : "ies"}`);
  if (entry.period) parts.push(`period (${entry.flow})`);
  if (entry.bloating) parts.push(`bloating ${entry.bloating}/10${entry.bloatingTiming && entry.bloatingTiming.length ? ` (${entry.bloatingTiming.join(", ")})` : ""}`);
  return parts.join(" · ") || "No details logged";
}

async function renderHistory(filterText = "") {
  const all = await db.entries.orderBy("date").reverse().toArray();
  const filtered = filterText
    ? all.filter((e) => {
        const haystack = [
          e.moodNotes, e.generalNotes, e.bloatingNotes,
          ...(e.substances || []).map((s) => `${s.type} ${s.amount || ""} ${s.notes}`),
          ...(e.food || []).map((f) => `${f.meal} ${f.notes}`)
        ]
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
      goToDate(date);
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
    const entries = await db.entries.orderBy("date").toArray();
    const wearableDays = await db.wearableDays.orderBy("date").toArray();
    downloadFile(JSON.stringify({ entries, wearableDays }, null, 2), "daily-log-export.json", "application/json");
  });

  $("#exportCsv").addEventListener("click", async () => {
    const all = await db.entries.orderBy("date").toArray();
    downloadFile(await toCsv(all), "daily-log-export.csv", "text/csv");
  });
}

async function toCsv(entries) {
  const wearableRows = await db.wearableDays.toArray();
  const wearableByDate = Object.fromEntries(wearableRows.map((w) => [w.date, w]));
  // Union of every date that has either a mood entry or wearable data, so
  // days with only wearable data (nothing logged manually) still get a row —
  // otherwise they'd silently vanish from a modeling export.
  const allDates = Array.from(new Set([...entries.map((e) => e.date), ...wearableRows.map((w) => w.date)])).sort();
  const entryByDate = Object.fromEntries(entries.map((e) => [e.date, e]));

  const header = [
    "date", "mood", "energy", "anxiety", "stress", "social", "sleepQuality", "hydrationCups", "outdoorsMinutes",
    "moodTags", "moodNotes", "substances", "food",
    "period", "flow", "bloating", "bloatingTiming", "bloatingNotes", "generalNotes",
    "wearableSteps", "wearableSleepHours", "wearableRestingHR",
    "wearableDistanceMeters", "wearableFloors", "wearableActiveZoneMinutes", "wearableAzmBreakdown",
    "wearableActiveMinutes", "wearableActiveMinutesBreakdown", "wearableHrZoneMinutes", "wearableHrZoneBreakdown",
    "wearableSedentaryMinutes", "wearableActiveCalories", "wearableBasalCalories",
    "wearableOxygenSaturationAvg", "wearableRespiratoryRate", "wearableHrvMs", "wearableHrvNonRemBpm",
    "wearableSkinTempCelsius", "wearableVo2Max", "wearableCardioFitnessLevel",
    "wearableHeartRateMin", "wearableHeartRateMax", "wearableHeartRateAvg", "wearableHeartRateSampleCount",
    "wearableExerciseCount", "wearableExerciseMinutes", "wearableExerciseCalories",
    "wearableWeightGrams", "wearableHeightMillimeters", "wearableBodyFatPct", "wearableBloodGlucoseMgDl",
    "wearableCoreBodyTempCelsius", "wearableIrregularRhythmAlerts", "wearableEcgReadingCount"
  ];
  const rows = allDates.map((date) => {
    const e = entryByDate[date] || {};
    const w = wearableByDate[date] || {};
    const exercises = w.exercises || [];
    return [
      date,
      e.mood ?? "",
      e.energy ?? "",
      e.anxiety ?? "",
      e.stress ?? "",
      e.social ?? "",
      e.sleepQuality ?? "",
      e.hydration ?? "",
      e.outdoorsMinutes ?? "",
      (e.moodTags || []).join("; "),
      e.moodNotes || "",
      (e.substances || []).map((s) => `${s.type}${s.amount ? " " + s.amount : ""}: ${s.notes}`).join("; "),
      (e.food || []).map((f) => `${f.meal}: ${f.notes}`).join("; "),
      e.period ? "yes" : e.period === false ? "no" : "",
      e.period ? e.flow || "" : "",
      e.bloating ?? "",
      (e.bloatingTiming || []).join("; "),
      e.bloatingNotes || "",
      e.generalNotes || "",
      w.steps ?? "",
      w.sleepMinutes != null ? (w.sleepMinutes / 60).toFixed(1) : "",
      w.restingHeartRate ?? "",
      w.distanceMeters ?? "",
      w.floors ?? "",
      w.activeZoneMinutes ?? "",
      w.azmBreakdown ? JSON.stringify(w.azmBreakdown) : "",
      w.activeMinutes ?? "",
      w.activeMinutesBreakdown ? JSON.stringify(w.activeMinutesBreakdown) : "",
      w.hrZoneMinutes ?? "",
      w.hrZoneBreakdown ? JSON.stringify(w.hrZoneBreakdown) : "",
      w.sedentaryMinutes ?? "",
      w.activeCalories ?? "",
      w.basalCalories ?? "",
      w.oxygenSaturationAvg ?? "",
      w.respiratoryRate ?? "",
      w.hrvMs ?? "",
      w.hrvNonRemBpm ?? "",
      w.skinTempCelsius ?? "",
      w.vo2Max ?? "",
      w.cardioFitnessLevel ?? "",
      w.heartRateMin ?? "",
      w.heartRateMax ?? "",
      w.heartRateAvg ?? "",
      w.heartRateSampleCount ?? "",
      exercises.length || "",
      exercises.length ? exercises.reduce((sum, x) => sum + (x.durationMinutes || 0), 0) : "",
      exercises.length ? exercises.reduce((sum, x) => sum + (x.calories || 0), 0) : "",
      w.weightGrams ?? "",
      w.heightMillimeters ?? "",
      w.bodyFatPct ?? "",
      w.bloodGlucoseMgDl ?? "",
      w.coreBodyTempCelsius ?? "",
      w.irregularRhythmAlerts ?? "",
      (w.ecgReadings || []).length || ""
    ];
  });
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

// Everything in this app lives only in this one browser's local storage —
// deleting the app (or its site data) deletes the data with it, which is
// exactly what happened once already. This writes a dated CSV snapshot to
// the device's normal Downloads/Files area (outside the app's own storage,
// so it survives an app delete/reinstall) at most once per calendar day.
// It's a floor, not a full solution — it only runs while the app is open,
// so a day you never open the app on won't get backed up, and it's still
// one-device-only. Runs after a save (a real tap, which browsers are most
// reliable about allowing a download from) and once on startup as a
// catch-up for days you open the app without editing today's entry.
async function maybeBackupCsv() {
  try {
    const lastRow = await db.settings.get("lastCsvBackupDate");
    const today = todayStr();
    if (lastRow && lastRow.value === today) return;
    const entries = await db.entries.orderBy("date").toArray();
    if (!entries.length) return;
    const csv = await toCsv(entries);
    downloadFile(csv, `daily-log-backup-${today}.csv`, "text/csv");
    await db.settings.put({ key: "lastCsvBackupDate", value: today });
  } catch (err) {
    // Best-effort — a blocked/failed auto-download should never break the
    // rest of the app.
    console.warn("Daily CSV backup failed:", err);
  }
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------- Wearable (Google Health) integration ----------
// Authorization Code + PKCE flow. Google's "Web application" OAuth clients
// require a client_secret on the token exchange even with PKCE, so that one
// step is relayed through a tiny stateless Cloudflare Worker that holds the
// secret (see oauth-relay-worker.js in the repo) — everything else, and all
// health data, still goes straight from this device to Google or stays
// local. Tokens are saved to the same local IndexedDB everything else uses.
// See PLAN.md / repo README for the Google Cloud project this talks to.
const GOOGLE_CLIENT_ID = "72281476021-puackbiqlbjfujnssit67qs672c583ir.apps.googleusercontent.com";
const GOOGLE_REDIRECT_URI = "https://aysha-alv.github.io/daily-log/";
const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://daily-log-oauth-relay.aysha-verdi.workers.dev";
const GOOGLE_HEALTH_API = "https://health.googleapis.com/v4";
const GOOGLE_HEALTH_SCOPES = [
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
  "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  "https://www.googleapis.com/auth/googlehealth.ecg.readonly",
  "https://www.googleapis.com/auth/googlehealth.irn.readonly",
  "https://www.googleapis.com/auth/googlehealth.location.readonly"
].join(" ");
// Every Google Health data type we know how to read, pulled on every sync.
// A handful of categories (period/ovulation tracking, nutrition, food, mood,
// symptoms) are write-only in Google's API for privacy reasons — no app can
// read them back, so they're intentionally left out; nothing we build can
// change that. ecg/irregular-rhythm/exercise-GPS need scopes that only take
// effect once the user reconnects (see GOOGLE_HEALTH_SCOPES above) — until
// then Google returns 403 for those specific types and sync just treats
// them as "not available yet" rather than an error.
const WEARABLE_DATA_TYPES = [
  "steps", "sleep", "daily-resting-heart-rate",
  "distance", "floors", "active-zone-minutes", "active-minutes", "active-energy-burned",
  "time-in-heart-rate-zone", "sedentary-period", "basal-energy-burned",
  "exercise", "heart-rate",
  "daily-oxygen-saturation", "daily-respiratory-rate",
  "daily-heart-rate-variability", "daily-sleep-temperature-derivations",
  "daily-vo2-max", "weight", "height", "body-fat", "blood-glucose",
  "core-body-temperature", "electrocardiogram", "irregular-rhythm-notification"
];
const WEARABLE_SYNC_DAYS = 14; // how many days back each sync re-checks
// Continuous heart rate can arrive extremely dense (Fitbit devices have been
// seen sending a reading every few seconds), so backfilling the full
// WEARABLE_SYNC_DAYS window for it every sync would mean tens of thousands
// of points and a very slow sync. It's fetched with its own short window
// instead — good enough to keep today and the last couple of days current,
// while every other signal still gets the full history.
const HEART_RATE_SYNC_DAYS = 3;
const BACKGROUND_SYNC_MIN_GAP_MS = 6 * 60 * 60 * 1000; // don't auto-sync more than every 6h

function randomBytes(len) {
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  return arr;
}
function base64UrlEncode(bytes) {
  let str = "";
  bytes.forEach((b) => (str += String.fromCharCode(b)));
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function sha256(input) {
  const data = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(digest);
}

async function startWearableConnect() {
  const verifier = base64UrlEncode(randomBytes(64));
  const challenge = base64UrlEncode(await sha256(verifier));
  const state = base64UrlEncode(randomBytes(16));
  sessionStorage.setItem("gh_pkce_verifier", verifier);
  sessionStorage.setItem("gh_oauth_state", state);
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: GOOGLE_REDIRECT_URI,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    scope: GOOGLE_HEALTH_SCOPES,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state
  });
  window.location.href = `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
}

async function handleOAuthRedirect() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const error = params.get("error");
  const returnedState = params.get("state");
  const expectedState = sessionStorage.getItem("gh_oauth_state");
  // Clean the URL right away so a page refresh never replays the code.
  window.history.replaceState({}, document.title, window.location.pathname);

  if (error) {
    await renderWearableSettings();
    $("#wearableConnectionState").textContent = `Connection cancelled (${error}).`;
    return;
  }
  if (!code || !expectedState || returnedState !== expectedState) {
    await renderWearableSettings();
    $("#wearableConnectionState").textContent = "Connection failed — please try again.";
    return;
  }
  const verifier = sessionStorage.getItem("gh_pkce_verifier");
  sessionStorage.removeItem("gh_pkce_verifier");
  sessionStorage.removeItem("gh_oauth_state");
  if (!verifier) {
    await renderWearableSettings();
    $("#wearableConnectionState").textContent = "Connection failed — please try again.";
    return;
  }

  try {
    const body = new URLSearchParams({
      code,
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: GOOGLE_REDIRECT_URI,
      grant_type: "authorization_code",
      code_verifier: verifier
    });
    const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    const tokenData = await res.json();
    if (!res.ok) throw new Error(tokenData.error_description || tokenData.error || "Token exchange failed");
    await saveWearableAuth(tokenData);
    switchTab("settings");
    $("#wearableConnectionState").textContent = "Connected! Syncing your data now…";
    await syncWearableData();
  } catch (err) {
    console.error("Google Health token exchange failed:", err);
    await renderWearableSettings();
    $("#wearableConnectionState").textContent = "Couldn't finish connecting — please try again.";
  }
}

async function saveWearableAuth(tokenData) {
  const now = Date.now();
  const existingRow = await db.settings.get("wearableAuth");
  const existing = existingRow ? existingRow.value : {};
  const auth = {
    accessToken: tokenData.access_token,
    // Google only sends a refresh_token on the first consent (or when prompt=consent
    // forces re-issue) — keep the old one if this particular response omitted it.
    refreshToken: tokenData.refresh_token || existing.refreshToken || null,
    expiresAt: now + (tokenData.expires_in || 3600) * 1000,
    refreshExpiresAt: tokenData.refresh_token_expires_in
      ? now + tokenData.refresh_token_expires_in * 1000
      : existing.refreshExpiresAt || null,
    connectedAt: existing.connectedAt || now
  };
  await db.settings.put({ key: "wearableAuth", value: auth });
  return auth;
}

async function getWearableAuth() {
  const row = await db.settings.get("wearableAuth");
  return row ? row.value : null;
}

async function disconnectWearable() {
  await db.settings.delete("wearableAuth");
  await renderWearableSettings();
}

// Returns a usable access token (refreshing first if it's stale), or null if
// the user needs to reconnect — no auth on file, or Google rejected the
// refresh (e.g. the 7-day testing-mode refresh token expired).
async function getValidAccessToken() {
  const auth = await getWearableAuth();
  if (!auth) return null;
  if (auth.expiresAt - 60000 > Date.now()) return auth.accessToken;
  if (!auth.refreshToken) return null;

  try {
    const body = new URLSearchParams({
      refresh_token: auth.refreshToken,
      client_id: GOOGLE_CLIENT_ID,
      grant_type: "refresh_token"
    });
    const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    const tokenData = await res.json();
    if (!res.ok) throw new Error(tokenData.error_description || tokenData.error || "Refresh failed");
    const updated = await saveWearableAuth(tokenData);
    return updated.accessToken;
  } catch (err) {
    console.warn("Google Health refresh token rejected — reconnect needed:", err);
    return null;
  }
}

function civilDate(dateStr) {
  const [year, month, day] = dateStr.split("-").map(Number);
  return { year, month, day };
}
function civilDateToStr(civil) {
  if (!civil) return null;
  const d = civil.date || civil;
  if (!d || !d.year) return null;
  return `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
}
function camelCase(kebab) {
  return kebab.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}
// Google's exact rollup value shape isn't the same guarantee across data
// types, so this tries the common patterns rather than assuming one. The
// full raw point is always kept alongside this in case the guess is wrong.
function extractRollupValue(point, dataType) {
  const candidates = [point.value, point[camelCase(dataType)], point.count, point.sum, point.average, point.total];
  for (const c of candidates) {
    if (c == null) continue;
    if (typeof c === "number") return c;
    if (typeof c === "string" && c.trim() !== "" && !isNaN(Number(c))) return Number(c);
    if (typeof c === "object") {
      for (const key of ["value", "count", "countSum", "minutes", "durationMinutes", "beatsPerMinute", "sum", "average"]) {
        if (typeof c[key] === "number") return c[key];
        if (typeof c[key] === "string" && !isNaN(Number(c[key]))) return Number(c[key]);
      }
    }
  }
  return null;
}

// Converts an RFC-3339 timestamp plus a Google-style UTC offset (e.g.
// "-14400s") into the local calendar date (YYYY-MM-DD) at that offset.
// Used for sleep, which is attributed to the day a session *ends*.
function isoWithOffsetToDateStr(iso, offsetStr) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const offsetSeconds = offsetStr ? parseInt(offsetStr, 10) || 0 : 0;
  const shifted = new Date(ms + offsetSeconds * 1000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

async function fetchDailyRollup(token, dataType, start, end) {
  const res = await fetch(`${GOOGLE_HEALTH_API}/users/me/dataTypes/${dataType}/dataPoints:dailyRollUp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ range: { start: { date: civilDate(start) }, end: { date: civilDate(end) } } })
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error?.message || `HTTP ${res.status}`), { body: json });
  return json.rollupDataPoints || [];
}

async function fetchDataPointsList(token, dataType, filter) {
  const url = `${GOOGLE_HEALTH_API}/users/me/dataTypes/${dataType}/dataPoints?${new URLSearchParams({ filter, pageSize: "100" })}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error?.message || `HTTP ${res.status}`), { body: json });
  return json.dataPoints || [];
}

// Same as fetchDataPointsList, but follows nextPageToken until it runs out
// (or maxPages does) instead of returning just the first page. High-volume
// types like heart-rate need this to get more than the first ~100 points.
async function fetchDataPointsAllPages(token, dataType, filter, maxPages = 10) {
  let all = [];
  let pageToken = "";
  for (let i = 0; i < maxPages; i++) {
    const params = { filter, pageSize: "1000" };
    if (pageToken) params.pageToken = pageToken;
    const url = `${GOOGLE_HEALTH_API}/users/me/dataTypes/${dataType}/dataPoints?${new URLSearchParams(params)}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(json.error?.message || `HTTP ${res.status}`), { body: json });
    all = all.concat(json.dataPoints || []);
    if (!json.nextPageToken) break;
    pageToken = json.nextPageToken;
  }
  return all;
}

// Google's rollup response wraps the number for a "...Sum" style field, but
// which field varies by data type ("countSum", "kcalSum", "millimetersSum"...).
// Rather than hardcode every suffix, just take the first numeric-looking
// "*Sum" (or "*Average") property found on the value object.
function extractSumValue(valueObj) {
  if (!valueObj || typeof valueObj !== "object") return null;
  for (const [key, v] of Object.entries(valueObj)) {
    if (!/(Sum|Average)$/.test(key)) continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

// "6900s" -> 6900. Google encodes durations as a seconds-suffixed string.
function parseDurationSeconds(str) {
  if (!str) return 0;
  const n = parseFloat(str);
  return Number.isFinite(n) ? n : 0;
}
function toNumber(v) {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Pulls every WEARABLE_DATA_TYPES signal for the sync window and stores
// whatever it can find per calendar day, alongside the raw response for
// full-fidelity export later. Google's API isn't uniform across types:
// some support the dailyRollUp action (steps, distance, floors...), some
// are already-daily summaries Google computes for us ("Daily*" types,
// list-only), some are session/event data dated by start time (exercise,
// ECG) or — for sleep specifically — by *end* time, since that's the
// morning you'd credit last night's sleep to, and some are point-in-time
// samples (heart rate, weight) aggregated here into daily stats. Each
// block below is independent and wrapped in its own try/catch, so one
// data type erroring (including a 403 for a scope not granted yet) never
// stops the rest of the sync.
async function syncWearableData() {
  const token = await getValidAccessToken();
  if (!token) {
    await renderWearableSettings();
    return;
  }
  $("#wearableConnectionState").textContent = "Syncing…";

  const end = todayStr();
  const start = addDays(end, -WEARABLE_SYNC_DAYS);
  // Google's ranges are closed-open (end is exclusive), so a query ending
  // "today" would silently omit all of today — no steps-so-far, no sleep
  // session that ended this morning, no resting-HR estimate computed from
  // last night. Push the query boundary one day past what we display so
  // today's partial data comes through instead of showing as unsynced
  // until tomorrow.
  const queryEnd = addDays(end, 1);
  // dailyRollUp caps how many days a single request can cover, and the cap
  // is stricter than 14 for some data types (INVALID_ROLLUP_QUERY_DURATION
  // at exactly 14 back + 1 forward = 15 days). One day shorter satisfies all
  // of them without a noticeable loss of history.
  const rollupStart = addDays(end, -(WEARABLE_SYNC_DAYS - 1));
  const heartRateStart = addDays(end, -HEART_RATE_SYNC_DAYS);

  const byDate = {};
  const ensureDay = (date) => (byDate[date] = byDate[date] || { date, raw: {} });
  // Some types have at most one point per day (steps, sleep); others can
  // have many (exercise sessions, ECG readings) — keep every raw point
  // rather than overwriting, so nothing is silently dropped from the export.
  const addRaw = (date, dataType, point) => {
    const day = ensureDay(date);
    (day.raw[dataType] = day.raw[dataType] || []).push(point);
  };
  const warn = (dataType, err) => {
    // A 403 here just means this sync's token doesn't have the scope this
    // type needs yet (e.g. ECG/IRN before reconnecting) — not a real error.
    if (err && err.status === 403) return;
    console.warn(`Google Health "${dataType}" sync error:`, err);
  };

  // ---- steps (rollup) ----
  try {
    const points = await fetchDailyRollup(token, "steps", start, queryEnd);
    points.forEach((point) => {
      const date = civilDateToStr(point.civilStartTime);
      if (!date) return;
      addRaw(date, "steps", point);
      const value = extractRollupValue(point, "steps");
      if (value != null) ensureDay(date).steps = value;
    });
  } catch (err) {
    warn("steps", err);
  }

  // ---- sleep (session, dated by when it ends) ----
  try {
    const filter = `sleep.interval.civil_end_time >= "${start}" AND sleep.interval.civil_end_time < "${queryEnd}"`;
    const points = await fetchDataPointsList(token, "sleep", filter);
    points.forEach((point) => {
      const interval = point.sleep && point.sleep.interval;
      if (!interval || !interval.startTime || !interval.endTime) return;
      const date = isoWithOffsetToDateStr(interval.endTime, interval.endUtcOffset);
      if (!date) return;
      addRaw(date, "sleep", point);
      const minutes = Math.round((Date.parse(interval.endTime) - Date.parse(interval.startTime)) / 60000);
      if (Number.isFinite(minutes) && minutes > 0) {
        const day = ensureDay(date);
        day.sleepMinutes = (day.sleepMinutes || 0) + minutes;
      }
    });
  } catch (err) {
    warn("sleep", err);
  }

  // ---- simple "Daily*" summaries: one point per day already computed by
  // Google, just pull the field(s) we want off it. ----
  const dailySummaryTypes = [
    ["daily-resting-heart-rate", "dailyRestingHeartRate", (v, day) => { day.restingHeartRate = toNumber(v.beatsPerMinute); }],
    ["daily-oxygen-saturation", "dailyOxygenSaturation", (v, day) => {
      day.oxygenSaturationAvg = toNumber(v.averagePercentage);
      day.oxygenSaturationLower = toNumber(v.lowerBoundPercentage);
      day.oxygenSaturationUpper = toNumber(v.upperBoundPercentage);
    }],
    ["daily-respiratory-rate", "dailyRespiratoryRate", (v, day) => { day.respiratoryRate = toNumber(v.breathsPerMinute); }],
    ["daily-heart-rate-variability", "dailyHeartRateVariability", (v, day) => {
      day.hrvMs = toNumber(v.averageHeartRateVariabilityMilliseconds);
      day.hrvNonRemBpm = toNumber(v.nonRemHeartRateBeatsPerMinute);
    }],
    ["daily-sleep-temperature-derivations", "dailySleepTemperatureDerivations", (v, day) => {
      day.skinTempCelsius = toNumber(v.nightlyTemperatureCelsius);
    }],
    ["daily-vo2-max", "dailyVo2Max", (v, day) => {
      day.vo2Max = toNumber(v.vo2Max);
      day.cardioFitnessLevel = v.cardioFitnessLevel || null;
    }]
  ];
  for (const [dataType, field, apply] of dailySummaryTypes) {
    try {
      const snakeField = field.replace(/([A-Z])/g, "_$1").toLowerCase();
      const filter = `${snakeField}.date >= "${start}" AND ${snakeField}.date < "${queryEnd}"`;
      const points = await fetchDataPointsList(token, dataType, filter);
      points.forEach((point) => {
        const value = point[field];
        if (!value) return;
        const date = civilDateToStr(value.date);
        if (!date) return;
        addRaw(date, dataType, point);
        apply(value, ensureDay(date));
      });
    } catch (err) {
      warn(dataType, err);
    }
  }

  // ---- cumulative daily totals via dailyRollUp (same shape as steps) ----
  const rollupTypes = [
    ["distance", (v, day) => { const mm = extractSumValue(v); if (mm != null) day.distanceMeters = mm / 1000; }],
    ["floors", (v, day) => { const n = extractSumValue(v); if (n != null) day.floors = n; }],
    ["active-energy-burned", (v, day) => { const n = extractSumValue(v); if (n != null) day.activeCalories = n; }],
    ["sedentary-period", (v, day) => { day.sedentaryMinutes = Math.round(parseDurationSeconds(v.durationSum) / 60); }],
    ["active-zone-minutes", (v, day) => {
      const cardio = toNumber(v.sumInCardioHeartZone) || 0;
      const peak = toNumber(v.sumInPeakHeartZone) || 0;
      const fatBurn = toNumber(v.sumInFatBurnHeartZone) || 0;
      day.activeZoneMinutes = cardio + peak + fatBurn;
      day.azmBreakdown = { cardio, peak, fatBurn };
    }],
    ["active-minutes", (v, day) => {
      const levels = v.activeMinutesRollupByActivityLevel || [];
      const breakdown = {};
      let total = 0;
      levels.forEach((l) => { const n = toNumber(l.activeMinutesSum) || 0; breakdown[l.activityLevel] = n; total += n; });
      day.activeMinutes = total;
      day.activeMinutesBreakdown = breakdown;
    }],
    ["time-in-heart-rate-zone", (v, day) => {
      const zones = v.timeInHeartRateZones || [];
      const breakdown = {};
      let totalMinutes = 0;
      zones.forEach((z) => { const mins = Math.round(parseDurationSeconds(z.duration) / 60); breakdown[z.heartRateZone] = mins; totalMinutes += mins; });
      day.hrZoneMinutes = totalMinutes;
      day.hrZoneBreakdown = breakdown;
    }]
  ];
  for (const [dataType, apply] of rollupTypes) {
    try {
      const points = await fetchDailyRollup(token, dataType, rollupStart, queryEnd);
      const camelField = camelCase(dataType);
      points.forEach((point) => {
        const date = civilDateToStr(point.civilStartTime);
        if (!date) return;
        addRaw(date, dataType, point);
        const value = point[camelField];
        if (value) apply(value, ensureDay(date));
      });
    } catch (err) {
      warn(dataType, err);
    }
  }

  // ---- basal-energy-burned: same shape as the rollup types above, but
  // Google doesn't support dailyRollUp for it — sum the interval points
  // ourselves instead. ----
  try {
    const filter = `basal_energy_burned.interval.civil_start_time >= "${start}" AND basal_energy_burned.interval.civil_start_time < "${queryEnd}"`;
    const points = await fetchDataPointsList(token, "basal-energy-burned", filter);
    points.forEach((point) => {
      const interval = point.basalEnergyBurned && point.basalEnergyBurned.interval;
      if (!interval || !interval.startTime) return;
      const date = isoWithOffsetToDateStr(interval.startTime, interval.startUtcOffset);
      if (!date) return;
      addRaw(date, "basal-energy-burned", point);
      const kcal = toNumber(point.basalEnergyBurned.kcal);
      if (kcal != null) {
        const day = ensureDay(date);
        day.basalCalories = (day.basalCalories || 0) + kcal;
      }
    });
  } catch (err) {
    warn("basal-energy-burned", err);
  }

  // ---- exercise sessions ----
  try {
    const filter = `exercise.interval.civil_start_time >= "${start}" AND exercise.interval.civil_start_time < "${queryEnd}"`;
    const points = await fetchDataPointsAllPages(token, "exercise", filter, 5);
    points.forEach((point) => {
      const interval = point.exercise && point.exercise.interval;
      if (!interval || !interval.startTime) return;
      const date = isoWithOffsetToDateStr(interval.startTime, interval.startUtcOffset);
      if (!date) return;
      addRaw(date, "exercise", point);
      const day = ensureDay(date);
      day.exercises = day.exercises || [];
      const summary = point.exercise.metricsSummary || {};
      day.exercises.push({
        type: point.exercise.exerciseType || null,
        startTime: interval.startTime,
        endTime: interval.endTime,
        durationMinutes: interval.endTime ? Math.round((Date.parse(interval.endTime) - Date.parse(interval.startTime)) / 60000) : null,
        calories: toNumber(summary.caloriesKcal),
        avgHeartRate: toNumber(summary.averageHeartRateBeatsPerMinute)
      });
    });
  } catch (err) {
    warn("exercise", err);
  }

  // ---- irregular rhythm notifications & ECG (need reconnect for scope) ----
  try {
    const filter = `irregular_rhythm_notification.interval.civil_start_time >= "${start}" AND irregular_rhythm_notification.interval.civil_start_time < "${queryEnd}"`;
    const points = await fetchDataPointsList(token, "irregular-rhythm-notification", filter);
    points.forEach((point) => {
      const interval = point.irregularRhythmNotification && point.irregularRhythmNotification.interval;
      if (!interval || !interval.startTime) return;
      const date = isoWithOffsetToDateStr(interval.startTime, interval.startUtcOffset);
      if (!date) return;
      addRaw(date, "irregular-rhythm-notification", point);
      const day = ensureDay(date);
      day.irregularRhythmAlerts = (day.irregularRhythmAlerts || 0) + 1;
    });
  } catch (err) {
    warn("irregular-rhythm-notification", err);
  }
  try {
    const filter = `electrocardiogram.interval.civil_start_time >= "${start}" AND electrocardiogram.interval.civil_start_time < "${queryEnd}"`;
    const points = await fetchDataPointsList(token, "electrocardiogram", filter);
    points.forEach((point) => {
      const interval = point.electrocardiogram && point.electrocardiogram.interval;
      if (!interval || !interval.startTime) return;
      const date = isoWithOffsetToDateStr(interval.startTime, interval.startUtcOffset);
      if (!date) return;
      addRaw(date, "electrocardiogram", point);
      const day = ensureDay(date);
      day.ecgReadings = day.ecgReadings || [];
      day.ecgReadings.push({
        time: interval.startTime,
        classification: point.electrocardiogram.resultClassification || null,
        avgBpm: toNumber(point.electrocardiogram.beatsPerMinuteAvg)
      });
    });
  } catch (err) {
    warn("electrocardiogram", err);
  }

  // ---- occasional point-in-time measurements (weight, height, etc.) —
  // usually empty unless logged manually, cheap to check anyway. ----
  const sampleTypes = ["weight", "height", "body-fat", "blood-glucose", "core-body-temperature"];
  const sampleFieldMap = {
    weight: (v, day) => { day.weightGrams = toNumber(v.weightGrams); },
    height: (v, day) => { day.heightMillimeters = toNumber(v.heightMillimeters); },
    "body-fat": (v, day) => { day.bodyFatPct = toNumber(v.percentage); },
    "blood-glucose": (v, day) => { day.bloodGlucoseMgDl = toNumber(v.bloodGlucoseMilligramsPerDeciliter); },
    "core-body-temperature": (v, day) => { day.coreBodyTempCelsius = toNumber(v.temperatureCelsius); }
  };
  for (const dataType of sampleTypes) {
    try {
      const field = camelCase(dataType);
      const snakeField = dataType.replace(/-/g, "_");
      const filter = `${snakeField}.sample_time.physical_time >= "${start}T00:00:00Z" AND ${snakeField}.sample_time.physical_time < "${queryEnd}T00:00:00Z"`;
      const points = await fetchDataPointsList(token, dataType, filter);
      points.forEach((point) => {
        const value = point[field];
        const civil = value && value.sampleTime && value.sampleTime.civilTime;
        const date = civil && civilDateToStr(civil);
        if (!date || !value) return;
        addRaw(date, dataType, point);
        sampleFieldMap[dataType](value, ensureDay(date));
      });
    } catch (err) {
      warn(dataType, err);
    }
  }

  // ---- continuous heart rate: short window only (see HEART_RATE_SYNC_DAYS),
  // aggregated to a daily min/max/avg/count rather than kept per-point. ----
  try {
    const filter = `heart_rate.sample_time.physical_time >= "${heartRateStart}T00:00:00Z" AND heart_rate.sample_time.physical_time < "${queryEnd}T00:00:00Z"`;
    const points = await fetchDataPointsAllPages(token, "heart-rate", filter, 20);
    const byDay = {};
    points.forEach((point) => {
      const value = point.heartRate;
      const civil = value && value.sampleTime && value.sampleTime.civilTime;
      const date = civil && civilDateToStr(civil);
      const bpm = value && toNumber(value.beatsPerMinute);
      if (!date || bpm == null) return;
      (byDay[date] = byDay[date] || []).push(bpm);
    });
    Object.entries(byDay).forEach(([date, bpms]) => {
      const day = ensureDay(date);
      day.heartRateMin = Math.min(...bpms);
      day.heartRateMax = Math.max(...bpms);
      day.heartRateAvg = Math.round((bpms.reduce((a, b) => a + b, 0) / bpms.length) * 10) / 10;
      day.heartRateSampleCount = bpms.length;
    });
  } catch (err) {
    warn("heart-rate", err);
  }

  const rows = Object.values(byDate);
  for (const row of rows) {
    const existing = await db.wearableDays.get(row.date);
    await db.wearableDays.put({ ...(existing || {}), ...row, syncedAt: new Date().toISOString() });
  }
  await db.settings.put({ key: "wearableLastSync", value: new Date().toISOString() });

  await renderWearableSettings();
  await renderWearableToday();
}

// Runs a sync in the background on ordinary page loads, without blocking
// startup and without nagging Google's API on every single visit.
async function maybeBackgroundSync() {
  const auth = await getWearableAuth();
  if (!auth) return;
  const lastSyncRow = await db.settings.get("wearableLastSync");
  const lastSync = lastSyncRow ? new Date(lastSyncRow.value).getTime() : 0;
  if (Date.now() - lastSync < BACKGROUND_SYNC_MIN_GAP_MS) return;
  syncWearableData().catch((err) => console.warn("Background wearable sync failed:", err));
}

function wireWearable() {
  $("#connectWearableBtn").addEventListener("click", startWearableConnect);
  $("#syncWearableBtn").addEventListener("click", syncWearableData);
  $("#disconnectWearableBtn").addEventListener("click", async () => {
    const ok = confirm("Disconnect your wearable? Data already synced to this device stays put.");
    if (!ok) return;
    await disconnectWearable();
  });
}

async function renderWearableSettings() {
  const auth = await getWearableAuth();
  const statusEl = $("#wearableConnectionState");
  const connectBtn = $("#connectWearableBtn");
  const syncBtn = $("#syncWearableBtn");
  const disconnectBtn = $("#disconnectWearableBtn");
  const lastSyncRow = await db.settings.get("wearableLastSync");

  if (!auth) {
    statusEl.textContent = "Not connected.";
    connectBtn.textContent = "Connect wearable";
    connectBtn.classList.remove("hidden");
    syncBtn.classList.add("hidden");
    disconnectBtn.classList.add("hidden");
    return;
  }

  const refreshExpired = auth.refreshExpiresAt && auth.refreshExpiresAt < Date.now();
  if (refreshExpired) {
    statusEl.textContent = "Connection expired — reconnect to keep syncing (Google logs testing-mode apps out after 7 days).";
    connectBtn.textContent = "Reconnect wearable";
    connectBtn.classList.remove("hidden");
    syncBtn.classList.add("hidden");
    disconnectBtn.classList.remove("hidden");
    return;
  }

  statusEl.textContent = lastSyncRow
    ? `Connected — last synced ${new Date(lastSyncRow.value).toLocaleString()}.`
    : "Connected — not synced yet.";
  connectBtn.classList.add("hidden");
  syncBtn.classList.remove("hidden");
  disconnectBtn.classList.remove("hidden");
}

async function renderWearableToday() {
  const card = $("#wearableTodayCard");
  if (!card) return;
  const statusEl = $("#wearableStatus");
  if (statusEl) {
    const lastSyncRow = await db.settings.get("wearableLastSync");
    statusEl.textContent = lastSyncRow ? `Synced ${new Date(lastSyncRow.value).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : "";
  }
  const row = await db.wearableDays.get(currentDate);
  const parts = [];
  if (row) {
    if (row.steps != null) parts.push(`<div class="wearable-stat"><span class="w-value">${Math.round(row.steps).toLocaleString()}</span><span class="w-label">steps</span></div>`);
    if (row.sleepMinutes != null) parts.push(`<div class="wearable-stat"><span class="w-value">${(row.sleepMinutes / 60).toFixed(1)}h</span><span class="w-label">sleep</span></div>`);
    if (row.restingHeartRate != null) parts.push(`<div class="wearable-stat"><span class="w-value">${Math.round(row.restingHeartRate)}</span><span class="w-label">resting HR</span></div>`);
    if (row.activeZoneMinutes != null) parts.push(`<div class="wearable-stat"><span class="w-value">${Math.round(row.activeZoneMinutes)}</span><span class="w-label">active zone min</span></div>`);
    if (row.activeCalories != null) parts.push(`<div class="wearable-stat"><span class="w-value">${Math.round(row.activeCalories)}</span><span class="w-label">active cal</span></div>`);
    if (row.oxygenSaturationAvg != null) parts.push(`<div class="wearable-stat"><span class="w-value">${row.oxygenSaturationAvg.toFixed(1)}%</span><span class="w-label">SpO2</span></div>`);
  }
  // This gate used to only check steps/sleep/restingHR, so a day with real
  // data in any of the other ~15 synced fields (active zone minutes, SpO2,
  // distance, exercise...) but nulls in just those three still showed "no
  // data" — checking parts.length instead means it only says that when the
  // day genuinely has nothing at all.
  if (parts.length === 0) {
    card.innerHTML = `<p class="hint">No wearable data synced for this day yet.</p>`;
    return;
  }
  // Everything else this syncs (distance, HR zones, exercise sessions,
  // HRV, respiratory rate, skin temp, VO2 max...) doesn't crowd this card —
  // it's all in the CSV/JSON export on the History tab for later analysis.
  card.innerHTML = `<div class="wearable-stats-row">${parts.join("")}</div>`;
}

init();
