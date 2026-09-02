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

  $("#hydrationInput").value = currentEntry.hydration ?? "";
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
      hydration: $("#hydrationInput").value === "" ? null : Number($("#hydrationInput").value),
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
    downloadFile(await toCsv(all), "daily-log-export.csv", "text/csv");
  });
}

async function toCsv(entries) {
  const wearableRows = await db.wearableDays.toArray();
  const wearableByDate = Object.fromEntries(wearableRows.map((w) => [w.date, w]));
  const header = [
    "date", "mood", "energy", "anxiety", "stress", "social", "sleepQuality", "hydrationCups", "outdoorsMinutes",
    "moodTags", "moodNotes", "substances", "food",
    "period", "flow", "bloating", "bloatingTiming", "bloatingNotes", "generalNotes",
    "wearableSteps", "wearableSleepHours", "wearableRestingHR"
  ];
  const rows = entries.map((e) => {
    const w = wearableByDate[e.date] || {};
    return [
      e.date,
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
      e.period ? "yes" : "no",
      e.period ? e.flow || "" : "",
      e.bloating ?? "",
      (e.bloatingTiming || []).join("; "),
      e.bloatingNotes || "",
      e.generalNotes || "",
      w.steps ?? "",
      w.sleepMinutes != null ? (w.sleepMinutes / 60).toFixed(1) : "",
      w.restingHeartRate ?? ""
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
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly"
].join(" ");
// Kebab-case Google Health data types pulled on every sync.
const WEARABLE_DATA_TYPES = ["steps", "sleep", "daily-resting-heart-rate"];
const WEARABLE_SYNC_DAYS = 14; // how many days back each sync re-checks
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

// Pulls each data type's data for the sync window and stores whatever
// numbers it can find per calendar day, alongside the raw response. Only
// "steps" actually supports the dailyRollUp action Google's API implies is
// universal — "sleep" and "daily-resting-heart-rate" are list-only, and
// sleep in particular is filtered (and dated) by when a session *ends*,
// not starts, since that's the morning you'd credit last night's sleep to.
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
  const byDate = {};
  const addRaw = (date, dataType, point) => {
    byDate[date] = byDate[date] || { date, raw: {} };
    byDate[date].raw[dataType] = point;
  };

  try {
    const points = await fetchDailyRollup(token, "steps", start, queryEnd);
    points.forEach((point) => {
      const date = civilDateToStr(point.civilStartTime);
      if (!date) return;
      addRaw(date, "steps", point);
      const value = extractRollupValue(point, "steps");
      if (value != null) byDate[date].steps = value;
    });
  } catch (err) {
    console.warn('Google Health "steps" sync error:', err);
  }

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
        byDate[date].sleepMinutes = (byDate[date].sleepMinutes || 0) + minutes;
      }
    });
  } catch (err) {
    console.warn('Google Health "sleep" sync error:', err);
  }

  try {
    const filter = `daily_resting_heart_rate.date >= "${start}" AND daily_resting_heart_rate.date < "${queryEnd}"`;
    const points = await fetchDataPointsList(token, "daily-resting-heart-rate", filter);
    points.forEach((point) => {
      const summary = point.dailyRestingHeartRate;
      if (!summary) return;
      const date = civilDateToStr(summary.date);
      if (!date) return;
      addRaw(date, "daily-resting-heart-rate", point);
      const value = extractRollupValue({ dailyRestingHeartRate: summary }, "daily-resting-heart-rate");
      if (value != null) byDate[date].restingHeartRate = value;
    });
  } catch (err) {
    console.warn('Google Health "daily-resting-heart-rate" sync error:', err);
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
  if (!row || (row.steps == null && row.sleepMinutes == null && row.restingHeartRate == null)) {
    card.innerHTML = `<p class="hint">No wearable data synced for this day yet.</p>`;
    return;
  }
  const parts = [];
  if (row.steps != null) parts.push(`<div class="wearable-stat"><span class="w-value">${Math.round(row.steps).toLocaleString()}</span><span class="w-label">steps</span></div>`);
  if (row.sleepMinutes != null) parts.push(`<div class="wearable-stat"><span class="w-value">${(row.sleepMinutes / 60).toFixed(1)}h</span><span class="w-label">sleep</span></div>`);
  if (row.restingHeartRate != null) parts.push(`<div class="wearable-stat"><span class="w-value">${Math.round(row.restingHeartRate)}</span><span class="w-label">resting HR</span></div>`);
  card.innerHTML = `<div class="wearable-stats-row">${parts.join("")}</div>`;
}

init();
