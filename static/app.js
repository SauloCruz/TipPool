/* Tavern Law Tip Pool — vanilla SPA, hash routing.
   Money crosses the API as integer cents; dollars only in the DOM. */

"use strict";

const view = document.getElementById("view");
const topbar = document.getElementById("topbar");
let ME = null;

/* ---------- helpers ---------- */

async function api(path, opts = {}) {
  const headers = { "Content-Type": "application/json" };
  const vid = sessionStorage.getItem("venueId");
  if (vid) headers["X-Venue-Id"] = vid;  // venue scope (M5)
  const res = await fetch(path, {
    headers,
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && !path.endsWith("/login")) {
    ME = null;
    location.hash = "#/login";
    throw new Error("signed out");
  }
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch {}
    throw new Error(msg);
  }
  return res.json();
}

function toast(msg, isErr = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = isErr ? "err" : "";
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.hidden = true; }, isErr ? 5000 : 1800);
}

const fmt = (cents) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/* ---------- time is always VENUE time ----------
   Every instant on screen is rendered in the venue's own timezone, never the
   device's. The owner travels, and a browser left on another clock silently
   re-buckets everything it formats: in Japan (UTC+9 against Seattle's UTC-7)
   a 15:28 clock-in reads 07:28 the next morning. That is exactly how Square's
   own dashboard showed a Poquitos week as 54.77 h against our 51.22 — it
   bucketed by the laptop (2026-10-24). Our figures come from the server, which
   uses venue.timezone, so only the formatting here could ever drift. */
const venueTz = () =>
  ME?.venue?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;

/* Server timestamps are UTC; some carry an offset and some do not. */
const asDate = (iso) =>
  new Date(/[Z+]|-\d\d:\d\d$/.test(String(iso).slice(10)) ? iso : iso + "Z");

const tzTime = (iso) => iso
  ? asDate(iso).toLocaleTimeString("en-US",
      { timeZone: venueTz(), hour: "numeric", minute: "2-digit" })
  : "";

const tzDate = (iso) => iso
  ? asDate(iso).toLocaleDateString("en-US",
      { timeZone: venueTz(), month: "short", day: "numeric" })
  : "";

const tzStamp = (iso) => iso ? `${tzDate(iso)} ${tzTime(iso)}` : "";

/* A short label for the venue's zone ("PDT"), so a figure on screen says which
   clock it is on without spelling out the IANA name. */
const tzLabel = () => {
  try {
    return new Intl.DateTimeFormat("en-US",
      { timeZone: venueTz(), timeZoneName: "short" })
      .formatToParts(new Date())
      .find((p) => p.type === "timeZoneName").value;
  } catch { return venueTz(); }
};

const deviceTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/* Shift a YYYY-MM-DD by whole days without going through the device clock.
   Building a Date at local noon and reading it back with toISOString() is a
   day out for anyone east of UTC+12, and the previous/next buttons on the day
   screen are exactly where that would bite. */
function shiftDate(dateStr, days) {
  const d = new Date(dateStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function centsFromInput(el) {
  const v = parseFloat(String(el.value).replace(/[$,]/g, ""));
  return Number.isFinite(v) ? Math.round(v * 100) : 0;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined) node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined) continue;
    node.append(c.nodeType ? c : document.createTextNode(c));
  }
  return node;
}

const esc = (s) => String(s);

const FLAG_TEXT = {
  negative_foh_pool:
    "Negative FOH pool — kitchen allocation exceeds tips. FOH payouts are $0; owner decides how to cover the shortfall.",
  boh_allocation_without_boh:
    "Food sales but no kitchen staff marked as worked — the BOH share has nowhere to go.",
  undistributed_foh_pool: "Tips entered but no FOH hours — pool is undistributed.",
  undistributed_gratuity: "Auto-gratuity entered but no FOH hours.",
  negative_gratuity: "Auto-gratuity is negative — check the entry.",
};

/* ---------- router ---------- */

const routes = {
  login: renderLogin,
  venues: renderVenuePicker,      // M5: pick a venue before anything else
  day: renderDayDispatch,         // per-venue tip model
  period: renderPeriod,
  export: renderExport,
  employees: renderEmployees,
  settings: renderSettings,
  users: renderUsers,
  audit: renderAudit,
  "print-summary": renderPrintSummary,   // M4: printable/signable period report
  "print-4070": renderPrint4070,         // LF: Form 4070 facsimile per employee
  "print-stubs": renderPrintStubs,       // pay-envelope slip per employee
  "print-payroll": renderPrintPayroll,   // lean sheet for keying into payroll
};

function renderDayDispatch(dateArg) {
  const model = ME.venue.tip_model;
  if (model === "PERCENT_TIPOUT") return renderDayLF(dateArg);
  if (model === "POINTS_HOURS") return renderDayPoq(dateArg);
  return renderDay(dateArg);
}

/* The date input is an invisible overlay on the heading, which nobody finds.
   This is the visible way in — it matters most when jumping from the end of
   one period to the start of another, where the arrows are a long walk. */
function datePickButton(datePick) {
  const b = el("button", { class: "ghost small", type: "button",
                           title: "Jump to a date" }, "🗓");
  b.addEventListener("click", () => {
    try { datePick.showPicker(); } catch { datePick.focus(); }
  });
  return b;
}

/** Confirm prompts are a per-user preference (see /api/me/prefs). An admin
 *  re-running a stretch of days finds them pure friction; a manager closing
 *  one night wants the guardrail. Neither finalize nor reopen destroys
 *  anything — snapshots are kept and versioned — so this is safe to skip. */
function askFirst(message) {
  if (ME?.prefs?.skip_confirmations) return true;
  return confirm(message);
}

const ISSUE_TEXT = {
  unmapped_category: (d) =>
    `Unmapped Square categories: ${Object.values(d).join(", ")}. Map them in Setup, then pull again — food sales are blocked until then.`,
  unmapped_team_member: (d) =>
    `Unknown Square team members clocked in (${d.join(", ")}). Link them in Setup, then pull again — hours and cash tips are blocked until then.`,
  missing_clockout: (d) =>
    `Missing clock-out: ${d.join(", ")} — their FOH hours were skipped; adjust manually if needed.`,
  unmapped_job_title: (d) =>
    `Unmapped Square job title${d.length > 1 ? "s" : ""}: ${d.join(", ")}. Map ${d.length > 1 ? "them" : "it"} in Setup and pull again — shifts are blocked until then, so nobody is silently valued at zero.`,
  invalid_timecard: (d) =>
    `Timecard with no duration (clock-out not after clock-in): ${d.join(", ")} — counted as 0 hours. Usually a same-minute double punch; fix it in Square and pull again if those hours should count.`,
  all_cash_tips_zero: () =>
    "Every declared cash tip is $0 — possible skipped declarations at clock-out.",
  uncataloged_line_items: (d) =>
    `${fmt(d.gross_cents)} of custom-amount sales have no catalog item and were not counted as food.`,
  unattributed_tips: (d) =>
    `${fmt(d.cents)} in card tips have no server attached — assign them or mark house before finalizing.`,
  role_mismatch: (d) => `Role mismatch (assigned role wins): ${d.join("; ")}`,
  job_role_mismatch: (d) =>
    `The job clocked in under disagrees with the Staff screen: ${d.join("; ")}. The job wins for tonight — fix the Staff record if it is wrong.`,
  unmatched_service_charge: (d) =>
    `${fmt(d.cents)} of service charges matched nothing and were NOT pooled: ${d.names.join(", ")}. If that is staff money, add the name in Setup under auto-gratuity and pull again.`,
  short_kitchen_shift: (d) =>
    `Very short kitchen punch: ${d.join(", ")}. They are on tonight's roster and will take a full even share — untick them below if it was a mis-punch.`,
  pick_event_bartender: (d) =>
    `More than one bartender was on during the event (${d.join(", ")}). Pick the one who worked it under Private event — the app will not guess.`,
  event_house_charge: (d) =>
    `Kept out of the pool (house fee): ${d.join(", ")}.`,
  event_non_gratuity_charge: (d) =>
    `The event ticket carries ${d.length > 1 ? "charges" : "a charge"} that ${d.length > 1 ? "are" : "is"} not gratuity (${d.join(", ")}). Held OUT of the event pool — the 3% administrative fee is the organising manager's and never touches staff. Check it is not a staff charge under an unexpected name.`,
  event_from_charges: (d) =>
    `Event found on ticket${d.length > 1 ? "s" : ""} ${d.join(", ")} by its event charges (not rung under Event Host).`,
  no_event_bartender: () =>
    "An event ran but no bartender's shift overlapped it — check the event times if a bartender should share the event pool.",
};

/* Issue codes that only report what the pull did. They need no decision, so
   they render as quiet grey lines rather than yellow boxes — yellow is kept
   for things the manager has to look at (owner 2026-12-15). */
const INFO_ISSUES = new Set(["event_from_charges", "event_house_charge"]);

/* POINTS_HOURS day flags. Each one asks the manager for a decision — none of
   them means the arithmetic is wrong — so the day screen spells them out and
   offers to mark them reviewed, which clears the ⚠ on the period screen. */
const POQ_FLAG_TEXT = {
  no_foh_worked:
    "Tips were pooled but nobody worked a front-of-house job — the 80% has nowhere to go.",
  no_boh_worked:
    "Tips were pooled but nobody worked a kitchen job — the 20% has nowhere to go. It is NOT handed to FOH.",
  negative_tips: "Pooled tips came out negative — check the refunds.",
  negative_gratuity: "Auto-gratuity came out negative — check the refunds.",
  event_staff_without_event_money:
    "Someone clocked in on an event job but no event money is entered.",
  event_no_busser_worked:
    "No busser worked: their 3% of the event's FOH portion stayed with the event's own staff.",
  event_no_expo_worked:
    "No expo, food runner or busser worked: the expo 3% of the event's FOH portion stayed with the event's own staff.",
  event_no_host_worked:
    "No host or busser worked: the host 3% of the event's FOH portion stayed with the event's own staff.",
  event_no_event_service_staff:
    "Event money is entered but nobody clocked in on an event job, and no bartender is drafted — the service pool has nobody to pay.",
  event_no_boh_worked:
    "The event's 20% kitchen portion has nobody to pay — no kitchen hours that day.",
  event_bartender_hours_capped:
    "The event hours entered for the bartender are more than they clocked as a bartender that day — only the hours actually worked were credited. Check the hours, or the clock-in.",
  event_card_portion_capped:
    "The card-handled portion pulled from Square is larger than the event money now entered, so the processing fee was taken on the smaller figure. Re-pull if the event money was edited by mistake.",
};

const LF_INFO_FLAGS = new Set(["no_host_resplit"]);
const LF_FLAG_TEXT = {
  no_host_resplit:
    "Reminder: no host tonight — the 10% host share went to the busser pool. Servers 65% / bussers 30% / kitchen 5%.",
  no_host_low_bussers:
    "No host AND thin busser coverage tonight — check staffing (threshold set in Setup).",
  busser_pool_returned_to_servers:
    "No bussers tonight — the busser pool returned to the contributing servers.",
  boh_pool_returned_to_servers:
    "No kitchen staff tonight — the kitchen pool returned to the contributing servers.",
  host_pool_returned_to_servers:
    "Host pool had no recipients — returned to the contributing servers.",
  undistributed_gratuity: "Auto-gratuity entered but no front-of-house hours.",
  unattributed_tips_unresolved:
    "Unattributed tips remain — assign them to a server or mark them house before finalizing.",
  unattributed_tips_overresolved:
    "Assignments exceed the unattributed bucket — reduce them before finalizing.",
};

const sortNumKeys = (o) =>
  Object.fromEntries(Object.keys(o).sort((a, b) => a - b).map((k) => [k, o[k]]));
const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function route() {
  let [name, arg] = location.hash.replace(/^#\//, "").split("/");
  if (!ME && name !== "login") {
    try { ME = await api("/api/me"); } catch { return; }
  }
  // M5: venue must be picked before any venue-scoped screen
  if (ME && name !== "login" && name !== "venues"
      && !sessionStorage.getItem("venueId") && (ME.venues || []).length > 1) {
    name = "venues";
  }
  const fn = routes[name] || (() => { location.hash = ME ? "#/day" : "#/login"; });
  topbar.hidden = !ME || name === "login" || name === "venues";
  const chip = document.getElementById("venuechip");
  if (ME) chip.textContent = ME.venue?.name || "venue";
  drawTravelNote();
  document.querySelectorAll("#topbar a").forEach((a) => {
    a.classList.toggle("active", a.dataset.nav === name);
    if (a.hasAttribute("data-admin")) a.style.display = ME?.role === "admin" ? "" : "none";
    if (a.hasAttribute("data-super")) a.style.display = ME?.super_admin ? "" : "none";
  });
  view.textContent = "";
  view.className = name === "audit" ? "auditpage"
    : name.startsWith("print-") ? "printpage" : "";
  try { await fn(arg); } catch (e) { toast(e.message, true); }
}

/* Say so when the device is on another clock. Everything on screen is already
   in venue time, but a traveller comparing against Square's dashboard — which
   buckets by the browser — needs to know the two are not on the same day
   boundary before deciding one of them is wrong (2026-10-24, Japan). */
function drawTravelNote() {
  let note = document.getElementById("travelnote");
  const away = ME && ME.venue?.timezone && deviceTz() !== ME.venue.timezone;
  if (!away) { if (note) note.remove(); return; }
  if (!note) {
    note = el("div", { id: "travelnote", class: "travelnote" });
    document.getElementById("topbar").insertAdjacentElement("afterend", note);
  }
  note.textContent = `Times shown in venue time (${tzLabel()}). `
    + `This device is on ${deviceTz()} — Square's own screens follow the device, `
    + `so its day boundaries may not match.`;
}

document.getElementById("venuechip").addEventListener("click", () => {
  sessionStorage.removeItem("venueId");
  location.hash = "#/venues";
  route();
});

async function renderVenuePicker() {
  const cards = el("div", { class: "venuecards" },
    el("h1", { style: "text-align:center" }, "Choose a venue"),
    el("div", { class: "hint", style: "text-align:center;margin-bottom:8px" },
      "Everything you see next — days, staff, exports — belongs to the venue you pick."));
  for (const v of ME.venues || []) {
    const card = el("button", { class: "venuecard", type: "button" },
      el("div", { class: "vn" }, v.name),
      el("div", { class: "vm" },
        v.tip_model === "PERCENT_TIPOUT" ? "Percent tip-out (65/20/10/5)"
          : v.tip_model === "POINTS_HOURS" ? "Points pool (80/20)"
          : "Hourly tip pool"));
    card.addEventListener("click", async () => {
      sessionStorage.setItem("venueId", String(v.id));
      ME = await api("/api/me");  // re-read scoped to the chosen venue
      location.hash = "#/day";
      route();
    });
    cards.append(card);
  }
  view.append(cards);
}

window.addEventListener("hashchange", route);
document.getElementById("logout").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" });
  ME = null;
  location.hash = "#/login";
});

/* ---------- login ---------- */

function renderLogin() {
  const email = el("input", { type: "email", autocomplete: "username", placeholder: "email" });
  const pass = el("input", { type: "password", autocomplete: "current-password", placeholder: "password" });
  const form = el("form", { class: "login" },
    el("img", { class: "loginlogo", src: "/static/logo.png",
                alt: "TipPool — tip pool management made simple" }),
    el("label", {}, "Email"), email,
    el("label", {}, "Password"), pass,
    el("div", { style: "margin-top:16px" },
      el("button", { type: "submit", style: "width:100%" }, "Sign in")),
  );
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      await api("/api/login", { method: "POST", body: { email: email.value, password: pass.value } });
      ME = await api("/api/me");
      location.hash = "#/day";
    } catch (e) { toast(e.message, true); }
  });
  view.append(form);
  email.focus();
}

/* ---------- daily review ---------- */

const MONEY_FIELDS = [
  ["food_sales_cents", "Food sales (non-alcohol)"],
  ["event_food_sales_cents", "Event food sales"],
  ["credit_tips_cents", "Credit card tips"],
  ["cash_tips_cents", "Cash tips (declared)"],
  ["event_tips_cents", "Event tips"],
  ["auto_gratuity_cents", "Auto-gratuity (service charges)"],
];

/* ---------- daily review: stepper wizard (Direction C) ----------
   Confirm → Enter → Review → Lock. Same API, same collectInputs shape,
   same debounced PUT; steps are local view state only. */

const STEPPER_MONEY = [
  ["food_sales_cents", "Food sales (non-alcohol)"],
  ["credit_tips_cents", "Credit card tips"],
  ["auto_gratuity_cents", "Auto-gratuity"],
  ["cash_tips_cents", "Cash tips (declared)"],
];

async function renderDay(dateArg) {
  const dateStr = dateArg || ME.today;
  const [day, employees] = await Promise.all([
    api(`/api/days/${dateStr}`),
    api("/api/employees"),
  ]);
  const foh = employees.filter((e) => e.pool_role === "FOH" && e.active);
  const boh = employees.filter((e) => e.pool_role === "BOH" && e.active);
  const finalized = day.status === "finalized";
  const inputs = day.inputs;
  const sq = day.square;
  const sqVal = sq?.values || {};

  /* ---- local view state ---- */
  let computed = day.computed;
  let cashConfirmed = false;
  const clockResolved = new Set(); // employee ids acknowledged (0h or edited)
  let saveTimer = null, saving = false;

  const missingNames = new Set(
    (sq?.issues || []).find((i) => i.code === "missing_clockout")?.detail || []);
  const cashZeroFlagged = (sq?.issues || []).some((i) => i.code === "all_cash_tips_zero");
  const blockedFields = sq?.blocked_fields || [];

  /* ---- shared save/compute plumbing (same PUT payload as legacy) ---- */
  const moneyEls = {}, hourEls = {}, bohChecks = {}, doorChecks = {};
  const hourFilters = [];
  /** Round hours UP to the next whole increment, mirroring the server
   *  (engine.round_hours_up). Float-safe: work in increment steps. */
  function roundHoursUp(h) {
    const inc = computed?.hours_increment || 0.05;
    return parseFloat((Math.ceil((h / inc).toFixed(6)) * inc).toFixed(2));
  }
  function collectInputs() {
    const out = { boh_worked: [], foh_hours: {}, contractor_hours: {}, door_worked: [],
                  // derived by the pull from each shift's Square job, and
                  // attached by hand on this screen — round-tripped so a save
                  // of the hours never drops either
                  foh_role_weights: inputs.foh_role_weights || {},
                  event_deposit_ids: inputs.event_deposit_ids || [] };
    for (const key of [...STEPPER_MONEY.map(([k]) => k),
                       "event_food_sales_cents", "event_tips_cents"]) {
      out[key] = centsFromInput(moneyEls[key]);
    }
    boh.forEach((e) => {
      if (bohChecks[e.id].checked) out.boh_worked.push(e.id);
      // recorded for pay; the kitchen split itself is per head, not per hour
      if (e.is_contractor && hourEls[e.id]) {
        const h = parseFloat(hourEls[e.id].value);
        if (h > 0) out.contractor_hours[e.id] = h;
      }
    });
    foh.forEach((e) => {
      const h = parseFloat(hourEls[e.id].value);
      // A contractor's hours are always typed, and they keep their own field:
      // putting them in foh_hours would mark that whole map an override and
      // freeze everyone else's hours against the next pull.
      if (h > 0) (e.is_contractor ? out.contractor_hours : out.foh_hours)[e.id] = h;
      // only meaningful alongside hours — a door mark with 0h weighs nothing
      if (h > 0 && doorChecks[e.id]?.checked) out.door_worked.push(e.id);
    });
    return out;
  }
  const statusEl = el("span", { class: "status" },
    finalized ? `Finalized ${day.finalized_at?.slice(0, 10) || ""}` : "");
  function scheduleSave() {
    if (finalized) return;
    statusEl.textContent = "…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 600);
  }
  async function saveNow() {
    if (finalized) return;
    if (saving) { scheduleSave(); return; }  // don't drop edits made mid-save
    saving = true;
    try {
      const updated = await api(`/api/days/${dateStr}`, { method: "PUT", body: collectInputs() });
      computed = updated.computed;
      statusEl.textContent = "Saved";
      refreshAll();
    } catch (e) {
      statusEl.textContent = "";
      toast(e.message, true);
    } finally {
      saving = false;
    }
  }

  /* ---- provenance (derived live, same rules as legacy refreshBadges) ---- */
  function provenance(field) {
    if (!sq) return "manual";
    if (blockedFields.includes(field)) return "blocked";
    if (!(field in sqVal)) return "manual";
    let cur;
    const c = collectInputs();
    if (field === "foh_hours") cur = sortNumKeys(c.foh_hours);
    else if (field === "boh_worked") cur = c.boh_worked.slice().sort((a, b) => a - b);
    else cur = c[field];
    let ref = sqVal[field];
    if (field === "foh_hours") ref = sortNumKeys(ref);
    if (field === "boh_worked") ref = ref.slice().sort((a, b) => a - b);
    return deepEq(cur, ref) ? "square" : "override";
  }

  /* ---- header ---- */
  const dayDate = new Date(dateStr + "T12:00:00");
  const nice = dayDate.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const caption = el("div", { class: "hint" }, "");
  // Same date navigation as the other two day screens: step a day at a time,
  // tap the date itself, or use the picker button — the invisible tap target
  // alone is not discoverable (owner 2026-08-30).
  const datePick = el("input", { type: "date", value: dateStr,
    style: "position:absolute;inset:0;opacity:0;width:100%;height:100%" });
  datePick.addEventListener("change", () => {
    if (datePick.value) location.hash = `#/day/${datePick.value}`;
  });
  const shift = (days) => {
    location.hash = `#/day/${shiftDate(dateStr, days)}`;
  };
  view.append(
    el("div", { class: "row spread", style: "margin:6px 2px 12px" },
      el("div", { style: "position:relative" },
        el("h1", { style: "margin:0", onclick: () => { try { datePick.showPicker(); } catch { datePick.focus(); } } },
          nice), datePick, caption),
      el("div", { class: "row" },
        el("button", { class: "ghost small", onclick: () => shift(-1) }, "‹"),
        datePickButton(datePick),
        el("button", { class: "ghost small", onclick: () => shift(1) }, "›"),
        el("span", { class: `badge ${day.status}` }, day.status.replace("_", " ")))),
  );

  // One screen, not a four-step wizard (owner 2026-08-30). Square now pulls
  // six of the seven daily figures, so the walk-through was mostly clicking
  // "next" past values that were already right. Everything is on the page and
  // the checks that used to gate each step now gate the Finalize button.
  function renderRail() {
    caption.textContent = finalized
      ? `Finalized ${day.finalized_at?.slice(0, 10) || ""}`
      : `${ME.venue.name} · hourly tip pool`;
  }

  /* blocking issues are unmissable on every step */
  for (const issue of (sq?.issues || []).filter((i) => i.severity === "blocking")) {
    view.append(el("div", { class: "flag bad" },
      (ISSUE_TEXT[issue.code] || (() => issue.code))(issue.detail)));
  }

  /* ---- step containers ---- */
  const panes = { 1: el("div"), 2: el("div"), 3: el("div"), 4: el("div") };
  view.append(panes[1], panes[2], panes[3], panes[4]);

  /* ===== STEP 1 — Confirm ===== */
  {
    const p = panes[1];
    p.append(el("div", { class: "seclabel" }, "Tonight's money — from Square"),
             el("p", { class: "stepsub" }, "Edit any value to override — the badge flips and you can revert."));
    if (!finalized) {
      const pullBtn = el("button", { class: "ghost small" }, "⟳ Pull from Square");
      pullBtn.addEventListener("click", async () => {
        pullBtn.disabled = true;
        try {
          await api(`/api/days/${dateStr}/pull`, { method: "POST" });
          toast("Pulled from Square");
          route();
        } catch (e) { toast(e.message, true); pullBtn.disabled = false; }
      });
      p.append(el("div", { class: "pullbar" }, pullBtn,
        el("span", { class: "hint" },
          sq ? `Last pulled ${tzStamp(sq.pulled_at)} ${tzLabel()}` : "Not pulled yet")));
    }
    for (const issue of (sq?.issues || []).filter(
        (i) => i.severity === "warning" && !["all_cash_tips_zero", "missing_clockout"].includes(i.code))) {
      p.append(el("div", { class: "flag" }, (ISSUE_TEXT[issue.code] || (() => issue.code))(issue.detail)));
    }
    for (const [key, label] of STEPPER_MONEY) {
      const input = el("input", { inputmode: "decimal", type: "text",
        value: (inputs[key] / 100).toFixed(2), ...(finalized ? { disabled: "" } : {}) });
      input.addEventListener("input", scheduleSave);
      input.addEventListener("blur", () => { input.value = (centsFromInput(input) / 100).toFixed(2); });
      moneyEls[key] = input;
      const badge = el("span", { class: "src" }, "");
      const revert = el("span", { class: "revert", hidden: "" }, "↩ revert");
      revert.addEventListener("click", () => {
        if (finalized || !(key in sqVal)) return;
        input.value = (sqVal[key] / 100).toFixed(2);
        scheduleSave(); refreshAll();
      });
      const isCashCard = key === "cash_tips_cents" && cashZeroFlagged;
      const card = el("div", { class: `scard ${isCashCard ? "warncard" : ""}` },
        el("div", { class: "top" }, el("span", { class: "lab" }, label),
          el("div", { class: "row", style: "gap:8px" }, revert, badge)),
        el("div", { class: "amt" }, el("span", { class: "cur" }, "$"), input));
      if (isCashCard) {
        card.append(el("div", { class: "warntext" }, el("span", {}, "⚠"),
          el("span", {}, "Every declared cash tip is $0 — confirm nothing was skipped at clock-out, or type the real amount.")));
      }
      card._badge = badge; card._revert = revert; card._key = key;
      p.append(card);
      (p._cards = p._cards || []).push(card);
    }
  }

  /* ===== STEP 2 — Enter ===== */
  const hourRows = {};
  {
    const p = panes[2];
    p.append(el("div", { class: "seclabel" }, "Hours & manual entries"),
             el("p", { class: "stepsub" }, "Most nights you touch nothing here."));
    p.append(el("div", { class: "seclabel" }, "FOH — tippable hours"));
    const hoursCard = el("div", { class: "card", style: "padding:4px 12px" });
    for (const e of foh) {
      const missing = missingNames.has(e.display_name) && !(e.id in inputs.foh_hours) &&
                      !(String(e.id) in inputs.foh_hours);
      const src = e.is_contractor ? (inputs.contractor_hours || {}) : inputs.foh_hours;
      const initial = src[e.id] ?? src[String(e.id)] ?? 0;
      const hidden = el("input", { type: "hidden", value: String(initial) });
      hourEls[e.id] = hidden;

      const sub = el("div", { class: "sub" }, "");
      const rowBadge = el("span", { class: "src", hidden: "" }, "override");
      const valueBtn = el("button", { class: "hbtn", type: "button",
                                      ...(finalized ? { disabled: "" } : {}) });
      const editWrap = el("div", { class: "hedit", hidden: "" });
      const editInput = el("input", { inputmode: "decimal", type: "text" });
      const doneBtn = el("button", { class: "done", type: "button" }, "Done");
      editWrap.append(el("div", { class: "field" }, editInput,
        el("span", { class: "unit" }, "h")), doneBtn);

      // Door/host shift: per-day, not a fixed role (staff work dual roles).
      // Halves this person's tip + gratuity credit for the night.
      // A Host job on the timecard says so by itself — then the rate is not a
      // decision anyone makes here and the button becomes a read-out. The
      // button remains for a shift clocked in under the wrong job.
      const pulledWeight = (inputs.foh_role_weights || {})[e.id]
                        ?? (inputs.foh_role_weights || {})[String(e.id)];
      const doorState = { checked: (inputs.door_worked || []).includes(e.id) };
      doorChecks[e.id] = doorState;
      const doorBtn = pulledWeight
        ? el("span", { class: "doorbtn auto",
            title: `Clocked in on a host/door job — ${pulledWeight} of an hour's `
                 + "tip credit per hour worked, from Square" },
            pulledWeight === "1/2" ? "Door" : `Door ${pulledWeight}`)
        : el("button", {
            class: `doorbtn ${doorState.checked ? "on" : ""}`, type: "button",
            title: "Worked the host/door station — half tip credit per hour",
            ...(finalized ? { disabled: "" } : {}),
          }, "Door");

      const row = el("div", { class: `hrow ${missing ? "warnrow" : ""}` },
        el("div", { class: "who" },
          el("div", { class: "row", style: "gap:8px" },
            el("span", { class: "nm" }, e.display_name),
            e.is_contractor
              ? el("span", { class: "rolechip contract",
                             title: "Contract labour — paid directly, hours typed here" },
                   "contract")
              : null,
            rowBadge), sub),
        el("div", { class: "row", style: "flex:none; gap:8px" },
          doorBtn, el("div", { style: "flex:none" }, valueBtn, editWrap)));

      if (!pulledWeight) doorBtn.addEventListener("click", () => {
        if (finalized) return;
        doorState.checked = !doorState.checked;
        doorBtn.classList.toggle("on", doorState.checked);
        scheduleSave(); refreshAll();
      });
      const skipBtn = missing
        ? el("button", { class: "skipbtn", type: "button" }, "Record 0h — worked but never clocked out")
        : null;

      function openEdit() {
        if (finalized) return;
        editInput.value = String(parseFloat(hidden.value) || 0);
        valueBtn.hidden = true; editWrap.hidden = false;
        editInput.focus(); editInput.select();
      }
      function commitEdit() {
        const v = parseFloat(editInput.value);
        // hours are credited in whole increments, rounded UP (owner
        // 2026-07-29) — snap here so the field shows what the server stores
        hidden.value = String(Number.isFinite(v) && v >= 0
          ? roundHoursUp(Math.min(v, 24)) : 0);
        clockResolved.add(e.id);
        editWrap.hidden = true; valueBtn.hidden = false;
        scheduleSave(); refreshAll();
      }
      valueBtn.addEventListener("click", openEdit);
      doneBtn.addEventListener("click", commitEdit);
      editInput.addEventListener("keydown", (ev) => { if (ev.key === "Enter") commitEdit(); });
      if (skipBtn) skipBtn.addEventListener("click", () => {
        hidden.value = "0";
        clockResolved.add(e.id);
        skipBtn.remove();
        scheduleSave(); refreshAll();
      });

      hourRows[e.id] = { emp: e, hidden, valueBtn, sub, rowBadge, row, missing, skipBtn,
                         doorState };
      hoursCard.append(row);
      if (skipBtn) hoursCard.append(skipBtn);
    }
    if (!foh.length) hoursCard.append(el("div", { class: "note" }, "No FOH staff yet — add them on the Staff screen."));
    p.append(hoursCard);

    // Most of the roster did not work tonight, and on one screen twenty rows
    // of 0 h sit between the manager and the Finalize button. Show who worked;
    // keep everyone else one tap away, because hours still have to be typeable
    // for someone Square missed. A row is kept visible when it has hours, is
    // awaiting a clock-out decision, or is marked as a door shift — anything
    // that still needs a human.
    const restBtn = el("button", { class: "ghost small", type: "button" });
    let showAll = false;
    hoursCard.after(restBtn);
    function applyHourFilter() {
      if (finalized) { restBtn.hidden = true; return; }
      let hidden = 0;
      for (const r of Object.values(hourRows)) {
        const keep = showAll
          || (parseFloat(r.hidden.value) || 0) > 0
          || (r.missing && !clockResolved.has(r.emp.id))
          || doorChecks[r.emp.id]?.checked
          // contract labour has no timecard, so their hours are ALWAYS 0
          // until typed — hiding them is how a night's work goes unpaid
          || r.emp.is_contractor;
        r.row.hidden = !keep;
        // the button removes itself once used, so only touch a live one
        if (r.skipBtn?.isConnected) r.skipBtn.hidden = !keep;
        if (!keep) hidden += 1;
      }
      restBtn.hidden = hidden === 0 && !showAll;
      restBtn.textContent = showAll
        ? "Hide staff with no hours"
        : `+ ${hidden} more on the roster with no hours tonight`;
    }
    restBtn.addEventListener("click", () => { showAll = !showAll; applyHourFilter(); });
    hourFilters.push(applyHourFilter);

    p.append(el("div", { class: "seclabel" }, "Kitchen — worked tonight"));
    const bohCard = el("div", { class: "card bohgrid", style: "padding:6px 8px" });
    for (const e of boh) {
      const state = { checked: inputs.boh_worked.includes(e.id) };
      bohChecks[e.id] = state;
      const box = el("span", { class: "box" }, state.checked ? "✓" : "");
      const chip = el("button", { class: `chip ${state.checked ? "on" : ""}`, type: "button",
                                  ...(finalized ? { disabled: "" } : {}) },
        box, el("span", {}, e.display_name));
      chip.addEventListener("click", () => {
        state.checked = !state.checked;
        chip.classList.toggle("on", state.checked);
        box.textContent = state.checked ? "✓" : "";
        scheduleSave(); refreshAll();
      });
      bohCard.append(chip);
      // Kitchen contract labour needs hours too, but for a different reason:
      // the kitchen share is an even split, so hours never weigh it. These
      // hours are what the venue pays them directly (hours x rate), and
      // without somewhere to type them a contractor's wages are invisible.
      if (e.is_contractor) {
        const src = inputs.contractor_hours || {};
        const hidden = el("input", { type: "hidden",
          value: String(src[e.id] ?? src[String(e.id)] ?? 0) });
        hourEls[e.id] = hidden;
        const inp = el("input", { inputmode: "decimal", type: "text",
          value: String(parseFloat(hidden.value) || 0),
          style: "width:64px;text-align:right",
          ...(finalized ? { disabled: "" } : {}) });
        inp.addEventListener("input", () => {
          hidden.value = String(Math.max(0, parseFloat(inp.value) || 0));
          scheduleSave();
        });
        inp.addEventListener("blur", () => {
          inp.value = String(parseFloat(hidden.value) || 0);
        });
        bohCard.append(el("div", { class: "bohhours" },
          el("span", { class: "rolechip contract" }, "contract"),
          inp, el("span", { class: "unit" }, "h"),
          el("span", { class: "hint" },
            e.hourly_rate_cents ? `${fmt(e.hourly_rate_cents)}/h — pay only, the kitchen share is an even split`
                                : "pay only — the kitchen share is an even split")));
      }
    }
    if (!boh.length) bohCard.append(el("div", { class: "note" }, "No BOH staff yet."));
    p.append(bohCard);

    // On one screen, a section that reads $0 on most nights is pure scroll
    // between the manager and the Finalize button. Collapse it unless this
    // night actually had event money or an unattached deposit waiting — then
    // it opens itself, because a hidden deposit is money nobody pays out.
    const evOpen = Boolean(inputs.event_food_sales_cents || inputs.event_tips_cents
                           || (sq?.event?.deposits || []).length
                           || sq?.event?.ticket_tips_cents);
    const evBody = el("div", evOpen ? {} : { hidden: "" });
    const evToggle = el("button", { class: "seclabel sectoggle", type: "button" },
      `${evOpen ? "▾" : "▸"} Event sales & tips`,
      el("span", { class: "hint" }, evOpen ? "" : " · nothing tonight"));
    evToggle.addEventListener("click", () => {
      evBody.hidden = !evBody.hidden;
      evToggle.firstChild.textContent =
        `${evBody.hidden ? "▸" : "▾"} Event sales & tips`;
    });
    p.append(evToggle, evBody);
    const evGrid = el("div", { class: "eventgrid" });
    for (const [key, label] of [["event_food_sales_cents", "Event food"],
                                ["event_tips_cents", "Event tips"]]) {
      const input = el("input", { inputmode: "decimal", type: "text",
        value: (inputs[key] / 100).toFixed(2), ...(finalized ? { disabled: "" } : {}) });
      input.addEventListener("input", scheduleSave);
      input.addEventListener("blur", () => { input.value = (centsFromInput(input) / 100).toFixed(2); });
      moneyEls[key] = input;
      evGrid.append(el("div", { class: "scard" },
        el("div", { class: "lab" }, label),
        el("div", { class: "amt" }, el("span", { class: "cur" }, "$"), input)));
    }
    evBody.append(evGrid);
    renderEventDetail(evBody);
  }

  /* Where the event money came from, and the deposit picker.
     The deposit is the party's gratuity and is rung days or weeks ahead of
     the night, so it can never turn up in this day's own pull — the manager
     attaches it here. Only some carry a note naming the date, so nothing is
     parsed: a matching note is merely floated to the top as a suggestion. */
  function renderEventDetail(p) {
    const ev = sq?.event;
    if (!ev) return;
    if (ev.ticket_tips_cents) {
      p.append(el("div", { class: "note" },
        `${fmt(ev.ticket_tips_cents)} of tips and gratuity rode on the event's `
        + "own tickets. That is ordinary tip money for the night's floor, so "
        + "it sits in Credit tips and auto-gratuity — NOT in Event tips, "
        + "which is the deposit alone."));
    }
    if (ev.other_lines?.length) {
      const list = el("div", { class: "heldout" },
        ...ev.other_lines.map((l) => el("div", { class: "hrowline" },
          el("span", {}, l.item), el("span", {}, fmt(l.gross_cents)))));
      p.append(el("div", { class: "note" },
        el("div", {}, `${fmt(ev.other_cents)} of event charges are out of every `
          + "pool and out of food sales:"), list));
    }
    const depWrap = el("div", { class: "card deplist" },
      el("div", { class: "note" }, "Looking for deposits…"));
    p.append(el("div", { class: "seclabel" }, "Event deposit · rung ahead of the night"),
             depWrap);

    api(`/api/days/${dateStr}/event-deposits`).then((res) => {
      depWrap.textContent = "";
      const attached = new Set(inputs.event_deposit_ids || []);
      const rows = res.deposits.filter(
        (d) => attached.has(d.deposit_id) || d.attached_to === null);
      /* Say what this list could not see. It is built from what the daily
         pull stored, so a deposit rung on a day nobody pulled is absent with
         nothing to show for it — and a list with rows in it reads as
         complete. This warning belongs above a full list as much as an empty
         one: Tavern Law's 10/19 deposits were missing from a list of eight. */
      const gaps = res.unpulled_dates || [];
      if (gaps.length) {
        const shown = gaps.slice(0, 8).join(", ");
        depWrap.append(el("div", { class: "flag" },
          `${gaps.length} day${gaps.length > 1 ? "s" : ""} in the last `
          + `${res.lookback_days} were never pulled from Square, so a deposit `
          + `rung on ${gaps.length > 1 ? "one of them" : "it"} cannot appear `
          + `below: ${shown}${gaps.length > 8 ? `, +${gaps.length - 8} more` : ""}. `
          + "Pull those days, then come back."));
      }
      if (!rows.length) {
        depWrap.append(el("div", { class: "note" },
          `No unattached deposit in the last ${res.lookback_days} days.`));
        return;
      }
      rows.sort((a, b) => (b.suggested - a.suggested) || b.rung_on.localeCompare(a.rung_on));
      for (const d of rows) {
        const on = attached.has(d.deposit_id);
        const box = el("span", { class: "box" }, on ? "✓" : "");
        const row = el("button", {
          class: `deprow ${on ? "on" : ""}`, type: "button",
          ...(finalized ? { disabled: "" } : {}),
        }, box,
          el("span", { class: "dep-when" }, d.rung_on),
          el("span", { class: "dep-note" },
             d.note || `${d.item}${d.receipt ? ` · #${d.receipt}` : ""}`),
          d.suggested ? el("span", { class: "sugg" }, "for this day") : el("span"),
          el("span", { class: "dep-amt" }, fmt(d.gross_cents)));
        row.addEventListener("click", async () => {
          if (finalized) return;
          const next = new Set(attached);
          next.has(d.deposit_id) ? next.delete(d.deposit_id) : next.add(d.deposit_id);
          try {
            await api(`/api/days/${dateStr}/event-deposits`,
                      { method: "PUT", body: { deposit_ids: [...next] } });
          } catch (err) { toast(err.message, true); return; }
          // route() clears the screen first; calling the renderer directly
          // appended a SECOND copy of the day below the stale one, so the
          // tick never appeared to change even though the save had worked.
          route();                      // event tips are re-derived server-side
        });
        depWrap.append(row);
      }
    }).catch((err) => {
      depWrap.textContent = "";
      depWrap.append(el("div", { class: "note" }, `Could not load deposits: ${err.message}`));
    });
  }

  /* ===== STEP 3 — Review ===== */
  {
    const p = panes[3];
    p.append(el("div", { class: "seclabel" }, "Distribution"),
             el("p", { class: "stepsub" }, "Scan for anything obviously off before you lock it."));
    p.append(el("div", { class: "flags-slot" }), el("div", { class: "pools" }),
             el("div", { class: "seclabel" }, "FOH payouts"),
             el("div", { class: "ptable foh-slot" }),
             el("div", { class: "seclabel" }, "Kitchen shares"),
             el("div", { class: "ptable boh-slot" }));
  }
  function renderReview() {
    const p = panes[3];
    const flags = p.querySelector(".flags-slot");
    flags.textContent = "";
    for (const [flag, on] of Object.entries(computed.flags)) {
      if (on) flags.append(el("div",
        { class: `flag ${flag === "negative_foh_pool" ? "bad" : ""}` }, FLAG_TEXT[flag] || flag));
    }
    const pools = p.querySelector(".pools");
    pools.textContent = "";
    const t = computed.totals;
    for (const [v, k] of [[t.foh_pool_cents, "FOH pool"], [t.boh_allocation_cents, "Kitchen share"],
                          [t.total_tips_cents, "Total tips"], [t.auto_gratuity_cents, "Auto-gratuity"]]) {
      pools.append(el("div", { class: "pool" },
        el("div", { class: "v" }, fmt(v)), el("div", { class: "k" }, k)));
    }
    const fohT = p.querySelector(".foh-slot");
    fohT.textContent = "";
    fohT.append(el("div", { class: "prow phead" },
      el("span", { class: "cname" }, "Name"), el("span", { class: "chrs" }, "Hrs"),
      el("span", { class: "ctips" }, "Tips"), el("span", { class: "cgrat" }, "Grat")));
    for (const r of computed.foh) {
      // door shifts: show credited hours, with the hours actually worked
      // alongside, so a halved payout never looks like a mistake
      const hrs = r.door
        ? el("span", { class: "chrs" },
            el("span", { class: "doormark", title: "Door shift — half credit" }, "D"),
            ` ${parseFloat(Number(r.weighted_hours).toFixed(2))}`,
            el("span", { class: "rawhrs" }, `/${parseFloat(Number(r.hours).toFixed(2))}`))
        : el("span", { class: "chrs" }, String(r.hours));
      fohT.append(el("div", { class: "prow" },
        el("span", { class: "cname" }, esc(r.name)), hrs,
        el("span", { class: "ctips" }, fmt(r.tips_cents)), el("span", { class: "cgrat" }, fmt(r.gratuity_cents))));
    }
    const bohT = p.querySelector(".boh-slot");
    bohT.textContent = "";
    for (const r of computed.boh) {
      bohT.append(el("div", { class: "prow", style: "justify-content:space-between" },
        el("span", { class: "cname", style: "flex:none" }, esc(r.name)),
        el("span", {}, fmt(r.share_cents))));
    }
    if (!computed.boh.length) bohT.append(el("div", { class: "note" }, "No kitchen staff marked tonight."));
  }

  /* ===== STEP 4 — Lock ===== */
  {
    const p = panes[4];
    if (!finalized) {
      p.append(el("div", { class: "seclabel" }, "What gets locked"),
               el("div", { class: "hero" },
                 el("div", { class: "k" }, "Payout total"),
                 el("div", { class: "v total-slot" }, ""),
                 el("div", { class: "sub head-slot" }, "")),
               el("div", { class: "seclabel" }, "Locking in"),
               el("div", { class: "locklist" }));
    }
  }
  function payoutTotal() {
    const t = computed.totals;
    return t.foh_pool_cents + t.boh_allocation_cents + t.auto_gratuity_cents;
  }
  function lockItems() {
    const items = [];
    const c = collectInputs();
    for (const [key, label] of STEPPER_MONEY) {
      if (key in sqVal && c[key] !== sqVal[key]) {
        items.push({ icon: "✎", warn: false, t: `${label} overridden`,
                     d: `Square ${fmt(sqVal[key])} → ${fmt(c[key])}` });
      }
    }
    if (sqVal.foh_hours) {
      for (const e of foh) {
        const cur = c.foh_hours[e.id] ?? 0;
        const ref = sqVal.foh_hours[String(e.id)] ?? 0;
        if (cur !== ref && !(missingNames.has(e.display_name) && clockResolved.has(e.id))) {
          items.push({ icon: "✎", warn: false, t: `${e.display_name} hours adjusted`,
                       d: `${ref}h → ${cur}h` });
        }
      }
    }
    if (sqVal.boh_worked && !deepEq(c.boh_worked.slice().sort((a, b) => a - b),
                                    sqVal.boh_worked.slice().sort((a, b) => a - b))) {
      items.push({ icon: "✎", warn: false, t: "Kitchen roster edited",
                   d: `${c.boh_worked.length} marked as worked` });
    }
    if (c.door_worked?.length) {
      const dw = computed?.door_weight_num ?? 0.5;
      const names = c.door_worked
        .map((id) => hourRows[id]?.emp.display_name).filter(Boolean).join(", ");
      items.push({ icon: "◐", warn: false,
                   t: `Door shift — ${c.door_worked.length} at half credit`,
                   d: `${names} · ${dw}× tip and gratuity credit per hour` });
    }
    if (c.event_food_sales_cents || c.event_tips_cents) {
      items.push({ icon: "＋", warn: false, t: "Event entries",
                   d: `Event food ${fmt(c.event_food_sales_cents)} · event tips ${fmt(c.event_tips_cents)}` });
    }
    if (cashZeroFlagged && cashConfirmed && c.cash_tips_cents === 0) {
      items.push({ icon: "✓", warn: false, t: "Zero cash tips confirmed",
                   d: "All declarations were $0 — acknowledged, not a skip" });
    }
    for (const e of foh) {
      if (missingNames.has(e.display_name) && clockResolved.has(e.id)) {
        const cur = c.foh_hours[e.id] ?? 0;
        items.push({ icon: "✓", warn: false, t: `${e.display_name} clock-out resolved`,
                     d: cur ? `Recorded ${cur}h manually` : "Recorded 0h — worked but never clocked out" });
      }
    }
    if (!items.length) {
      items.push({ icon: "✓", warn: false, t: "Clean day — straight from Square",
                   d: "No overrides, no adjustments, no open warnings" });
    }
    return items;
  }
  function renderLock() {
    if (finalized) return;
    const p = panes[4];
    p.querySelector(".total-slot").textContent = fmt(payoutTotal());
    const c = collectInputs();
    p.querySelector(".head-slot").textContent =
      `${Object.keys(c.foh_hours).length} FOH · ${c.boh_worked.length} kitchen`;
    const list = p.querySelector(".locklist");
    list.textContent = "";
    for (const item of lockItems()) {
      list.append(el("div", { class: "lockitem" },
        el("span", { class: `ic ${item.warn ? "warnic" : ""}` }, item.icon),
        el("div", { style: "flex:1" },
          el("div", { class: "t" }, item.t), el("div", { class: "d" }, item.d))));
    }
  }

  /* ===== finalized summary (replaces step 4 content) ===== */
  if (finalized) {
    const t = computed.totals;
    const version = day.snapshots.length ? day.snapshots[day.snapshots.length - 1].version : 1;
    panes[4].append(el("div", { style: "text-align:center;padding:26px 6px 10px" },
      el("div", { class: "donecircle" }, "✓"),
      el("h2", { class: "stephead", style: "text-align:center" }, "Day finalized"),
      el("p", { class: "stepsub", style: "text-align:center;max-width:280px;margin:0 auto 20px" },
        `Snapshot v${version} saved · ${nice} · ${fmt(t.foh_pool_cents + t.boh_allocation_cents + t.auto_gratuity_cents)} locked. Reopen requires an admin.`),
      el("div", { class: "finsummary" },
        el("div", { class: "r" }, el("span", {}, "FOH pool"), el("span", {}, fmt(t.foh_pool_cents))),
        el("div", { class: "r" }, el("span", {}, "Kitchen share"), el("span", {}, fmt(t.boh_allocation_cents))),
        el("div", { class: "r" }, el("span", {}, "Auto-gratuity"), el("span", {}, fmt(t.auto_gratuity_cents))))));
  }

  /* ---- step gating + footer ---- */
  function unresolvedClockouts() {
    return foh.filter((e) => missingNames.has(e.display_name) && !clockResolved.has(e.id));
  }
  function cashGateOpen() {
    return cashZeroFlagged && !cashConfirmed && centsFromInput(moneyEls.cash_tips_cents) === 0;
  }

  const primaryBtn = el("button", { class: "primary-grow", type: "button" }, "");
  primaryBtn.addEventListener("click", onPrimary);

  function refreshFooter() {
    if (finalized) {
      if (ME.role === "admin") {
        primaryBtn.className = "danger primary-grow";
        primaryBtn.textContent = "Reopen day";
        primaryBtn.disabled = false;
      } else {
        primaryBtn.className = "ghost primary-grow";
        primaryBtn.textContent = "View period";
        primaryBtn.disabled = false;
      }
      return;
    }
    primaryBtn.disabled = false;
    primaryBtn.className = "primary-grow";
    // The wizard used to gate each step; with one screen the same checks gate
    // the only irreversible action. None of them is dismissible by scrolling
    // past it, which is what a "next" button amounted to.
    const open = unresolvedClockouts();
    if (blockedFields.length) {
      primaryBtn.textContent = "Blocked — fix mappings in Setup";
      primaryBtn.disabled = true;
      primaryBtn.className = "ghost primary-grow";
    } else if (open.length) {
      primaryBtn.textContent = open.length === 1
        ? `Resolve ${open[0].display_name}'s clock-out to finalize`
        : `Resolve ${open.length} missing clock-outs to finalize`;
      primaryBtn.disabled = true;
      primaryBtn.className = "ghost primary-grow";
    } else if (cashGateOpen()) {
      primaryBtn.textContent = "Confirm $0 cash tips, then finalize";
      primaryBtn.className = "warnbtn primary-grow";
    } else {
      primaryBtn.textContent = `Finalize — lock ${fmt(payoutTotal())}`;
    }
  }

  async function onPrimary() {
    if (finalized) {
      if (ME.role === "admin") {
        if (!askFirst("Reopen this finalized day? A new snapshot version will be written when it is finalized again.")) return;
        await api(`/api/days/${dateStr}/reopen`, { method: "POST" });
        route();
      } else {
        location.hash = `#/period/${dateStr}`;
      }
      return;
    }
    // First press acknowledges the suspicious $0; the second finalizes. Two
    // presses, not two screens — the manager still has to say "yes, really".
    if (cashGateOpen()) {
      cashConfirmed = true;
      refreshAll();
      return;
    }
    if (!askFirst(`Finalize ${nice}? It writes an immutable snapshot of `
                  + `${fmt(payoutTotal())}.`)) return;
    clearTimeout(saveTimer);
    await saveNow();
    primaryBtn.disabled = true;
    try {
      await api(`/api/days/${dateStr}/finalize`, { method: "POST" });
      toast("Day finalized");
      route();
    } catch (e) {
      toast(e.message, true);
      primaryBtn.disabled = false;
    }
  }



  /* ---- global refresh: badges, panes, rail, footer, cash badge ---- */
  function refreshAll() {
    renderRail();
    for (const card of panes[1]._cards || []) {
      const key = card._key;
      let prov = provenance(key);
      let text = prov;
      if (key === "cash_tips_cents" && cashZeroFlagged && cashConfirmed &&
          centsFromInput(moneyEls[key]) === 0 && prov !== "override") {
        text = "confirmed $0"; prov = "square";
      }
      card._badge.className = `src ${prov}`;
      card._badge.textContent = key in sqVal || prov !== "manual" ? text : "manual";
      card._revert.hidden = prov !== "override" || finalized;
    }
    for (const { emp, hidden, valueBtn, sub, rowBadge, missing, doorState }
         of Object.values(hourRows)) {
      const cur = parseFloat(hidden.value) || 0;
      valueBtn.textContent = "";
      // 2-decimal display, trailing zeros trimmed (6.85, 5.5, 7)
      valueBtn.append(el("span", {}, String(parseFloat(cur.toFixed(2)))),
                      el("span", { class: "unit" }, "h"), el("span", { class: "pen" }, "✎"));
      const ref = sqVal.foh_hours ? (sqVal.foh_hours[String(emp.id)] ?? 0) : null;
      const overridden = ref !== null && cur !== ref;
      rowBadge.hidden = !overridden;
      if (missing && !clockResolved.has(emp.id)) {
        sub.textContent = "Missing clock-out — enter hours or record 0h";
      } else if (doorState?.checked && cur > 0) {
        // spell out the credited hours so the payout is checkable by hand
        const dw = computed?.door_weight_num ?? 0.5;
        const credited = parseFloat((cur * dw).toFixed(2));
        sub.textContent = `Door shift — ${credited}h credited of ${parseFloat(cur.toFixed(2))}h worked`;
      } else if (overridden) {
        sub.textContent = "manual override · audit-logged";
      } else if (emp.is_contractor) {
        const rate = emp.hourly_rate_cents;
        sub.textContent = rate
          ? `Contract labour · ${fmt(rate)}/h — no Square timecard, type the hours`
          : "Contract labour — no Square timecard, type the hours";
      } else {
        sub.textContent = sq ? "from Square timecards" : "manual entry";
      }
    }
    for (const f of hourFilters) f();
    renderReview();
    renderLock();
    refreshFooter();
  }

  view.append(el("div", { class: "actionbar" },
    el("div", {}, statusEl), primaryBtn));

  refreshAll();
}

/* ---------- daily review: PERCENT_TIPOUT stepper (La Fontana, M5) ----------
   Confirm tips → Staff & hours → Review pools → Lock. Same rail/footer
   pattern as the TL stepper; LF inputs shape (server tips, unattributed
   bucket, worked hours). */

const LF_STEPS = ["Confirm", "Enter", "Review", "Lock"];
const LF_ROLE_LABEL = { SERVER: "Servers", BUSSER: "Bussers", HOST: "Hosts", BOH: "Kitchen" };

async function renderDayLF(dateArg) {
  const dateStr = dateArg || ME.today;
  const [day, employees] = await Promise.all([
    api(`/api/days/${dateStr}`),
    api("/api/employees"),
  ]);
  const staff = employees.filter((e) => e.pool_role !== "EXCLUDED" && e.active);
  const contractorIds = new Set(staff.filter((e) => e.is_contractor).map((e) => e.id));
  const servers = staff.filter((e) => e.pool_role === "SERVER");
  const finalized = day.status === "finalized";
  const inputs = day.inputs;
  const sq = day.square;
  const sqVal = sq?.values || {};

  let step = finalized ? 4 : 1;
  let computed = day.computed;
  let saveTimer = null, saving = false;

  /* ---- input state (plain objects; collectInputs reads .value) ---- */
  const tipEls = {}, cashEls = {}, hourEls = {}, assignEls = {};
  const gratEl = { value: (inputs.auto_gratuity_cents / 100).toFixed(2) };
  const houseEl = { value: (inputs.unattributed_house_cents / 100).toFixed(2) };

  function collectInputs() {
    const out = {
      server_tips: { ...(inputs.server_tips || {}) },
      server_cash_tips: { ...(inputs.server_cash_tips || {}) },
      hours: { ...(inputs.hours || {}) },
      // contract labour keeps its own map: writing into `hours` would mark
      // the pulled one a manager override and freeze it against re-pulls
      contractor_hours: {},
      unattributed_assignments: { ...(inputs.unattributed_assignments || {}) },
      auto_gratuity_cents: centsFromInput(gratEl),
      unattributed_tips_cents: inputs.unattributed_tips_cents,
      unattributed_house_cents: centsFromInput(houseEl),
    };
    for (const [id, elm] of Object.entries(tipEls)) {
      const c = centsFromInput(elm);
      if (c) out.server_tips[id] = c;
      else delete out.server_tips[id];
    }
    for (const [id, elm] of Object.entries(cashEls)) {
      const c = centsFromInput(elm);
      if (c) out.server_cash_tips[id] = c;
      else delete out.server_cash_tips[id];
    }
    for (const [id, elm] of Object.entries(hourEls)) {
      const h = parseFloat(elm.value);
      const target = contractorIds.has(Number(id)) ? out.contractor_hours : out.hours;
      if (h > 0) target[id] = h;
      else delete target[id];
      if (contractorIds.has(Number(id))) delete out.hours[id];
    }
    for (const [id, elm] of Object.entries(assignEls)) {
      const c = centsFromInput(elm);
      if (c) out.unattributed_assignments[id] = c;
      else delete out.unattributed_assignments[id];
    }
    return out;
  }

  const statusEl = el("span", { class: "status" },
    finalized ? `Finalized ${day.finalized_at?.slice(0, 10) || ""}` : "");
  function scheduleSave() {
    if (finalized) return;
    statusEl.textContent = "…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 600);
  }
  async function saveNow() {
    if (finalized) return;
    if (saving) { scheduleSave(); return; }
    saving = true;
    try {
      const updated = await api(`/api/days/${dateStr}`, { method: "PUT", body: collectInputs() });
      computed = updated.computed;
      statusEl.textContent = "Saved";
      refreshAll();
    } catch (e) {
      statusEl.textContent = "";
      toast(e.message, true);
    } finally {
      saving = false;
    }
  }

  /* ---- header + rail (same pattern as the TL stepper) ---- */
  const dayDate = new Date(dateStr + "T12:00:00");
  const nice = dayDate.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const caption = el("div", { class: "hint" }, "");
  const shift = (days) => {
    location.hash = `#/day/${shiftDate(dateStr, days)}`;
  };
  const datePick = el("input", { type: "date", value: dateStr,
    style: "position:absolute;inset:0;opacity:0;width:100%;height:100%" });
  datePick.addEventListener("change", () => {
    if (datePick.value) location.hash = `#/day/${datePick.value}`;
  });
  view.append(el("div", { class: "row spread", style: "margin:6px 2px 12px" },
    el("div", { style: "position:relative" },
      el("h1", { style: "margin:0", onclick: () => {
        try { datePick.showPicker(); } catch { datePick.focus(); } } }, nice),
      caption, datePick),
    el("div", { class: "row" },
      el("button", { class: "ghost small", onclick: () => shift(-1) }, "‹"),
      datePickButton(datePick),
      el("button", { class: "ghost small", onclick: () => shift(1) }, "›"),
      el("span", { class: `badge ${day.status}` }, day.status.replace("_", " ")))));

  const rail = el("div", { class: "rail" });
  function renderRail() {
    rail.textContent = "";
    for (let i = 1; i <= 4; i++) {
      if (i > 1) rail.append(el("div", { class: `conn ${step >= i || finalized ? "done" : ""}` }));
      const state = finalized ? "done" : i < step ? "done" : i === step ? "current" : "";
      const dot = el("button", { class: `dot ${state}`, type: "button",
                                 ...(finalized ? { disabled: "" } : {}) },
        el("span", { class: "circle" }, state === "done" ? "✓" : String(i)),
        el("span", { class: "lbl" }, LF_STEPS[i - 1]));
      if (!finalized) dot.addEventListener("click", () => { step = i; refreshAll(); });
      rail.append(dot);
    }
    caption.textContent = finalized ? "Finalized" : `Step ${step} of 4 · ${LF_STEPS[step - 1]}`;
  }
  view.append(rail);

  for (const issue of (sq?.issues || []).filter((i) => i.severity === "blocking")) {
    view.append(el("div", { class: "flag bad" },
      (ISSUE_TEXT[issue.code] || (() => issue.code))(issue.detail)));
  }

  const panes = { 1: el("div"), 2: el("div"), 3: el("div"), 4: el("div") };
  view.append(panes[1], panes[2], panes[3], panes[4]);

  function moneyInput(store, key, initialCents) {
    const input = el("input", { inputmode: "decimal", type: "text",
      value: (initialCents / 100).toFixed(2), ...(finalized ? { disabled: "" } : {}) });
    input.addEventListener("input", scheduleSave);
    input.addEventListener("blur", () => { input.value = (centsFromInput(input) / 100).toFixed(2); });
    store[key] = input;
    return input;
  }

  /* ===== STEP 1 — Confirm tips ===== */
  {
    const p = panes[1];
    p.append(el("h2", { class: "stephead" }, "Confirm each server's tips"),
             el("p", { class: "stepsub" },
               "Card tips pulled per server from Square. Declared cash fills in once the declaration policy starts."));
    if (!finalized) {
      const pullBtn = el("button", { class: "ghost small" }, "⟳ Pull from Square");
      pullBtn.addEventListener("click", async () => {
        pullBtn.disabled = true;
        try {
          await api(`/api/days/${dateStr}/pull`, { method: "POST" });
          toast("Pulled from Square");
          route();
        } catch (e) { toast(e.message, true); pullBtn.disabled = false; }
      });
      p.append(el("div", { class: "pullbar" }, pullBtn,
        el("span", { class: "hint" },
          sq ? `Last pulled ${tzStamp(sq.pulled_at)} ${tzLabel()}` : "Not pulled yet")));
    }
    for (const issue of (sq?.issues || []).filter(
        (i) => i.severity === "warning" && i.code !== "unattributed_tips")) {
      p.append(el("div", { class: "flag" }, (ISSUE_TEXT[issue.code] || (() => issue.code))(issue.detail)));
    }
    const srvCard = el("div", { class: "card", style: "padding:4px 12px" });
    if (!servers.length) srvCard.append(el("div", { class: "note" }, "No servers yet — add them on the Staff screen."));
    for (const e of servers) {
      const tip = moneyInput(tipEls, e.id, Number(inputs.server_tips[e.id] ?? inputs.server_tips[String(e.id)] ?? 0));
      const cash = moneyInput(cashEls, e.id, Number(inputs.server_cash_tips[e.id] ?? inputs.server_cash_tips[String(e.id)] ?? 0));
      srvCard.append(el("div", { class: "hrow" },
        el("div", { class: "who" }, el("div", { class: "nm" }, e.display_name),
          el("div", { class: "sub" }, "card tips · declared cash")),
        el("div", { class: "row", style: "gap:6px" },
          el("div", { class: "money", style: "width:104px" }, tip),
          el("div", { class: "money", style: "width:88px" }, cash))));
    }
    p.append(el("div", { class: "seclabel" }, "Servers"), srvCard);

    /* unattributed bucket */
    const bucket = inputs.unattributed_tips_cents;
    if (bucket > 0) {
      const uCard = el("div", { class: "scard warncard" },
        el("div", { class: "top" },
          el("span", { class: "lab" }, "Unattributed tips (no server on the payment)"),
          el("span", { class: "src blocked" }, fmt(bucket))),
        el("div", { class: "warntext" }, el("span", {}, "⚠"),
          el("span", {}, "Assign to a server or mark house — finalize is blocked until every cent is resolved. Never auto-assigned.")));
      for (const e of servers) {
        const inputEl = moneyInput(assignEls, e.id,
          Number(inputs.unattributed_assignments[e.id] ?? inputs.unattributed_assignments[String(e.id)] ?? 0));
        uCard.append(el("div", { class: "hrow" },
          el("div", { class: "who" }, el("div", { class: "nm" }, `→ ${e.display_name}`)),
          el("div", { class: "money", style: "width:104px" }, inputEl)));
      }
      uCard.append(el("div", { class: "hrow" },
        el("div", { class: "who" }, el("div", { class: "nm" }, "→ House (no tip pool)"),
          el("div", { class: "sub" }, "counter sales / house accounts")),
        el("div", { class: "money", style: "width:104px" },
          (() => { const i = moneyInput({}, "x", inputs.unattributed_house_cents);
                   houseEl.value = i.value;
                   i.addEventListener("input", () => { houseEl.value = i.value; });
                   return i; })())));
      const remaining = el("div", { class: "warntext unresolved-slot" });
      uCard.append(remaining);
      p.append(el("div", { class: "seclabel" }, "Needs a decision"), uCard);
      p._unresolvedSlot = remaining;
    }

    const gratCard = el("div", { class: "scard" },
      el("div", { class: "top" }, el("span", { class: "lab" }, "Auto-gratuity (service charges)"),
        el("span", { class: "src grat-badge" }, "")),
      el("div", { class: "amt" }, el("span", { class: "cur" }, "$"),
        (() => { const i = moneyInput({}, "g", inputs.auto_gratuity_cents);
                 gratEl.value = i.value;
                 i.addEventListener("input", () => { gratEl.value = i.value; });
                 return i; })()));
    p.append(el("div", { class: "seclabel" }, "Wages line (separate from tips)"), gratCard);
    p._gratBadge = gratCard.querySelector(".grat-badge");
  }

  /* ===== STEP 2 — Who worked (owner ruling 2026-07-06: presence, not
     hours — single shift, everything splits evenly per role). Pulled Square
     hours are kept under the hood; a manual check stores a 1h marker. ===== */
  {
    const p = panes[2];
    p.append(el("h2", { class: "stephead" }, "Who worked tonight"),
             el("p", { class: "stepsub" },
               "Single shift — pools and gratuity split evenly among each role's workers. Just tap everyone who worked."));
    // Kitchen is NOT tracked daily (ruling 2026-07-06): its 5% accumulates
    // and is split on the monthly export screen.
    for (const role of ["SERVER", "BUSSER", "HOST"]) {
      const group = staff.filter((e) => e.pool_role === role);
      if (!group.length) continue;
      const card = el("div", { class: "card bohgrid", style: "padding:6px 8px" });
      for (const e of group) {
        // a contractor's hours never come from Square, and they are what the
        // venue pays them directly — so they are read from, and written back
        // to, their own map
        const src = e.is_contractor
          ? (inputs.contractor_hours || {}) : inputs.hours;
        const pulled = Number(src[e.id] ?? src[String(e.id)] ?? 0);
        const state = { checked: pulled > 0, hours: pulled > 0 ? pulled : 1 };
        // collectInputs reads .value: worked -> stored hours (pulled value
        // when Square provided one, else a 1h "worked" marker)
        hourEls[e.id] = { get value() { return state.checked ? String(state.hours) : "0"; } };
        const box = el("span", { class: "box" }, state.checked ? "✓" : "");
        const chip = el("button", { class: `chip ${state.checked ? "on" : ""}`, type: "button",
                                    ...(finalized ? { disabled: "" } : {}) },
          box, el("span", {}, e.display_name));
        chip.addEventListener("click", () => {
          state.checked = !state.checked;
          chip.classList.toggle("on", state.checked);
          box.textContent = state.checked ? "✓" : "";
          scheduleSave(); refreshAll();
        });
        card.append(chip);
        // La Fontana does not track hours (single shift, pools split evenly),
        // but contract labour is paid BY the hour, so the marker the chip
        // stores would price a whole night at one hour. Give them a real
        // field; it still does not change the size of anyone's share.
        if (e.is_contractor) {
          const inp = el("input", { inputmode: "decimal", type: "text",
            value: String(state.hours), style: "width:64px;text-align:right",
            ...(finalized ? { disabled: "" } : {}) });
          inp.addEventListener("input", () => {
            state.hours = Math.max(0, parseFloat(inp.value) || 0);
            if (state.hours > 0 && !state.checked) {
              state.checked = true;
              chip.classList.add("on");
              box.textContent = "✓";
            }
            scheduleSave();
          });
          inp.addEventListener("blur", () => { inp.value = String(state.hours); });
          card.append(el("div", { class: "bohhours" },
            el("span", { class: "rolechip contract" }, "contract"),
            inp, el("span", { class: "unit" }, "h"),
            el("span", { class: "hint" },
              e.hourly_rate_cents
                ? `${fmt(e.hourly_rate_cents)}/h — pay only, the pool splits evenly`
                : "pay only — the pool splits evenly")));
        }
      }
      p.append(el("div", { class: "seclabel" }, LF_ROLE_LABEL[role]), card);
    }
    p.append(el("div", { class: "note" },
      "Kitchen isn't tracked daily — its 5% accumulates and is split among the month's kitchen roster on the monthly payroll export."));
  }

  /* ===== STEP 3 — Review pools ===== */
  {
    const p = panes[3];
    p.append(el("h2", { class: "stephead" }, "Review the distribution"),
             el("p", { class: "stepsub" }, "Every server's tips split per policy; pools split among who worked."),
             el("div", { class: "flags-slot" }), el("div", { class: "pools" }),
             el("div", { class: "seclabel" }, "Per person"),
             el("div", { class: "ptable people-slot" }));
  }
  function renderReview() {
    const p = panes[3];
    const flags = p.querySelector(".flags-slot");
    flags.textContent = "";
    for (const [flag, on] of Object.entries(computed.flags)) {
      if (!on) continue;
      if (LF_INFO_FLAGS.has(flag)) {
        flags.append(el("div", { class: "note" }, LF_FLAG_TEXT[flag]));
        continue;
      }
      const bad = flag.startsWith("unattributed");
      flags.append(el("div", { class: `flag ${bad ? "bad" : ""}` }, LF_FLAG_TEXT[flag] || flag));
    }
    const pools = p.querySelector(".pools");
    pools.textContent = "";
    const t = computed.totals;
    for (const [v, k] of [[t.total_tips_cents, "Total tips"],
                          [t.pool_busser_cents, "Busser pool"],
                          [t.pool_host_cents, "Host pool"],
                          [t.pool_boh_cents, "Kitchen (paid monthly)"],
                          [t.auto_gratuity_cents, "Auto-gratuity"]]) {
      pools.append(el("div", { class: "pool" },
        el("div", { class: "v" }, fmt(v)), el("div", { class: "k" }, k)));
    }
    const tbl = p.querySelector(".people-slot");
    tbl.textContent = "";
    tbl.append(el("div", { class: "prow phead" },
      el("span", { class: "cname" }, "Name"), el("span", { class: "chrs" }, "Keep"),
      el("span", { class: "ctips" }, "Pool/Ret"), el("span", { class: "cgrat" }, "Total")));
    for (const r of computed.people) {
      tbl.append(el("div", { class: "prow" },
        el("span", { class: "cname" }, `${esc(r.name)} · ${r.role.toLowerCase()}`),
        el("span", { class: "chrs" }, r.keep_cents ? fmt(r.keep_cents) : "—"),
        el("span", { class: "ctips" }, fmt(r.pool_share_cents + r.returned_cents)),
        el("span", { class: "cgrat" }, fmt(r.payout_cents))));
    }
  }

  /* ===== STEP 4 — Lock ===== */
  {
    const p = panes[4];
    if (!finalized) {
      p.append(el("h2", { class: "stephead" }, "Lock this day"),
               el("p", { class: "stepsub" }, "Finalizing writes an immutable snapshot."),
               el("div", { class: "hero" },
                 el("div", { class: "k" }, "Payout total (tips + gratuity)"),
                 el("div", { class: "v total-slot" }, ""),
                 el("div", { class: "sub head-slot" }, "")),
               el("div", { class: "seclabel" }, "Locking in"),
               el("div", { class: "locklist" }));
    } else {
      const t = computed.totals;
      const version = day.snapshots.length ? day.snapshots[day.snapshots.length - 1].version : 1;
      p.append(el("div", { style: "text-align:center;padding:26px 6px 10px" },
        el("div", { class: "donecircle" }, "✓"),
        el("h2", { class: "stephead", style: "text-align:center" }, "Day finalized"),
        el("p", { class: "stepsub", style: "text-align:center;max-width:280px;margin:0 auto 20px" },
          `Snapshot v${version} saved · ${nice} · ${fmt(t.total_tips_cents + t.auto_gratuity_cents)} locked.`),
        el("div", { class: "finsummary" },
          el("div", { class: "r" }, el("span", {}, "Total tips"), el("span", {}, fmt(t.total_tips_cents))),
          el("div", { class: "r" }, el("span", {}, "Busser / Host / Kitchen pools"),
            el("span", {}, `${fmt(t.pool_busser_cents)} / ${fmt(t.pool_host_cents)} / ${fmt(t.pool_boh_cents)}`)),
          el("div", { class: "r" }, el("span", {}, "Auto-gratuity"), el("span", {}, fmt(t.auto_gratuity_cents))))));
    }
  }
  function renderLock() {
    if (finalized) return;
    const p = panes[4];
    const t = computed.totals;
    p.querySelector(".total-slot").textContent = fmt(t.total_tips_cents + t.auto_gratuity_cents);
    const c = collectInputs();
    p.querySelector(".head-slot").textContent =
      `${Object.keys(c.server_tips).length} servers with tips · ${Object.keys(c.hours).length} worked`;
    const list = p.querySelector(".locklist");
    list.textContent = "";
    const items = [];
    for (const [flag, on] of Object.entries(computed.flags)) {
      if (on && LF_FLAG_TEXT[flag] && !LF_INFO_FLAGS.has(flag)) {
        items.push({ icon: "⚑", t: LF_FLAG_TEXT[flag] });
      }
    }
    if (c.unattributed_house_cents > 0) {
      items.push({ icon: "✓", t: `${fmt(c.unattributed_house_cents)} unattributed marked house` });
    }
    const assigned = Object.values(c.unattributed_assignments).reduce((a, b) => a + b, 0);
    if (assigned > 0) items.push({ icon: "✓", t: `${fmt(assigned)} unattributed assigned to servers` });
    if (!items.length) items.push({ icon: "✓", t: "Clean day — straight from Square" });
    for (const item of items) {
      list.append(el("div", { class: "lockitem" },
        el("span", { class: "ic" }, item.icon),
        el("div", { style: "flex:1" }, el("div", { class: "t" }, item.t))));
    }
  }

  /* ---- footer ---- */
  const backBtn = el("button", { class: "ghost", type: "button" }, "Back");
  const primaryBtn = el("button", { class: "primary-grow", type: "button" }, "");
  backBtn.addEventListener("click", () => { step -= 1; refreshAll(); });
  primaryBtn.addEventListener("click", onPrimary);

  function unresolvedCents() {
    const c = collectInputs();
    const assigned = Object.values(c.unattributed_assignments).reduce((a, b) => a + b, 0);
    return c.unattributed_tips_cents - assigned - c.unattributed_house_cents;
  }
  function refreshFooter() {
    if (finalized) {
      backBtn.hidden = true;
      primaryBtn.className = ME.role === "admin" ? "danger primary-grow" : "ghost primary-grow";
      primaryBtn.textContent = ME.role === "admin" ? "Reopen day" : "View period";
      primaryBtn.disabled = false;
      return;
    }
    backBtn.hidden = step === 1;
    primaryBtn.disabled = false;
    primaryBtn.className = "primary-grow";
    const un = unresolvedCents();
    if (step === 1 && un !== 0 && inputs.unattributed_tips_cents > 0) {
      primaryBtn.textContent = un > 0
        ? `Resolve ${fmt(un)} unattributed to continue`
        : "Assignments exceed the bucket";
      primaryBtn.disabled = true;
      primaryBtn.className = "ghost primary-grow";
    } else if (step === 1) {
      primaryBtn.textContent = "Confirm & continue ›";
    } else if (step === 2) {
      primaryBtn.textContent = "Review distribution ›";
    } else if (step === 3) {
      primaryBtn.textContent = "Go to finalize ›";
    } else {
      const t = computed.totals;
      primaryBtn.textContent = `Finalize — lock ${fmt(t.total_tips_cents + t.auto_gratuity_cents)}`;
      if (un !== 0 && inputs.unattributed_tips_cents > 0) {
        primaryBtn.disabled = true;
        primaryBtn.className = "ghost primary-grow";
        primaryBtn.textContent = "Unattributed tips unresolved";
      }
    }
  }
  async function onPrimary() {
    if (finalized) {
      if (ME.role === "admin") {
        if (!askFirst("Reopen this finalized day?")) return;
        await api(`/api/days/${dateStr}/reopen`, { method: "POST" });
        route();
      } else {
        location.hash = `#/period/${dateStr}`;
      }
      return;
    }
    if (step < 4) { step += 1; refreshAll(); return; }
    clearTimeout(saveTimer);
    await saveNow();
    primaryBtn.disabled = true;
    try {
      await api(`/api/days/${dateStr}/finalize`, { method: "POST" });
      toast("Day finalized");
      route();
    } catch (e) {
      toast(e.message, true);
      primaryBtn.disabled = false;
    }
  }

  function refreshAll() {
    renderRail();
    if (panes[1]._gratBadge && sq) {
      const prov = !("auto_gratuity_cents" in sqVal) ? "manual"
        : centsFromInput(gratEl) === sqVal.auto_gratuity_cents ? "square" : "override";
      panes[1]._gratBadge.className = `src ${prov} grat-badge`;
      panes[1]._gratBadge.textContent = prov;
    }
    if (panes[1]._unresolvedSlot) {
      const un = unresolvedCents();
      panes[1]._unresolvedSlot.textContent = un > 0
        ? `⚠ ${fmt(un)} still unresolved`
        : un < 0 ? "⚠ assignments exceed the bucket" : "✓ fully resolved";
    }
    for (const f of hourFilters) f();
    renderReview();
    renderLock();
    refreshFooter();
  }

  view.append(el("div", { class: "actionbar" },
    el("div", {}, statusEl), backBtn, primaryBtn));
  refreshAll();
}

/* ---------- daily review: POINTS_HOURS (Poquitos, M6) ----------
   Role rides on each shift (the Square job chosen at clock-in), so this
   screen shows shifts rather than a per-person hours map. Points and pool
   side come from the venue's role catalogue. */

const POQ_SIDE_LABEL = { FOH: "Front of house", BOH: "Kitchen",
                         EVENT: "Event staff", EXCLUDED: "Not in the pool" };

async function renderDayPoq(dateArg) {
  const dateStr = dateArg || ME.today;
  const [day, employees, settings] = await Promise.all([
    api(`/api/days/${dateStr}`),
    api("/api/employees"),
    api("/api/settings"),
  ]);
  const roles = settings.poq_roles || {};
  const byId = Object.fromEntries(employees.map((e) => [e.id, e]));
  const finalized = day.status === "finalized";
  const inputs = day.inputs;
  const sq = day.square;
  let computed = day.computed;
  let saveTimer = null, saving = false;

  const moneyEls = {};
  let shiftRows = (inputs.shifts || []).map((s) => ({ ...s }));
  // Contract labour: no Square account, so no timecard ever arrives and the
  // role cannot be read off a clock-in. Kept in its own list so a hand-added
  // shift never marks the pulled `shifts` an override.
  let contractorRows = (inputs.contractor_shifts || []).map((s) => ({ ...s }));
  // Poquitos has no Event Bartender job, so the bartender on duty covers an
  // event on an ordinary Bartender clock-in. The pull drafts them when only
  // one bartender overlapped the event; with several the manager says which.
  const eventBartender = { id: inputs.event_bartender_employee_id ?? null,
                           hours: inputs.event_bartender_hours || 0 };

  function collectInputs() {
    return {
      credit_tips_cents: centsFromInput(moneyEls.credit_tips_cents),
      cash_tips_cents: centsFromInput(moneyEls.cash_tips_cents),
      auto_gratuity_cents: centsFromInput(moneyEls.auto_gratuity_cents),
      event_service_charge_cents: centsFromInput(moneyEls.event_service_charge_cents),
      event_tips_cents: centsFromInput(moneyEls.event_tips_cents),
      // Reporting-only figures the screen never shows still have to be sent
      // back: a save that omits one zeroes it, and once the stored value
      // differs from the pull the merge reads it as a manager override and
      // no later pull can restore it.
      net_sales_cents: inputs.net_sales_cents || 0,
      event_card_cents: inputs.event_card_cents || 0,
      event_start: inputs.event_start || null,
      event_end: inputs.event_end || null,
      event_bartender_employee_id: eventBartender.id,
      event_bartender_hours: eventBartender.hours,
      contractor_shifts: contractorRows
        .filter((s) => s.employee_id && s.role && s.hours > 0)
        .map((s) => ({ employee_id: s.employee_id, role: s.role, hours: s.hours })),
      shifts: shiftRows.filter((s) => s.hours > 0 || s.role)
        .map((s) => ({ employee_id: s.employee_id, role: s.role, hours: s.hours })),
    };
  }

  const statusEl = el("span", { class: "status" },
    finalized ? `Finalized ${day.finalized_at?.slice(0, 10) || ""}` : "");
  function scheduleSave() {
    if (finalized) return;
    statusEl.textContent = "…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 600);
  }
  async function saveNow() {
    if (finalized) return;
    if (saving) { scheduleSave(); return; }
    saving = true;
    try {
      const updated = await api(`/api/days/${dateStr}`,
        { method: "PUT", body: collectInputs() });
      computed = updated.computed;
      statusEl.textContent = "Saved";
      refreshAll();
    } catch (e) {
      statusEl.textContent = "";
      toast(e.message, true);
    } finally { saving = false; }
  }

  const nice = new Date(dateStr + "T12:00:00").toLocaleDateString(undefined,
    { weekday: "short", month: "short", day: "numeric" });
  // date navigation, same as the other day screens: step a day at a time or
  // tap the date to open a picker — no round trip via the Period screen
  const datePick = el("input", { type: "date", value: dateStr,
    style: "position:absolute;inset:0;opacity:0;width:100%;height:100%" });
  datePick.addEventListener("change", () => {
    if (datePick.value) location.hash = `#/day/${datePick.value}`;
  });
  const shift = (days) => {
    location.hash = `#/day/${shiftDate(dateStr, days)}`;
  };
  view.append(el("div", { class: "row spread", style: "margin:6px 2px 8px" },
    el("div", { style: "position:relative" },
      el("h1", { style: "margin:0", onclick: () => {
        try { datePick.showPicker(); } catch { datePick.focus(); } } }, nice),
      datePick,
      el("div", { class: "stepsub", style: "margin:0" },
        `${ME.venue.name} · 80/20 points pool`)),
    el("div", { class: "row" },
      el("button", { class: "ghost small", onclick: () => shift(-1) }, "‹"),
      datePickButton(datePick),
      el("button", { class: "ghost small", onclick: () => shift(1) }, "›"),
      el("span", { class: `badge ${day.status}` }, day.status.replace("_", " ")))));

  /* ---- pull + money ---- */
  const pullBtn = el("button", { class: "ghost small", type: "button" },
    "⟳ Pull from Square");
  const pullNote = el("span", { class: "hint" },
    sq ? `Pulled ${tzTime(sq.pulled_at)}` : "Not pulled yet");
  pullBtn.addEventListener("click", async () => {
    pullBtn.disabled = true;
    try {
      const updated = await api(`/api/days/${dateStr}/pull`, { method: "POST" });
      toast("Pulled from Square");
      location.reload();
      return updated;
    } catch (e) { toast(e.message, true); pullBtn.disabled = false; }
  });
  if (finalized) pullBtn.disabled = true;
  view.append(el("div", { class: "pullbar" }, pullBtn, pullNote));

  const issuesBox = el("div", {});
  view.append(issuesBox);

  // Who declared the cash, straight off the timecards. An EXCLUDED job
  // (Shift manager, Owner) earns nothing but still pools what it declared —
  // that is the owner's rule, and the line Square's own dashboard omits.
  function cashDeclarations() {
    const rows = (sq && sq.cash_declarations) || [];
    if (!rows.length) return el("div", {});
    const box = el("div", { class: "declarations" });
    for (const r of rows) {
      // the shift carries the policy role (SHIFT_MANAGER); whether it earns
      // is the role's side, same lookup the shifts table below uses
      const excluded = (roles[r.role] || {}).side === "EXCLUDED";
      box.append(el("div", { class: "decrow" },
        el("span", { class: "who" }, esc(r.name),
          r.job_title ? el("span", { class: "job" }, esc(r.job_title)) : null,
          excluded ? el("span", { class: "src blocked" }, "pooled, earns nothing") : null),
        el("span", { class: "num" }, fmt(r.cents))));
    }
    const sum = rows.reduce((a, r) => a + r.cents, 0);
    box.append(el("div", { class: "decrow dectotal" },
      el("span", { class: "who" }, `Declared on ${rows.length} timecard${rows.length === 1 ? "" : "s"}`),
      el("span", { class: "num" }, fmt(sum))));
    return box;
  }

  const moneyCard = el("div", { class: "card" });
  for (const [key, label] of [["credit_tips_cents", "Credit card tips"],
                              ["cash_tips_cents", "Cash tips (declared)"],
                              ["auto_gratuity_cents", "Auto-gratuity (separate line)"]]) {
    const inp = el("input", { inputmode: "decimal", type: "text",
      value: ((inputs[key] || 0) / 100).toFixed(2),
      ...(finalized ? { disabled: "" } : {}) });
    moneyEls[key] = inp;
    inp.addEventListener("input", scheduleSave);
    moneyCard.append(el("label", {}, label),
      el("div", { class: "money" }, inp));
    if (key === "cash_tips_cents") moneyCard.append(cashDeclarations());
  }
  view.append(el("div", { class: "seclabel" }, "Tips pooled today"), moneyCard);

  /* ---- shifts ---- */
  const shiftCard = el("div", { class: "card", style: "padding:4px 12px" });
  function drawShifts() {
    shiftCard.textContent = "";
    if (!shiftRows.length) {
      shiftCard.append(el("div", { class: "note" },
        "No shifts yet — pull from Square to load the day's timecards."));
      return;
    }
    for (const s of shiftRows) {
      const emp = byId[s.employee_id];
      const meta = roles[s.role] || {};
      const pts = parseFloat(meta.points ?? 0);
      const side = meta.side || "?";
      // hours drafted onto the event leave the daily pool, so say so here —
      // otherwise this row's points disagree with the distribution table
      const onEvent = (String(eventBartender.id) === String(s.employee_id)
                       && s.role === "BARTENDER") ? (eventBartender.hours || 0) : 0;
      const dailyHours = Math.max(0, +((s.hours || 0) - onEvent).toFixed(2));
      const credited = +(pts * dailyHours).toFixed(4);
      const hoursInp = el("input", { inputmode: "decimal", type: "text",
        value: String(s.hours ?? 0), style: "width:70px;text-align:right",
        ...(finalized ? { disabled: "" } : {}) });
      hoursInp.addEventListener("change", () => {
        const v = parseFloat(hoursInp.value);
        s.hours = Number.isFinite(v) && v >= 0 ? Math.min(v, 24) : 0;
        scheduleSave(); refreshAll();
      });
      shiftCard.append(el("div", { class: "hrow" },
        el("div", { class: "who" },
          el("div", { class: "row", style: "gap:8px" },
            el("span", { class: "nm" }, emp ? emp.display_name : `#${s.employee_id}`),
            el("span", { class: `rolechip ${side.toLowerCase()}` }, s.role.replace(/_/g, " "))),
          el("div", { class: "sub" },
            side === "EXCLUDED" ? "Not in the pool"
              : `${pts} pt/h · ${credited} points`
                + (onEvent ? ` · ${onEvent.toFixed(2)} h on the event` : ""))),
        el("div", { class: "row", style: "flex:none;gap:6px" },
          hoursInp, el("span", { class: "unit" }, "h"))));
    }
  }
  view.append(el("div", { class: "seclabel" }, "Shifts — role from the Square clock-in"),
              shiftCard);

  /* ---- contract labour ---- */
  const contractors = employees.filter((e) => e.is_contractor && e.active);
  if (contractors.length) {
    const cCard = el("div", { class: "card" });
    const cList = el("div", {});
    const earningRoles = Object.entries(roles)
      .filter(([, v]) => v.side !== "EXCLUDED")
      .map(([r]) => r).sort();
    function drawContractors() {
      cList.textContent = "";
      for (const [i, row] of contractorRows.entries()) {
        const emp = byId[row.employee_id];
        const roleSel = el("select", finalized ? { disabled: "" } : {},
          ...earningRoles.map((r) => el("option",
            { value: r, ...(row.role === r ? { selected: "" } : {}) },
            r.replace(/_/g, " "))));
        roleSel.addEventListener("change", () => {
          row.role = roleSel.value; scheduleSave(); refreshAll();
        });
        const hrs = el("input", { inputmode: "decimal", type: "text",
          value: String(row.hours ?? 0), style: "width:70px;text-align:right",
          ...(finalized ? { disabled: "" } : {}) });
        hrs.addEventListener("input", () => {
          row.hours = Math.max(0, parseFloat(hrs.value) || 0); scheduleSave();
        });
        const del = el("button", { class: "ghost small", type: "button",
                                   ...(finalized ? { disabled: "" } : {}) }, "✕");
        del.addEventListener("click", () => {
          contractorRows.splice(i, 1); drawContractors(); scheduleSave(); refreshAll();
        });
        const pts = parseFloat((roles[row.role] || {}).points ?? 0);
        cList.append(el("div", { class: "hrow" },
          el("div", { class: "who" },
            el("div", { class: "row", style: "gap:8px" },
              el("span", { class: "nm" }, emp ? emp.display_name : `#${row.employee_id}`),
              el("span", { class: "rolechip contract" }, "contract")),
            el("div", { class: "sub" },
              `${pts} pt/h${emp?.hourly_rate_cents ? ` · paid ${fmt(emp.hourly_rate_cents)}/h directly` : ""}`)),
          el("div", { class: "row", style: "flex:none;gap:6px" },
            roleSel, hrs, el("span", { class: "unit" }, "h"), del)));
      }
      if (!contractorRows.length) {
        cList.append(el("div", { class: "note" },
          "Nobody on contract worked tonight."));
      }
    }
    const addSel = el("select", finalized ? { disabled: "" } : {},
      el("option", { value: "" }, "+ add a contract shift"),
      ...contractors.map((e) => el("option", { value: String(e.id) }, e.display_name)));
    addSel.addEventListener("change", () => {
      if (!addSel.value) return;
      contractorRows.push({ employee_id: Number(addSel.value),
                            role: earningRoles[0], hours: 0 });
      addSel.value = "";
      drawContractors(); refreshAll();
    });
    drawContractors();
    cCard.append(cList, el("div", { style: "margin-top:8px" }, addSel),
      el("div", { class: "hint", style: "margin-top:6px" },
        "No Square account, so no timecard — pick the role they worked and "
        + "type the hours. They earn points exactly like a clocked-in shift; "
        + "their hourly pay is on the Export screen."));
    view.append(el("div", { class: "seclabel" }, "Contract labour"), cCard);
  }

  /* ---- event ---- */
  const eventCard = el("div", { class: "card" });
  for (const [key, label] of [["event_service_charge_cents", "Event service charge (20%)"],
                              ["event_tips_cents", "Event tips"]]) {
    const inp = el("input", { inputmode: "decimal", type: "text",
      value: ((inputs[key] || 0) / 100).toFixed(2),
      ...(finalized ? { disabled: "" } : {}) });
    moneyEls[key] = inp;
    inp.addEventListener("input", scheduleSave);
    eventCard.append(el("label", {}, label), el("div", { class: "money" }, inp));
  }
  const barBox = el("div", {});
  eventCard.append(barBox);
  eventCard.append(el("div", { class: "hint", style: "margin-top:8px" },
    "Leave at 0 unless a private event ran. Event staff are whoever clocked in "
    + "under an event job; support roles are tipped out 3% each from the FOH portion."));
  view.append(el("div", { class: "seclabel" }, "Private event (optional)"), eventCard);

  const hhmm = tzTime;   // venue clock, never the device's

  /* Flags are prompts, not errors: the day screen names each one and offers
     to mark them reviewed, which clears the ⚠ on the period screen. Marking
     records the flag NAMES, so a new flag appearing later re-raises the mark. */
  let ackedFlags = day.acked_flags || [];
  function drawFlags() {
    flagBox.textContent = "";
    const on = Object.entries(computed?.flags || {})
      .filter(([, v]) => v).map(([k]) => k).sort();
    if (!on.length) return;
    const unreviewed = on.filter((f) => !ackedFlags.includes(f));
    for (const f of on) {
      let text = POQ_FLAG_TEXT[f] || f;
      if (f === "event_staff_without_event_money") {
        const who = (computed.event_staff_unpaid || []).join(", ");
        text = `${who} clocked in on an event job, but no event money is `
          + "entered. They are out of the daily pool, so they would be paid "
          + "nothing — enter the event's service charge and tips, or fix the "
          + "clock-in.";
      }
      flagBox.append(el("div", { class: "flag" },
        el("span", {}, ackedFlags.includes(f) ? "✓ " : "⚠ "), el("span", {}, text)));
    }
    const btn = el("button", { class: "small ghost", type: "button" },
      unreviewed.length ? "Mark reviewed — clear the ⚠" : "Reviewed · undo");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const updated = await api(`/api/days/${dateStr}/ack-flags`,
          { method: "POST", body: { flags: unreviewed.length ? on : [] } });
        ackedFlags = updated.acked_flags || [];
        toast(unreviewed.length ? "Marked reviewed" : "Review cleared");
        drawFlags();
      } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
    });
    flagBox.append(el("div", { style: "margin:6px 0 4px" }, btn));
  }

  function drawEventBartender() {
    barBox.textContent = "";
    if (!inputs.event_start) return;
    barBox.append(el("div", { class: "hint", style: "margin-bottom:6px" },
      `Event ran ${hhmm(inputs.event_start)}–${hhmm(inputs.event_end)}, `
      + "read off the event ticket (opened → paid)."));
    // candidates = anyone who clocked in as a bartender today; the event hours
    // move to the event pool and the rest of the shift stays daily, so the
    // bartender earns from both (owner 2026-08-28)
    // Someone clocked in under the Event Bartender job (2026-12-15) already
    // covers the event bar at bartender points: say who, and ask nothing.
    const eventBar = [...new Set(shiftRows.filter((r) => r.role === "EVENT_BARTENDER")
      .map((r) => r.employee_id))];
    if (eventBar.length && eventBartender.id == null) {
      const nm = eventBar.map((id) => (byId[id] || {}).display_name || `#${id}`);
      barBox.append(el("div", { class: "hint" },
        `${nm.join(", ")} clocked in as Event Bartender and covers the event bar. `
        + "No daily bartender's hours move to the event."));
      return;
    }
    // one entry per person: a split shift is still one bartender
    const seen = new Set();
    const bartenders = shiftRows.filter((r) => r.role === "BARTENDER"
      && !seen.has(r.employee_id) && seen.add(r.employee_id));
    if (!bartenders.length) return;
    const sel = el("select", finalized ? { disabled: "" } : {});
    sel.append(el("option", { value: "" }, "— nobody —"));
    for (const b of bartenders) {
      const nm = (byId[b.employee_id] || {}).display_name || `#${b.employee_id}`;
      sel.append(el("option", {
        value: String(b.employee_id),
        ...(String(eventBartender.id) === String(b.employee_id) ? { selected: "" } : {}),
      }, nm));
    }
    const hrs = el("input", { inputmode: "decimal", type: "text",
      value: (eventBartender.hours || 0).toFixed(2),
      style: "width:70px;text-align:right",
      ...(finalized ? { disabled: "" } : {}) });
    sel.addEventListener("change", () => {
      eventBartender.id = sel.value ? Number(sel.value) : null;
      if (!sel.value) { eventBartender.hours = 0; hrs.value = "0.00"; }
      scheduleSave();
    });
    hrs.addEventListener("input", () => {
      eventBartender.hours = Math.max(0, Number(hrs.value) || 0);
      scheduleSave();
    });
    hrs.addEventListener("blur", () => { hrs.value = (eventBartender.hours || 0).toFixed(2); });
    barBox.append(el("label", {}, "Bartender who worked the event"),
      el("div", { class: "row", style: "gap:8px;align-items:center" },
        sel, hrs, el("span", { class: "unit" }, "h")));
    if (bartenders.length > 1 && eventBartender.id == null) {
      barBox.append(el("div", { class: "flag" },
        `${bartenders.length} bartenders were on tonight — say which one worked `
        + "the event. Their event hours come out of the daily pool and go to "
        + "the event's; the rest of the shift stays daily."));
    }
  }

  /* ---- computed ---- */
  const feeBox = el("div", {});
  const poolsBox = el("div", { class: "pools" });
  const tableBox = el("div", { class: "ptable" });
  const eventBox = el("div", {});
  const eventTableBox = el("div", {});
  const flagBox = el("div", {});
  view.append(el("div", { class: "seclabel" }, "Distribution"), feeBox, poolsBox,
              eventBox, flagBox, tableBox, eventTableBox);

  function refreshAll() {
    issuesBox.textContent = "";
    for (const issue of (sq?.issues || [])) {
      const info = INFO_ISSUES.has(issue.code) && issue.severity !== "blocking";
      issuesBox.append(el("div",
        info ? { class: "hint", style: "margin:2px 2px 6px" }
             : { class: `flag ${issue.severity === "blocking" ? "bad" : ""}` },
        (ISSUE_TEXT[issue.code] || (() => issue.code))(issue.detail)));
    }
    const t = computed?.totals || {};
    feeBox.textContent = "";
    if (t.processing_fee_total_cents) {
      const pct = computed.card_fee_pct;
      feeBox.append(el("div", { class: "hint", style: "margin:2px 2px 8px" },
        `Processing fee ${pct}% on everything the card handled: `
        + `card tips ${fmt(t.credit_tips_gross_cents)} − ${fmt(t.card_fee_cents)}, `
        + `gratuity ${fmt(t.auto_gratuity_gross_cents)} − ${fmt(t.gratuity_fee_cents)} `
        + `(${fmt(t.processing_fee_total_cents)} total). Cash tips are exempt.`));
    }
    poolsBox.textContent = "";
    for (const [v, k] of [[t.total_tips_cents, "Pooled tips"],
                          [t.foh_pool_cents, `FOH 80% · ${t.foh_points_total ?? 0} pts`],
                          [t.boh_pool_cents, `Kitchen 20% · ${t.boh_points_total ?? 0} pts`],
                          [t.auto_gratuity_cents, "Auto-gratuity"]]) {
      poolsBox.append(el("div", { class: "pool" },
        el("div", { class: "v" }, fmt(v || 0)), el("div", { class: "k" }, k)));
    }

    eventBox.textContent = "";
    if (computed?.event) {
      const e = computed.event;
      const support = Object.values(e.support_group_cents || {})
        .reduce((a, c) => a + c, 0);
      const covered = Object.keys(e.support_covered_by || {})
        .map((g) => g.toLowerCase());
      const feeNote = e.card_fee_cents ? ` after ${fmt(e.card_fee_cents)} card fee` : "";
      // A plain breakdown, not a warning: it explains the event table below.
      eventBox.append(el("div", { class: "hint", style: "margin:2px 2px 8px" },
        `Event pool ${fmt(e.pool_cents)}${feeNote}: event staff ${fmt(e.service_pool_cents)} · `
        + `support ${fmt(support)}`
        + (covered.length ? ` (bussers covered ${covered.join(" and ")})` : "")
        + ` · kitchen ${fmt(e.boh_portion_cents)}.`));
    }

    tableBox.textContent = "";
    const people = computed?.people || [];
    const take = (p) => p.tips_cents + p.gratuity_cents + (p.event_cents || 0);
    // The daily pool and the event pool are separate distributions with
    // different members, so they get separate tables: an event server has no
    // daily points and would otherwise sit in the daily table as a row of
    // zeroes. People who worked both appear in both, and the take-home list
    // below adds them up — that last figure is what gets handed out.
    const daily = people.filter((p) => p.points || p.hours
                                       || p.tips_cents || p.gratuity_cents);
    const eventPeople = people.filter((p) => p.event_cents);

    tableBox.append(el("div", { class: "prow phead" },
      el("span", { class: "cname" }, "Name"), el("span", { class: "chrs" }, "Pts"),
      el("span", { class: "ctips" }, "Tips"), el("span", { class: "cgrat" }, "Grat"),
      el("span", { class: "ctake" }, "Total")));
    for (const p of daily) {
      tableBox.append(el("div", { class: "prow" },
        el("span", { class: "cname" }, esc(p.name)),
        el("span", { class: "chrs" }, String(p.points ?? 0)),
        el("span", { class: "ctips" }, fmt(p.tips_cents)),
        el("span", { class: "cgrat" }, p.gratuity_cents ? fmt(p.gratuity_cents) : "—"),
        el("span", { class: "ctake" },
          fmt(p.tips_cents + p.gratuity_cents))));
    }
    if (daily.length) {
      const sum = (f) => daily.reduce((a, p) => a + f(p), 0);
      tableBox.append(el("div", { class: "prow ptotal" },
        el("span", { class: "cname" }, "Total"),
        el("span", { class: "chrs" }, ""),
        el("span", { class: "ctips" }, fmt(sum((p) => p.tips_cents))),
        el("span", { class: "cgrat" }, fmt(sum((p) => p.gratuity_cents))),
        el("span", { class: "ctake" },
          fmt(sum((p) => p.tips_cents + p.gratuity_cents)))));
    } else {
      tableBox.append(el("div", { class: "note" }, "Nothing to distribute yet."));
    }

    eventTableBox.textContent = "";
    if (eventPeople.length) {
      eventTableBox.append(el("div", { class: "seclabel" }, "Event pool"));
      const box = el("div", { class: "ptable" });
      box.append(el("div", { class: "prow phead" },
        el("span", { class: "cname" }, "Name"),
        el("span", { class: "chrs" }, "Event h"),
        el("span", { class: "ctake" }, "Event")));
      for (const p of eventPeople) {
        box.append(el("div", { class: "prow" },
          el("span", { class: "cname" }, esc(p.name)),
          el("span", { class: "chrs" },
            p.event_hours ? p.event_hours.toFixed(2) : "—"),
          el("span", { class: "ctake" }, fmt(p.event_cents))));
      }
      box.append(el("div", { class: "prow ptotal" },
        el("span", { class: "cname" }, "Total"),
        el("span", { class: "chrs" }, ""),
        el("span", { class: "ctake" },
          fmt(eventPeople.reduce((a, p) => a + p.event_cents, 0)))));
      eventTableBox.append(box);

      // one number per person, the figure that goes on the pay envelope
      eventTableBox.append(el("div", { class: "seclabel" }, "Take home tonight"));
      const th = el("div", { class: "ptable" });
      for (const p of people) {
        th.append(el("div", { class: "prow" },
          el("span", { class: "cname" }, esc(p.name)),
          el("span", { class: "ctake" }, fmt(take(p)))));
      }
      th.append(el("div", { class: "prow ptotal" },
        el("span", { class: "cname" }, "Total"),
        el("span", { class: "ctake" },
          fmt(people.reduce((a, p) => a + take(p), 0)))));
      eventTableBox.append(th);
    }

    drawShifts();
    drawEventBartender();
    drawFlags();
  }

  /* ---- finalize / reopen ---- */
  const blocking = (sq?.issues || []).some((i) => i.severity === "blocking");
  const finBtn = el("button", { class: "primary-grow", type: "button" });
  if (finalized) {
    // Same rule as the other venues: an admin can reopen a locked day (a new
    // snapshot version is written on re-finalize); a manager cannot.
    const version = day.snapshots?.length
      ? day.snapshots[day.snapshots.length - 1].version : 1;
    view.append(el("div", { class: "note" },
      `Locked — snapshot v${version}. Reopening keeps the old version and `
      + "writes a new one when you finalize again."));
    if (ME.role === "admin") {
      finBtn.className = "danger primary-grow";
      finBtn.textContent = "Reopen day";
    } else {
      finBtn.className = "ghost primary-grow";
      finBtn.textContent = "View period";
    }
  } else {
    finBtn.textContent = blocking
      ? "Blocked — fix mappings in Setup" : "Finalize — lock this day";
    if (blocking) finBtn.className = "ghost primary-grow";
    finBtn.disabled = blocking;
  }
  finBtn.addEventListener("click", async () => {
    if (finalized) {
      if (ME.role !== "admin") { location.hash = `#/period/${dateStr}`; return; }
      if (!askFirst("Reopen this finalized day? A new snapshot version will be "
                    + "written when it is finalized again.")) return;
      try {
        await api(`/api/days/${dateStr}/reopen`, { method: "POST" });
        toast("Day reopened");
        location.reload();
      } catch (e) { toast(e.message, true); }
      return;
    }
    if (!askFirst("Finalize this day? It writes an immutable snapshot.")) return;
    try {
      await api(`/api/days/${dateStr}/finalize`, { method: "POST" });
      toast("Day finalized");
      location.reload();
    } catch (e) { toast(e.message, true); }
  });
  // One click for the reopen -> pull -> finalize cycle, which is what you do
  // after an engine change lands. It reports what moved: re-pulling a locked
  // day CAN shift a payout (a timecard edited in Square since), and the manual
  // path never showed you that.
  const refreshBtn = el("button", { class: "ghost", type: "button" },
    "⟳ Re-pull & re-finalize");
  refreshBtn.addEventListener("click", async () => {
    if (!askFirst("Re-pull this finalized day from Square and finalize it "
                  + "again? Payouts can move if a timecard changed since.")) return;
    refreshBtn.disabled = true;
    refreshBtn.textContent = "Re-pulling…";
    try {
      const out = await api(`/api/days/${dateStr}/refresh`, { method: "POST" });
      const moved = out.refresh?.moved || [];
      if (!moved.length) {
        toast("Re-pulled — nothing moved");
      } else {
        toast(`Re-pulled — ${moved.length} payout${moved.length > 1 ? "s" : ""} moved`);
      }
      sessionStorage.setItem("lastRefresh", JSON.stringify(out.refresh || {}));
      location.reload();
    } catch (e) {
      toast(e.message, true);
      refreshBtn.disabled = false;
      refreshBtn.textContent = "⟳ Re-pull & re-finalize";
    }
  });

  const bar = el("div", { class: "actionbar" }, el("div", {}, statusEl));
  if (finalized && ME.role === "admin") bar.append(refreshBtn);
  bar.append(finBtn);
  view.append(bar);

  // what the last re-pull changed, shown once after the reload
  const last = sessionStorage.getItem("lastRefresh");
  if (last) {
    sessionStorage.removeItem("lastRefresh");
    const info = JSON.parse(last);
    if ((info.moved || []).length) {
      view.append(el("div", { class: "flag" },
        "Re-pull moved: " + info.moved.map((m) =>
          `${m.name} ${fmt(m.before_cents)} → ${fmt(m.after_cents)}`).join(" · ")));
    }
  }

  refreshAll();
}

/* ---------- period dashboard ---------- */


/** What one person takes home across all three pools. Payroll still needs
 *  tips and gratuity on separate lines (tips vs wages), but the total is what
 *  the person is actually owed, so it belongs on every report. */
// hours, always 2dp — Square reports them the same way, so the two can be
// compared without mental arithmetic
function hrs(h) {
  return (h || 0).toFixed(2);
}

function takeHome(s) {
  return (s.tips_cents || 0) + (s.gratuity_cents || 0) + (s.event_cents || 0);
}

/** Discretionary tips (card + cash, before the processor's fee) as a share of
 *  net sales. Gratuity is excluded by default: it is contractual, not a
 *  reflection of service, so including it would blunt the signal. */
function tipRate(t, { withGratuity = false, missingDays = [] } = {}) {
  const sales = t.net_sales_cents || 0;
  // A period missing any day's sales has too small a denominator, which
  // overstates the rate — refuse rather than publish a wrong trend point.
  if (!sales || (missingDays && missingDays.length)) return null;
  const tips = (t.credit_tips_gross_cents || 0) + (t.cash_tips_cents || 0)
    + (withGratuity ? (t.auto_gratuity_gross_cents || 0) : 0);
  return (tips / sales) * 100;
}
function pct(v) { return v === null ? "—" : `${v.toFixed(2)}%`; }

function poolTiles(t, model, missingDays = []) {
  // Each tip model names its pools differently — POINTS_HOURS has no
  // boh_allocation_cents (its kitchen slice is boh_pool_cents), so it needs
  // its own row rather than falling through to the hourly-pool labels.
  const spec = model === "PERCENT_TIPOUT"
    ? [[t.total_tips_cents, "Total tips"], [t.pool_busser_cents, "Busser pool"],
       [t.pool_host_cents, "Host pool"], [t.pool_boh_cents, "Kitchen (monthly)"],
       [t.auto_gratuity_cents, "Auto-gratuity"]]
    : model === "POINTS_HOURS"
    ? [[t.credit_tips_gross_cents, "Card tips (gross)"],
       [t.cash_tips_cents, "Cash tips"],
       [t.processing_fee_total_cents, "Processing fee"],
       [t.total_tips_cents, "Pooled tips"], [t.foh_pool_cents, "FOH 80%"],
       [t.boh_pool_cents, "Kitchen 20%"], [t.auto_gratuity_cents, "Auto-gratuity"],
       // the event pool is a fourth money line, separate from tips and
       // gratuity; $0.00 simply means no private event ran this period
       [t.event_pool_cents, "Event tips"],
       [null, "Avg tip rate", pct(tipRate(t, { missingDays })),
        missingDays.length
          ? `needs re-pull: ${missingDays.join(", ")}`
          : `on ${fmt(t.net_sales_cents || 0)} net sales`],
       // two different hour counts, and they are meant to differ: paid hours
       // are the point-of-sale's (every timecard, split at midnight), while
       // credited hours are what the pool actually divided by
       [null, "Paid hours",
        (t.hours_unknown_dates || []).length ? "—" : hrs(t.paid_hours),
        (t.hours_unknown_dates || []).length
          ? `needs re-pull: ${t.hours_unknown_dates.join(", ")}`
          : `${hrs(t.regular_hours)} regular · ${hrs(t.overtime_hours)} overtime`],
       [null, "Tip-credited hours", hrs(t.credited_hours),
        t.excluded_hours
          ? `${hrs(t.excluded_hours)} more on non-earning jobs`
          : "every hour earned a share"]]
    : [[t.total_tips_cents, "Total tips"], [t.boh_allocation_cents, "Kitchen share"],
       [t.foh_pool_cents, "FOH pool"], [t.auto_gratuity_cents, "Auto-gratuity"]];
  // Paid hours come off the timecards, not the tip policy, so every venue
  // gets the tile — but only once the clock times are actually stored.
  if (model !== "POINTS_HOURS" && t.paid_hours !== undefined) {
    spec.push([null, "Paid hours",
      (t.hours_unknown_dates || []).length ? "—" : hrs(t.paid_hours),
      (t.hours_unknown_dates || []).length
        ? `needs re-pull: ${t.hours_unknown_dates.join(", ")}`
        : `${hrs(t.regular_hours)} regular · ${hrs(t.overtime_hours)} overtime`]);
  }
  return el("div", { class: "pools" },
    ...spec.map(([v, k, shown, sub]) => el("div", { class: "pool" },
      el("div", { class: "v" }, shown !== undefined ? shown : fmt(v || 0)),
      el("div", { class: "k" }, k),
      ...(sub ? [el("div", { class: "k2" }, sub)] : []))));
}


const SCHEME_LABEL = {
  weekly: "Weekly · Fri–Thu (tip payout)",
  monthly: "Monthly (payroll)",
  semimonthly: "Semi-monthly",
};

function currentScheme(schemes) {
  const saved = sessionStorage.getItem("reportScheme:" + sessionStorage.getItem("venueId"));
  return schemes.includes(saved) ? saved : schemes[0];
}

function schemeToggle(p, rerender) {
  if ((p.schemes || []).length < 2) return null;
  return el("div", { class: "row", style: "margin:6px 0 10px;gap:8px" },
    ...p.schemes.map((s) => {
      const b = el("button", { class: `small ${s === p.scheme ? "" : "ghost"}`, type: "button" },
        SCHEME_LABEL[s] || s);
      b.addEventListener("click", () => {
        sessionStorage.setItem("reportScheme:" + sessionStorage.getItem("venueId"), s);
        rerender();
      });
      return b;
    }));
}

async function renderPeriod(anchorArg) {
  const anchor = anchorArg || ME.today;
  const saved = sessionStorage.getItem("reportScheme:" + sessionStorage.getItem("venueId"));
  const p = await api(`/api/periods/${anchor}${saved ? `?scheme=${saved}` : ""}`);
  sessionStorage.setItem("reportScheme:" + sessionStorage.getItem("venueId"), p.scheme);
  view.append(
    el("div", { class: "row spread" },
      el("button", { class: "ghost small", onclick: () => { location.hash = `#/period/${p.prev_anchor}`; } }, "‹"),
      el("h1", {}, `${p.start} → ${p.end}`),
      el("button", { class: "ghost small", onclick: () => { location.hash = `#/period/${p.next_anchor}`; } }, "›")),
  );

  const toggle = schemeToggle(p, () => route());
  if (toggle) view.append(toggle);
  view.append(poolTiles(p.totals, p.model, p.days_missing_sales || []));

  // Re-pull the whole period: the same action as the day screen's, run across
  // every finalized day, for when an engine change lands. Admin only, and it
  // reports what moved — a bulk re-pull that silently shifted a locked payout
  // would be the worst tool in the app.
  // count what will ACTUALLY run: a finalized day entered by hand has no
  // Square pull to refresh from and is skipped, so counting it here would
  // promise more than the button delivers
  const finalizedCount = p.days.filter(
    (d) => d.status === "finalized" && d.pulled).length;
  if (ME.role === "admin" && finalizedCount) {
    const bulkBtn = el("button", { class: "ghost small", type: "button" },
      `⟳ Re-pull ${finalizedCount} finalized day${finalizedCount > 1 ? "s" : ""}`);
    const bulkOut = el("div", {});
    bulkBtn.addEventListener("click", async () => {
      if (!askFirst(`Re-pull and re-finalize ${finalizedCount} day(s) from `
                    + "Square? Payouts can move if timecards changed since.")) return;
      bulkBtn.disabled = true;
      bulkBtn.textContent = "Re-pulling…";
      bulkOut.textContent = "";
      try {
        const r = await api(`/api/periods/${anchor}/refresh`
                            + `${p.scheme ? `?scheme=${p.scheme}` : ""}`,
                            { method: "POST" });
        const lines = [`${r.refreshed} day(s) re-pulled and locked again`];
        if (r.skipped) lines.push(`${r.skipped} skipped (not finalized or never pulled)`);
        bulkOut.append(el("div", { class: "note" }, lines.join(" · ")));
        // the three outcomes worth reading in full
        for (const d of r.moved_days) {
          bulkOut.append(el("div", { class: "flag" },
            `${d.date} — payouts moved: ` + d.moved.map((m) =>
              `${m.name} ${fmt(m.before_cents)} → ${fmt(m.after_cents)}`).join(" · ")));
        }
        for (const d of r.left_open) {
          bulkOut.append(el("div", { class: "flag bad" },
            `${d.date} — re-pulled but LEFT OPEN: ${d.error}`));
        }
        for (const d of r.failed) {
          bulkOut.append(el("div", { class: "flag bad" },
            `${d.date} — pull failed, day untouched and still finalized: ${d.error}`));
        }
        if (!r.moved_days.length && !r.left_open.length && !r.failed.length) {
          bulkOut.append(el("div", { class: "note" }, "Nothing moved."));
        }
        toast(`Re-pulled ${r.refreshed} day(s)`);
      } catch (e) {
        toast(e.message, true);
      } finally {
        bulkBtn.disabled = false;
        bulkBtn.textContent =
          `⟳ Re-pull ${finalizedCount} finalized day${finalizedCount > 1 ? "s" : ""}`;
      }
    });
    view.append(el("div", { class: "row", style: "margin:4px 2px 8px" }, bulkBtn),
                bulkOut);
  }

  const daysCard = el("div", { class: "card" }, el("h2", {}, "Days"));
  for (const d of p.days) {
    daysCard.append(el("a", { class: "daychip", href: `#/day/${d.date}` },
      el("span", {},
        el("span", { class: "d" }, d.date.slice(5)),
        (d.flags_on || []).length ? el("span", { class: "warnmark", title: d.flags_on.join(", ") }, "⚠") : null),
      el("span", { class: "row" },
        d.total_tips_cents !== undefined ? el("span", { class: "amt" }, fmt(d.total_tips_cents)) : null,
        el("span", { class: `badge ${d.status}` }, d.status.replace("_", " ")))));
  }
  view.append(daysCard);

  if (p.employees.length) {
    const empCard = el("div", { class: "card" }, el("h2", {}, "Per-employee (drafts included)"));
    if (p.model === "PERCENT_TIPOUT") {
      empCard.append(el("table", {},
        el("thead", {}, el("tr", {},
          el("th", {}, "Employee"), el("th", { class: "num" }, "Keep"),
          el("th", { class: "num" }, "Pool/Ret"), el("th", { class: "num" }, "Tips"),
          el("th", { class: "num" }, "Grat"))),
        el("tbody", {}, p.employees.map((s) => el("tr", {},
          el("td", {}, esc(s.name)),
          el("td", { class: "num" }, fmt(s.keep_cents)),
          el("td", { class: "num" }, fmt(s.pool_share_cents + s.returned_cents)),
          el("td", { class: "num" }, fmt(s.tips_cents)),
          el("td", { class: "num" }, fmt(s.gratuity_cents)))))));
    } else if (p.model === "POINTS_HOURS") {
      // POINTS_HOURS has one tips figure per person (no separate BOH share)
      // plus event money, and Total is what they actually take home.
      const anyEvent = p.employees.some((s) => s.event_cents);
      empCard.append(el("table", {},
        el("thead", {}, el("tr", {},
          el("th", {}, "Employee"), el("th", { class: "num" }, "Tips"),
          el("th", { class: "num" }, "Grat"),
          ...(anyEvent ? [el("th", { class: "num" }, "Event")] : []),
          el("th", { class: "num" }, "Total"),
          el("th", { class: "num" }, "Days"), el("th", { class: "num" }, "Hrs"))),
        el("tbody", {}, p.employees.map((s) => el("tr", {},
          el("td", {}, esc(s.name)),
          el("td", { class: "num" }, fmt(s.tips_cents)),
          el("td", { class: "num" }, fmt(s.gratuity_cents)),
          ...(anyEvent ? [el("td", { class: "num" },
            s.event_cents ? fmt(s.event_cents) : "—")] : []),
          el("td", { class: "num" },
            fmt(s.tips_cents + s.gratuity_cents + (s.event_cents || 0))),
          el("td", { class: "num" }, s.days),
          el("td", { class: "num" }, s.hours ? s.hours.toFixed(2) : "—"))))));
    } else {
      empCard.append(el("table", {},
        el("thead", {}, el("tr", {},
          el("th", {}, "Employee"), el("th", { class: "num" }, "Tips"),
          el("th", { class: "num" }, "Grat"), el("th", { class: "num" }, "Days"),
          el("th", { class: "num" }, "Hrs"))),
        el("tbody", {}, p.employees.map((s) => el("tr", {},
          el("td", {}, esc(s.name)),
          el("td", { class: "num" }, fmt(s.tips_cents + s.boh_cents)),
          el("td", { class: "num" }, fmt(s.gratuity_cents)),
          el("td", { class: "num" }, s.days),
          el("td", { class: "num" }, s.hours ? s.hours.toFixed(2) : "—"))))));
    }
    view.append(empCard);
  }

  view.append(el("div", { class: "row" },
    el("button", { onclick: () => { location.hash = `#/export/${p.start}`; } }, "Export this period")));
}

/* ---------- export ---------- */

async function renderExport(anchorArg) {
  const anchor = anchorArg || ME.today;
  const savedScheme = sessionStorage.getItem("reportScheme:" + sessionStorage.getItem("venueId"));
  const p = await api(`/api/periods/${anchor}/export${savedScheme ? `?scheme=${savedScheme}` : ""}`);
  sessionStorage.setItem("reportScheme:" + sessionStorage.getItem("venueId"), p.scheme);
  view.append(
    el("div", { class: "row spread" },
      el("button", { class: "ghost small", onclick: () => { location.hash = `#/export/${p.prev_anchor}`; } }, "‹"),
      el("h1", {}, `Export ${p.start} → ${p.end}`),
      el("button", { class: "ghost small", onclick: () => { location.hash = `#/export/${p.next_anchor}`; } }, "›")),
  );

  const expToggle = schemeToggle(p, () => route());
  if (expToggle) view.append(expToggle);
  if (p.draft_dates.length) {
    view.append(el("div", { class: "flag" },
      `${p.draft_dates.length} day(s) not finalized and excluded from this export: ${p.draft_dates.join(", ")}`));
  }
  if (p.flagged_dates.length) {
    view.append(el("div", { class: "flag" },
      `Flagged days need review: ${p.flagged_dates.join(", ")}`));
  }

  // Contract labour: what to hand each person directly, and where they stand
  // against the $600 calendar-year reporting threshold. Only rendered when
  // the venue actually uses contract labour.
  (async () => {
    let cp;
    try {
      cp = await api(`/api/periods/${anchor}/contractors`
                     + `${p.scheme ? `?scheme=${p.scheme}` : ""}`);
    } catch { return; }
    if (!cp.contractors.length) return;
    const card = el("div", { class: "card" },
      el("h2", {}, "Contract labour — pay directly"),
      el("div", { class: "note" },
        `Not on payroll and not on the payroll sheet. Year-to-date totals are `
        + `for ${cp.year} at this venue; report a contractor once they reach `
        + `${fmt(cp.threshold_cents)}.`));
    const t = el("div", { class: "ptable" });
    t.append(el("div", { class: "prow phead" },
      el("span", { class: "cname" }, "Name"), el("span", { class: "chrs" }, "Hrs"),
      el("span", { class: "ctips" }, "Wages"), el("span", { class: "cgrat" }, "Tips"),
      el("span", { class: "ctake" }, "Pay"), el("span", { class: "ctake" }, "YTD")));
    for (const c of cp.contractors) {
      t.append(el("div", { class: "prow" },
        el("span", { class: "cname" }, esc(c.name),
          c.w9_received ? null
            : el("span", { class: "src manual", title: "No W-9 on file" }, "no W-9")),
        el("span", { class: "chrs" }, hrs(c.hours)),
        el("span", { class: "ctips" }, fmt(c.wages_cents)),
        el("span", { class: "cgrat" }, fmt(c.tips_cents)),
        el("span", { class: "ctake" }, fmt(c.total_cents)),
        el("span", { class: "ctake", style: c.crosses_threshold ? "color:var(--warn)" : "" },
          fmt(c.ytd_total_cents))));
    }
    card.append(t);
    for (const c of cp.contractors.filter((x) => x.crosses_threshold)) {
      card.append(el("div", { class: "flag" },
        `${c.name} has reached ${fmt(c.ytd_total_cents)} for ${cp.year} — past the `
        + `${fmt(cp.threshold_cents)} reporting threshold`
        + (c.w9_received ? "." : ", and there is no W-9 on file.")));
    }
    view.append(card);
  })();

  // per-period editable cash payout (LF): pre-filled to the next amount
  // ending in zero; edits persist for this period + scheme
  async function saveCashPayout(employeeId, cents) {
    try {
      await api(`/api/periods/${p.start}/cash-payouts?scheme=${p.scheme}`,
        { method: "PUT", body: { payouts: { [employeeId]: cents } } });
      route();
    } catch (e) { toast(e.message, true); }
  }
  function cashInput(employeeId, cents) {
    const input = el("input", { inputmode: "decimal", type: "text",
      value: (cents / 100).toFixed(2),
      style: "width:84px;text-align:right;min-height:36px;padding:6px" });
    input.addEventListener("blur", () => {
      const v = centsFromInput(input);
      if (v !== cents) saveCashPayout(employeeId, v);
    });
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") input.blur(); });
    return input;
  }

  const card = el("div", { class: "card" }, el("h2", {}, "Payroll totals (finalized days only)"));
  if (p.model === "PERCENT_TIPOUT") {
    const weekly = p.scheme === "weekly";
    card.append(el("table", {},
      el("thead", {}, el("tr", {},
        el("th", {}, "Employee"), el("th", { class: "num" }, "Keep"),
        el("th", { class: "num" }, "Pool/Ret"), el("th", { class: "num" }, "Tips"),
        ...(weekly ? [el("th", { class: "num" }, "Cash pay"),
                      el("th", { class: "num" }, "↑")] : []),
        el("th", { class: "num" }, "Auto-grat"))),
      el("tbody", {}, p.employees.map((s) => el("tr", {},
        el("td", {}, esc(s.name)),
        el("td", { class: "num" }, fmt(s.keep_cents)),
        el("td", { class: "num" }, fmt(s.pool_share_cents + s.returned_cents)),
        el("td", { class: "num" }, fmt(s.tips_cents)),
        ...(weekly ? [el("td", { class: "num" }, cashInput(s.employee_id, s.cash_payout_cents)),
                      el("td", { class: "num" }, fmt(s.roundup_cents))] : []),
        el("td", { class: "num" }, fmt(s.gratuity_cents)))))));
    if (weekly) {
      // the bank-withdrawal number — headline, not a footnote
      view.append(el("div", { class: "hero" },
        el("div", { class: "k" }, "Cash to pay out"),
        el("div", { class: "v" }, fmt(p.totals.total_cash_payout_cents || 0)),
        el("div", { class: "sub" },
          `total round-up ${fmt(p.totals.total_roundup_cents || 0)} · payroll month report stays exact`)));
    }
  } else if (p.model === "POINTS_HOURS") {
    // Points are shown because they are the audit trail: tips / points is
    // what one point was worth, so any row can be checked by hand.
    card.append(el("table", {},
      el("thead", {}, el("tr", {},
        el("th", {}, "Employee"), el("th", { class: "num" }, "Tips"),
        el("th", { class: "num" }, "Event"), el("th", { class: "num" }, "Auto-grat"),
        el("th", { class: "num" }, "Total"),
        el("th", { class: "num" }, "Days"), el("th", { class: "num" }, "Hrs"),
        el("th", { class: "num" }, "Pts"))),
      el("tbody", {}, p.employees.map((s) => el("tr", {},
        el("td", {}, esc(s.name)),
        el("td", { class: "num" }, fmt(s.tips_cents)),
        el("td", { class: "num" }, s.event_cents ? fmt(s.event_cents) : "—"),
        el("td", { class: "num" }, fmt(s.gratuity_cents)),
        el("td", { class: "num tot" }, fmt(takeHome(s))),
        el("td", { class: "num" }, s.days),
        el("td", { class: "num" }, s.hours ? s.hours.toFixed(2) : "—"),
        el("td", { class: "num" }, s.points ? (+s.points.toFixed(4)).toString() : "—"))))));
  } else {
    card.append(el("table", {},
      el("thead", {}, el("tr", {},
        el("th", {}, "Employee"), el("th", { class: "num" }, "Tips"),
        el("th", { class: "num" }, "Auto-grat"), el("th", { class: "num" }, "Days"),
        el("th", { class: "num" }, "Hrs"))),
      el("tbody", {}, p.employees.map((s) => el("tr", {},
        el("td", {}, esc(s.name)),
        el("td", { class: "num" }, fmt(s.tips_cents + s.boh_cents)),
        el("td", { class: "num" }, fmt(s.gratuity_cents)),
        el("td", { class: "num" }, s.days),
        el("td", { class: "num" }, s.hours ? s.hours.toFixed(2) : "—"))))));
  }
  view.append(card);

  /* --- LF monthly kitchen payout: roster decided here (ruling 2026-07-06) --- */
  if (p.boh_monthly) {
    const bm = p.boh_monthly;
    const kCard = el("div", { class: "card" },
      el("h2", {}, "Kitchen monthly payout"),
      el("div", { class: "note" },
        `Month's kitchen pool: ${fmt(bm.allocation_cents)} — split evenly among the checked staff (pre-filled from who worked). Saved per month, audit-logged.`));
    if (bm.unassigned) {
      kCard.append(el("div", { class: "flag bad" },
        "Kitchen pool has money but nobody selected — check who should share it."));
    }
    const selected = new Set(bm.members.filter((m) => m.selected).map((m) => m.employee_id));
    const grid = el("div", { class: "bohgrid" });
    for (const m of bm.members) {
      const box = el("span", { class: "box" }, m.selected ? "✓" : "");
      const share = bm.shares[String(m.employee_id)];
      const chip = el("button", { class: `chip ${m.selected ? "on" : ""}`, type: "button" },
        box, el("span", {}, m.name,
          el("div", { class: "hint" },
            (m.worked_days ? `${m.worked_days} day(s) worked` : "no pulled days")
            + (share !== undefined ? ` · ${fmt(share)}` : ""))));
      chip.addEventListener("click", async () => {
        selected.has(m.employee_id) ? selected.delete(m.employee_id) : selected.add(m.employee_id);
        try {
          await api(`/api/periods/${p.start}/boh-roster`,
            { method: "PUT", body: { employee_ids: [...selected] } });
          route();  // re-render with fresh shares
        } catch (e) { toast(e.message, true); }
      });
      grid.append(chip);
    }
    kCard.append(grid);
    const paid = bm.members.filter((m) => m.share_cents !== undefined);
    if (paid.length) {
      kCard.append(el("div", { class: "seclabel" }, "Cash payouts (rounded)"));
      for (const m of paid) {
        kCard.append(el("div", { class: "hrow" },
          el("div", { class: "who" }, el("div", { class: "nm" }, m.name),
            el("div", { class: "sub" }, `share ${fmt(m.share_cents)} · round-up ${fmt(m.roundup_cents)}`)),
          el("div", { style: "flex:none" }, cashInput(m.employee_id, m.cash_payout_cents))));
      }
      kCard.append(el("div", { class: "hero", style: "margin-top:12px" },
        el("div", { class: "k" }, "Kitchen cash to pay"),
        el("div", { class: "v" }, fmt(bm.total_cash_payout_cents)),
        el("div", { class: "sub" }, `total round-up ${fmt(bm.total_roundup_cents)}`)));
    }
    view.append(kCard);
  }

  const dl = el("button", {}, "Download CSV");
  dl.addEventListener("click", async () => {
    const headers = {};
    const vid = sessionStorage.getItem("venueId");
    if (vid) headers["X-Venue-Id"] = vid;
    const res = await fetch(`/api/periods/${p.start}/export.csv?scheme=${p.scheme}`, { headers });
    if (!res.ok) { toast("export failed", true); return; }
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = (res.headers.get("content-disposition") || "").match(/filename="(.+)"/)?.[1]
      || `tips_${p.start}_${p.end}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  const printSummaryBtn = el("button", { class: "ghost" }, "🖨 Print summary");
  printSummaryBtn.addEventListener("click", () => {
    location.hash = `#/print-summary/${p.start}`;
  });
  const stubsBtn = el("button", { class: "ghost" }, "\u{1F5A8} Take-home stubs");
  stubsBtn.addEventListener("click", () => {
    location.hash = `#/print-stubs/${p.start}`;
  });
  // Re-reads the period's timecards onto the stored pull — inputs and
  // snapshots are untouched, so no locked payout can move. Always offered,
  // not just when hours are missing: it is also how you pick up a timecard
  // corrected in Square after a day was finalized, and a button that only
  // exists in the broken case is a button nobody can find.
  let refreshBtn = null;
  {
    const miss = p.totals.hours_unknown_dates || [];
    refreshBtn = el("button", { class: "ghost" }, "\u27F3 Fetch timecard data");
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true;
      refreshBtn.textContent = "Fetching\u2026";
      try {
        const out = await api(`/api/periods/${p.start}/refresh-labor?scheme=${p.scheme}`,
          { method: "POST" });
        const bad = (out.failed || []).length;
        toast(`${out.updated.length} day(s) updated`
          + (bad ? `, ${bad} failed` : ""), !!bad);
        route();
      } catch (e) {
        toast(e.message, true);
        refreshBtn.disabled = false;
        refreshBtn.textContent = "\u27F3 Fetch timecard data";
      }
    });
    if (miss.length) {
      view.append(el("div", { class: "card" },
        el("h2", {}, "Hours not available"),
        el("div", { class: "note" },
          `${miss.length} day(s) were finalized before timecard detail was stored, `
          + "so paid hours, overtime and wages cannot be reported: "
          + `${miss.join(", ")}. Fetching only re-reads the timecards — tips, `
          + "gratuity and every finalized payout stay exactly as they are.")));
    }
  }
  // Payroll entry and the timecard backfill are venue-agnostic: every venue
  // runs payroll off the same timecards, whatever its tip policy is.
  const rowBtns = [dl, printSummaryBtn, stubsBtn];
  const payrollBtn = el("button", { class: "ghost" }, "\u{1F5A8} Payroll entry sheet");
  payrollBtn.addEventListener("click", () => {
    location.hash = `#/print-payroll/${p.start}`;
  });
  rowBtns.splice(2, 0, payrollBtn);
  if (refreshBtn) rowBtns.push(refreshBtn);
  if (p.model === "PERCENT_TIPOUT" && p.scheme === "monthly") {
    const f4070Btn = el("button", { class: "ghost" }, "🖨 Form 4070 (per employee)");
    f4070Btn.addEventListener("click", () => {
      location.hash = `#/print-4070/${p.start}`;
    });
    rowBtns.push(f4070Btn);
  }
  view.append(el("div", { class: "row", style: "flex-wrap:wrap" }, ...rowBtns));
}

/* ---------- users (super admin) ---------- */

async function renderUsers() {
  if (!ME.super_admin) { location.hash = "#/day"; return; }
  const [users, venues] = await Promise.all([api("/api/users"), api("/api/venues")]);
  view.append(el("h1", {}, "Users & venue access"));

  function venuePicker(selectedIds, disabled = false) {
    const selected = new Set((selectedIds || []).map(Number));
    const checks = {};
    const wrap = el("div", { class: "grid2" });
    for (const v of venues) {
      const cb = el("input", { type: "checkbox",
        ...(selected.has(v.id) ? { checked: "" } : {}),
        ...(disabled ? { disabled: "" } : {}) });
      checks[v.id] = cb;
      wrap.append(el("label", { class: "check" }, cb, v.name));
    }
    return {
      wrap,
      values: () => Object.entries(checks)
        .filter(([, cb]) => cb.checked)
        .map(([id]) => Number(id)),
    };
  }

  const addEmail = el("input", { type: "email", placeholder: "email" });
  const addPass = el("input", { type: "password", placeholder: "temporary password" });
  const addRole = el("select", {},
    el("option", { value: "manager" }, "Manager"),
    el("option", { value: "admin" }, "Admin"));
  const addSuper = el("input", { type: "checkbox" });
  const addVenues = venuePicker([ME.venue.id]);
  const addBtn = el("button", {}, "Create user");
  addBtn.addEventListener("click", async () => {
    try {
      await api("/api/users", { method: "POST", body: {
        email: addEmail.value.trim(),
        password: addPass.value,
        role: addRole.value,
        super_admin: addSuper.checked,
        venue_ids: addVenues.values(),
      } });
      toast("User created");
      route();
    } catch (e) { toast(e.message, true); }
  });
  view.append(el("div", { class: "card" },
    el("h2", {}, "Add user"),
    el("label", {}, "Email"), addEmail,
    el("label", {}, "Temporary password"), addPass,
    el("label", {}, "Role for selected venues"), addRole,
    el("label", { class: "check" }, addSuper, "Super Admin (all venues)"),
    el("label", {}, "Venue access"), addVenues.wrap,
    el("div", { style: "margin-top:12px" }, addBtn)));

  for (const u of users) {
    const self = u.id === ME.id;
    const selected = u.super_admin ? venues.map((v) => v.id) : u.access.map((a) => a.venue_id);
    const accessText = u.super_admin
      ? "All venues"
      : (u.access || []).map((a) => a.name).join(", ") || "No venues";
    const roleSel = el("select", { style: "width:auto" },
      el("option", { value: "manager", ...(u.role === "manager" ? { selected: "" } : {}) }, "Manager"),
      el("option", { value: "admin", ...(u.role === "admin" ? { selected: "" } : {}) }, "Admin"));
    const active = el("input", { type: "checkbox", ...(u.active ? { checked: "" } : {}),
      ...(self ? { disabled: "" } : {}) });
    const superBox = el("input", { type: "checkbox", ...(u.super_admin ? { checked: "" } : {}),
      ...(self ? { disabled: "" } : {}) });
    const vp = venuePicker(selected, u.super_admin);
    const pass = el("input", { type: "password", placeholder: "new password (optional)" });
    const save = el("button", { class: "small" }, "Save user");
    save.addEventListener("click", async () => {
      const body = {
        role: roleSel.value,
        active: active.checked,
        super_admin: superBox.checked,
        venue_ids: vp.values(),
      };
      if (pass.value) body.password = pass.value;
      try {
        await api(`/api/users/${u.id}`, { method: "PATCH", body });
        toast("User saved");
        route();
      } catch (e) { toast(e.message, true); }
    });
    view.append(el("details", { class: "card usercard" },
      el("summary", {},
        el("div", { class: "usersummary" },
          el("div", { class: "uemail" }, u.email),
          el("div", { class: "umeta" },
            u.super_admin ? "Super Admin" : roleSel.value[0].toUpperCase() + roleSel.value.slice(1),
            " · ",
            accessText)),
        el("span", { class: `badge ${u.active ? "finalized" : "draft"}` },
          u.active ? "active" : "inactive")),
      el("div", { class: "staffrow" },
        el("span", { class: "name" }, "Role"), roleSel),
      el("label", { class: "check" }, active, "Active"),
      el("label", { class: "check" }, superBox, "Super Admin (all venues)"),
      el("label", {}, "Venue access"), vp.wrap,
      el("label", {}, "Reset password"), pass,
      el("div", { style: "margin-top:12px" }, save),
      self ? el("div", { class: "note" },
        "You cannot deactivate yourself or remove your own Super Admin access.") : null));
  }
}

/* ---------- print views (M4 summary + Form 4070) ---------- */

function printBar(backHash) {
  const printBtn = el("button", {}, "Print / Save as PDF");
  printBtn.addEventListener("click", () => window.print());
  return el("div", { class: "printbar" },
    el("button", { class: "ghost small", onclick: () => { location.hash = backHash; } }, "‹ Back"),
    el("span", { class: "hint" }, 'Use the print dialog\'s "Save as PDF" for a file.'),
    printBtn);
}

async function renderPrintSummary(anchorArg) {
  const anchor = anchorArg || ME.today;
  const saved = sessionStorage.getItem("reportScheme:" + sessionStorage.getItem("venueId"));
  const p = await api(`/api/periods/${anchor}/export${saved ? `?scheme=${saved}` : ""}`);
  view.append(printBar(`#/export/${anchor}`));
  if (p.draft_dates.length) {
    view.append(el("div", { class: "flag" },
      `${p.draft_dates.length} day(s) not finalized and excluded: ${p.draft_dates.join(", ")}`));
  }
  const isLF = p.model === "PERCENT_TIPOUT";
  const isPoq = p.model === "POINTS_HOURS";
  const weekly = p.scheme === "weekly";
  const sheet = el("div", { class: "sheet" },
    el("div", { class: "sheethead" },
      el("div", {}, el("h2", {}, `${p.venue.name} — Tip Distribution Summary`),
        el("div", { class: "subtle" }, `${SCHEME_LABEL[p.scheme] || p.scheme} · ${p.start} to ${p.end}`)),
      el("div", { class: "subtle" }, `Generated ${tzStamp(new Date().toISOString())} ${tzLabel()}`)));

  const t = p.totals;
  const totalsTable = el("table", {},
    el("tbody", {},
      el("tr", {}, el("td", {}, "Total tips"), el("td", { class: "num" }, fmt(t.total_tips_cents))),
      ...(isLF ? [
        el("tr", {}, el("td", {}, "Busser pool"), el("td", { class: "num" }, fmt(t.pool_busser_cents || 0))),
        el("tr", {}, el("td", {}, "Host pool"), el("td", { class: "num" }, fmt(t.pool_host_cents || 0))),
        el("tr", {}, el("td", {}, "Kitchen pool (monthly)"), el("td", { class: "num" }, fmt(t.pool_boh_cents || 0))),
      ] : isPoq ? [
        // where the pooled money came from, so it can be checked line by line
        // against Square's own card / cash / service-charge figures
        el("tr", { class: "sub" }, el("td", {}, "· Card tips (gross)"),
          el("td", { class: "num" }, fmt(t.credit_tips_gross_cents || 0))),
        el("tr", { class: "sub" }, el("td", {}, "· Cash tips (declared)"),
          el("td", { class: "num" }, fmt(t.cash_tips_cents || 0))),
        el("tr", { class: "sub" }, el("td", {},
            `· Card processing fee (${p.card_fee_pct || "0"}%, card tips + gratuity)`),
          el("td", { class: "num" }, "−" + fmt(t.processing_fee_total_cents || 0))),
        el("tr", {}, el("td", {}, "Front of house (80%)"), el("td", { class: "num" }, fmt(t.foh_pool_cents || 0))),
        el("tr", {}, el("td", {}, "Kitchen (20%)"), el("td", { class: "num" }, fmt(t.boh_pool_cents || 0))),
        el("tr", {}, el("td", {}, (p.days_missing_sales || []).length
            ? `Average tip rate — unavailable, no sales for ${p.days_missing_sales.join(", ")}`
            : `Average tip rate — on ${fmt(t.net_sales_cents || 0)} net sales`),
          el("td", { class: "num" },
            pct(tipRate(t, { missingDays: p.days_missing_sales })))),
        el("tr", { class: "sub" }, el("td", {}, "· including auto-gratuity"),
          el("td", { class: "num" }, pct(tipRate(t, {
            withGratuity: true, missingDays: p.days_missing_sales })))),
        el("tr", {}, el("td", {}, (p.totals.hours_unknown_dates || []).length
            ? `Paid hours — unavailable, no pull for ${t.hours_unknown_dates.join(", ")}`
            : "Paid hours — every timecard"),
          el("td", { class: "num" }, (t.hours_unknown_dates || []).length
            ? "—" : hrs(t.paid_hours))),
        ...((t.hours_unknown_dates || []).length ? [] : [
          el("tr", { class: "sub" }, el("td", {}, "· regular"),
            el("td", { class: "num" }, hrs(t.regular_hours))),
          el("tr", { class: "sub" }, el("td", {}, "· overtime"),
            el("td", { class: "num" }, hrs(t.overtime_hours))),
        ]),
        el("tr", {}, el("td", {}, "Tip-credited hours — earned a pool share"),
          el("td", { class: "num" }, hrs(t.credited_hours))),
        ...(t.excluded_hours ? [
          el("tr", { class: "sub" }, el("td", {}, "· non-earning jobs, excluded from the pool"),
            el("td", { class: "num" }, hrs(t.excluded_hours))),
        ] : []),
      ] : [
        el("tr", {}, el("td", {}, "Kitchen share"), el("td", { class: "num" }, fmt(t.boh_allocation_cents || 0))),
        el("tr", {}, el("td", {}, "FOH pool"), el("td", { class: "num" }, fmt(t.foh_pool_cents || 0))),
      ]),
      el("tr", {}, el("td", {}, "Auto-gratuity (wages line)"), el("td", { class: "num" }, fmt(t.auto_gratuity_cents))),
      ...(weekly && t.total_cash_payout_cents !== undefined ? [
        el("tr", { class: "total" }, el("td", {}, "Cash to pay out"),
          el("td", { class: "num" }, fmt(t.total_cash_payout_cents))),
      ] : [])));
  sheet.append(el("h3", {}, "Totals"), totalsTable);

  const head = isLF
    ? el("tr", {}, el("th", {}, "Employee"), el("th", { class: "num" }, "Keep"),
        el("th", { class: "num" }, "Pool/Ret"), el("th", { class: "num" }, "Tips"),
        ...(weekly ? [el("th", { class: "num" }, "Cash paid"), el("th", { class: "num" }, "Round-up")] : []),
        el("th", { class: "num" }, "Gratuity"))
    : isPoq
    // laid out for keying into payroll: hours and rate first, then each pay
    // line the form asks for, then the gross those add up to. Points and
    // days worked are pool mechanics and have no place on a payroll sheet.
    ? el("tr", {}, el("th", {}, "Employee"),
        el("th", { class: "num" }, "Reg hrs"), el("th", { class: "num" }, "OT hrs"),
        el("th", { class: "num" }, "Wages"),
        el("th", { class: "num" }, "Tips"), el("th", { class: "num" }, "Event"),
        el("th", { class: "num" }, "Gratuity"),
        el("th", { class: "num tot" }, "Gross pay"))
    : el("tr", {}, el("th", {}, "Employee"), el("th", { class: "num" }, "Tips"),
        el("th", { class: "num" }, "Gratuity"), el("th", { class: "num" }, "Days"),
        el("th", { class: "num" }, "Hours"));
  const body = el("tbody", {});
  for (const s of p.employees) {
    body.append(isLF
      ? el("tr", {}, el("td", {}, esc(s.name)), el("td", { class: "num" }, fmt(s.keep_cents)),
          el("td", { class: "num" }, fmt(s.pool_share_cents + s.returned_cents)),
          el("td", { class: "num" }, fmt(s.tips_cents)),
          ...(weekly ? [el("td", { class: "num" }, fmt(s.cash_payout_cents)),
                        el("td", { class: "num" }, fmt(s.roundup_cents))] : []),
          el("td", { class: "num" }, fmt(s.gratuity_cents)))
      : isPoq
      ? el("tr", {}, el("td", {}, esc(s.name)),
          el("td", { class: "num" }, s.regular_hours == null ? "—" : hrs(s.regular_hours)),
          el("td", { class: "num" }, s.overtime_hours ? hrs(s.overtime_hours) : "—"),
          el("td", { class: "num" }, s.wages_cents == null ? "—" : fmt(s.wages_cents)),
          el("td", { class: "num" }, fmt(s.tips_cents)),
          el("td", { class: "num" }, s.event_cents ? fmt(s.event_cents) : "—"),
          el("td", { class: "num" }, fmt(s.gratuity_cents)),
          el("td", { class: "num tot" },
            s.gross_pay_cents == null ? "—" : fmt(s.gross_pay_cents)))
      : el("tr", {}, el("td", {}, esc(s.name)),
          el("td", { class: "num" }, fmt(s.tips_cents + s.boh_cents)),
          el("td", { class: "num" }, fmt(s.gratuity_cents)),
          el("td", { class: "num" }, s.days),
          el("td", { class: "num" }, s.hours ? s.hours.toFixed(2) : "—")));
  }
  sheet.append(el("h3", {}, "Per employee"), el("table", {}, el("thead", {}, head), body));

  if (p.boh_monthly && p.boh_monthly.shares && Object.keys(p.boh_monthly.shares).length) {
    const bm = p.boh_monthly;
    const kBody = el("tbody", {});
    for (const m of bm.members) {
      if (m.share_cents === undefined) continue;
      kBody.append(el("tr", {}, el("td", {}, esc(m.name)),
        el("td", { class: "num" }, fmt(m.share_cents)),
        el("td", { class: "num" }, fmt(m.cash_payout_cents)),
        el("td", { class: "num" }, fmt(m.roundup_cents))));
    }
    kBody.append(el("tr", { class: "total" }, el("td", {}, "Kitchen cash to pay"),
      el("td", {}), el("td", { class: "num" }, fmt(bm.total_cash_payout_cents)),
      el("td", { class: "num" }, fmt(bm.total_roundup_cents))));
    sheet.append(el("h3", {}, `Kitchen monthly payout (pool ${fmt(bm.allocation_cents)})`),
      el("table", {}, el("thead", {}, el("tr", {},
        el("th", {}, "Employee"), el("th", { class: "num" }, "Share"),
        el("th", { class: "num" }, "Cash payout"), el("th", { class: "num" }, "Round-up"))), kBody));
  }

  sheet.append(el("div", { class: "sigrow" },
    el("div", {}, el("span", { class: "fieldlabel" }, "Reviewed and approved:"),
      el("span", { class: "blank" })),
    el("div", {}, el("span", { class: "fieldlabel", style: "min-width:auto" }, "Date:"),
      el("span", { class: "blank short" }))));
  sheet.append(el("div", { class: "footnote" },
    "Finalized days only. Auto-gratuity (service charges) is reported as wages, separate from tips."
    + (isPoq
      ? " Hours are paid hours from the timecards (a shift is split at midnight),"
        + " not the tippable hours the pool divides by. Wages are hours x the"
        + " job's hourly rate, overtime at time and a half; gross pay is wages"
        + " plus tips, event and gratuity. Provided to check against payroll —"
        + " Square Payroll computes what is actually paid."
      : "")));
  view.append(sheet);
}

async function renderPrint4070(anchorArg) {
  const anchor = anchorArg || ME.today;
  const data = await api(`/api/periods/${anchor}/form4070`);
  view.append(printBar(`#/export/${anchor}`));
  if (data.draft_or_missing_days > 0) {
    view.append(el("div", { class: "flag" },
      `${data.draft_or_missing_days} day(s) of ${data.month_label} are not finalized — amounts below cover the ${data.finalized_days} finalized day(s) only.`));
  }
  if (!data.forms.length) {
    view.append(el("div", { class: "card" },
      el("div", { class: "note" }, "No tips to report for this month yet.")));
    return;
  }
  for (const f of data.forms) {
    view.append(el("div", { class: "sheet f4070" },
      el("div", { class: "sheethead" },
        el("div", {}, el("h2", {}, "Employee's Report of Tips to Employer"),
          el("div", { class: "subtle" }, "Facsimile of IRS Form 4070 — for payroll records")),
        el("div", { class: "subtle" }, data.month_label)),
      el("div", { class: "fieldrow" },
        el("span", { class: "fieldlabel" }, "Employee's name:"),
        el("strong", {}, f.name)),
      el("div", { class: "fieldrow" },
        el("span", { class: "fieldlabel" }, "Social security number:"),
        el("span", { class: "blank" })),
      el("div", { class: "fieldrow" },
        el("span", { class: "fieldlabel" }, "Address:"),
        el("span", { class: "blank", style: "min-width:340px" })),
      el("div", { class: "fieldrow" },
        el("span", { class: "fieldlabel" }, ""),
        el("span", { class: "blank", style: "min-width:340px" })),
      el("div", { class: "fieldrow" },
        el("span", { class: "fieldlabel" }, "Employer's name:"),
        el("strong", {}, data.venue.name),
        el("span", { class: "blank", style: "min-width:180px;margin-left:12px" })),
      el("div", { class: "fieldrow" },
        el("span", { class: "fieldlabel" }, "Month covered:"),
        el("span", {}, `${data.start} to ${data.end}`)),
      el("table", {}, el("tbody", {},
        el("tr", {}, el("td", {}, "1  Cash tips received"),
          el("td", { class: "num" }, fmt(f.cash_tips_cents))),
        el("tr", {}, el("td", {}, "2  Credit and debit card tips received"),
          el("td", { class: "num" }, fmt(f.card_tips_cents))),
        el("tr", {}, el("td", {}, "3  Tips paid out to other employees"),
          el("td", { class: "num" }, fmt(f.paid_out_cents))),
        el("tr", { class: "total" }, el("td", {}, "4  Net tips (lines 1 + 2 − 3)"),
          el("td", { class: "num" }, fmt(f.net_tips_cents))))),
      el("div", { class: "sigrow" },
        el("div", {}, el("span", { class: "fieldlabel" }, "Signature:"),
          el("span", { class: "blank" })),
        el("div", {}, el("span", { class: "fieldlabel", style: "min-width:auto" }, "Date:"),
          el("span", { class: "blank short" }))),
      el("div", { class: "footnote" },
        "Amounts are exact tip earnings from finalized days, before any cash round-up. "
        + "Auto-gratuity (service charges) is excluded — it is paid as wages, not tips. "
        + "Tip-outs received by support staff are shown as cash tips (paid in cash). "
        + "This facsimile is for record-keeping; verify filing requirements with your tax professional.")));
  }
}

async function renderPrintPayroll(anchorArg) {
  // A deliberately thin sheet: only the columns the payroll form asks for,
  // in the order it asks for them, with a totals row to check the entry
  // against. The fuller tip-distribution summary lives on its own route.
  const anchor = anchorArg || ME.today;
  const saved = sessionStorage.getItem("reportScheme:" + sessionStorage.getItem("venueId"));
  const p = await api(`/api/periods/${anchor}/export${saved ? `?scheme=${saved}` : ""}`);
  view.append(printBar(`#/export/${anchor}`));
  if (p.draft_dates.length) {
    view.append(el("div", { class: "flag" },
      `${p.draft_dates.length} day(s) not finalized and excluded: ${p.draft_dates.join(", ")}`));
  }
  const rows = p.payroll || [];
  if (!rows.length) {
    view.append(el("div", { class: "card" }, el("div", { class: "note" },
      (p.totals.hours_unknown_dates || []).length
        ? `No clock times stored for ${p.totals.hours_unknown_dates.join(", ")} — re-pull those days from Square.`
        : "Nothing to report for this period yet.")));
    return;
  }

  const body = el("tbody", {});
  const tot = { regular_hours: 0, overtime_hours: 0, gratuity_cents: 0,
                tips_cents: 0, gross_pay_cents: 0 };
  for (const r of rows) {
    for (const k of Object.keys(tot)) tot[k] += r[k] || 0;
    // No timecards means salaried or simply absent: show nothing rather than
    // zeros, so the row cannot be misread as "this person is owed $0".
    const blank = r.no_timecards;
    body.append(el("tr", { class: blank ? "quiet" : "" },
      el("td", {}, esc(r.name),
        r.blended_overtime ? el("span", { class: "flagmark" }, "\u2020") : null,
        blank ? el("span", { class: "flagmark" }, "\u2021") : null,
        r.salaried ? el("span", { class: "flagmark" }, "\u00A7") : null),
      el("td", { class: "num" }, blank ? "—" : hrs(r.regular_hours)),
      el("td", { class: "num" }, r.overtime_hours ? hrs(r.overtime_hours) : "—"),
      el("td", { class: "num" }, fmt(r.gratuity_cents)),
      el("td", { class: "num" }, fmt(r.tips_cents)),
      el("td", { class: "num tot" },
        blank && !r.gross_pay_cents ? "—" : fmt(r.gross_pay_cents))));
  }
  const worked = rows.filter((r) => !r.no_timecards).length;
  body.append(el("tr", { class: "total" },
    el("td", {}, `Total — ${rows.length} listed, ${worked} with hours`),
    el("td", { class: "num" }, hrs(tot.regular_hours)),
    el("td", { class: "num" }, hrs(tot.overtime_hours)),
    el("td", { class: "num" }, fmt(tot.gratuity_cents)),
    el("td", { class: "num" }, fmt(tot.tips_cents)),
    el("td", { class: "num tot" }, fmt(tot.gross_pay_cents))));

  view.append(el("div", { class: "sheet" },
    el("div", { class: "sheethead" },
      el("div", {}, el("h2", {}, `${p.venue.name} — Payroll Entry`),
        el("div", { class: "subtle" },
          `${SCHEME_LABEL[p.scheme] || p.scheme} · ${p.start} to ${p.end}`)),
      el("div", { class: "subtle" }, `Generated ${tzStamp(new Date().toISOString())} ${tzLabel()}`)),
    el("table", {}, el("thead", {}, el("tr", {},
      el("th", {}, "Employee"),
      el("th", { class: "num" }, "Reg hrs"), el("th", { class: "num" }, "OT hrs"),
      el("th", { class: "num" }, "Gratuity"), el("th", { class: "num" }, "Tips"),
      el("th", { class: "num tot" }, "Gross pay"))), body),
    el("div", { class: "footnote" },
      (rows.some((r) => r.blended_overtime)
        ? "\u2020 Overtime worked across two pay rates. The overtime rate is a "
          + "blend of the two, and payroll decides exactly how — take the gross "
          + "for these rows from payroll, not from here. Every other row is exact. "
        : "")
      + (rows.some((r) => r.salaried)
        ? "\u00A7 Salaried: the hours shown are the period's standard hours at "
          + "the equivalent hourly rate, not hours worked — the same conversion "
          + "payroll makes. "
        : "")
      + ((p.totals.off_payroll_with_pay || []).length
        ? `Not shown, marked as not on payroll but had hours or earnings this `
          + `period: ${p.totals.off_payroll_with_pay.join(", ")}. `
        : "")
      // Without this the totals below simply will not match the venue's own
      // tip and service-charge reports, and nothing on the page says why.
      + (((p.totals.contractor_pay || {}).names || []).length
        ? `Contract labour is paid directly and is not on this sheet, so the `
          + `totals below are short by their share: `
          + `${fmt(p.totals.contractor_pay.tips_cents)} of tips and `
          + `${fmt(p.totals.contractor_pay.gratuity_cents)} of gratuity to `
          + `${p.totals.contractor_pay.names.join(", ")}. `
        : "")
      + (rows.some((r) => r.no_timecards)
        ? "\u2021 No timecards this period — salaried, or did not work. There "
          + "are no hours or wages to report for them; a salaried figure comes "
          + "from payroll. Listed so the sheet reads line for line against the "
          + "payroll form. "
        : "")
      + "Gratuity goes in the payroll form's additional-pay field; tips include "
      + "any event payout, which is paid as tips. Hours are paid hours from the "
      + "timecards, not the tippable hours the pool divides by — everyone who "
      + "worked is listed, including jobs that earn no tip share. Gross pay is "
      + "a check figure; Square Payroll computes what is actually paid.")));
}

/* ---------- take-home stubs ----------
   A pay-envelope insert: one small slip per employee showing what they take
   home for the period, 3 or 4 to a page with a cut line between them. The
   numbers come from the same period payload the export screen renders, so a
   stub can never disagree with the report it was printed alongside. */

// Rows shown on one person's stub. The total is always the sum of the rows
// printed above it, so the slip adds up in front of whoever reads it.
function stubLines(s, model, scheme) {
  const lines = [];
  if (model === "PERCENT_TIPOUT") {
    lines.push(["Tips", s.tips_cents || 0]);
    if (scheme === "weekly" && s.roundup_cents) {
      lines.push(["Rounded up to cash", s.roundup_cents]);
    }
  } else if (model === "POINTS_HOURS") {
    lines.push(["Tips (pooled)", s.tips_cents || 0]);
    if (s.event_cents) lines.push(["Event payout", s.event_cents]);
  } else {
    // POOL_HOURS: kitchen staff are paid from the food-sales share
    lines.push(["Tips (pooled)", (s.tips_cents || 0) + (s.boh_cents || 0)]);
  }
  if (s.gratuity_cents) lines.push(["Auto-gratuity (wages)", s.gratuity_cents]);
  return lines;
}

async function renderPrintStubs(anchorArg) {
  const anchor = anchorArg || ME.today;
  const saved = sessionStorage.getItem("reportScheme:" + sessionStorage.getItem("venueId"));
  const p = await api(`/api/periods/${anchor}/export${saved ? `?scheme=${saved}` : ""}`);
  view.append(printBar(`#/export/${anchor}`));
  if (p.draft_dates.length) {
    view.append(el("div", { class: "flag" },
      `${p.draft_dates.length} day(s) not finalized and excluded: ${p.draft_dates.join(", ")}`));
  }

  const perKey = "stubsPerPage";
  let per = Number(sessionStorage.getItem(perKey)) || 3;
  const stubs = el("div", { class: `stubs per${per}` });

  const sel = el("select", {});
  for (const n of [3, 4]) {
    sel.append(el("option", { value: String(n), ...(n === per ? { selected: "" } : {}) },
      `${n} per page`));
  }
  sel.addEventListener("change", () => {
    per = Number(sel.value);
    sessionStorage.setItem(perKey, String(per));
    stubs.className = `stubs per${per}`;
  });
  view.append(el("div", { class: "printbar" },
    el("span", { class: "hint" }, "Cut along the dashed line and put each slip in the envelope with the paystub."),
    sel));

  const paid = p.employees.filter((s) =>
    stubLines(s, p.model, p.scheme).reduce((a, [, c]) => a + c, 0) > 0);
  if (!paid.length) {
    view.append(el("div", { class: "card" },
      el("div", { class: "note" }, "Nobody has a payout for this period yet.")));
    return;
  }

  const when = `${SCHEME_LABEL[p.scheme] || p.scheme} · ${p.start} to ${p.end}`;
  for (const s of paid) {
    const lines = stubLines(s, p.model, p.scheme);
    const total = lines.reduce((a, [, c]) => a + c, 0);
    const rows = el("tbody", {});
    for (const [label, cents] of lines) {
      rows.append(el("tr", {}, el("td", {}, label), el("td", { class: "num" }, fmt(cents))));
    }
    rows.append(el("tr", { class: "total" },
      el("td", {}, "Take home"), el("td", { class: "num" }, fmt(total))));

    const worked = [`${s.days} day${s.days === 1 ? "" : "s"} worked`];
    // LF does not track hours (single shift a night), so it has none to show
    if (p.model !== "PERCENT_TIPOUT" && s.hours) worked.push(`${s.hours.toFixed(2)} hours`);
    if (p.model === "POINTS_HOURS" && s.points) {
      worked.push(`${(+s.points.toFixed(4))} points`);
    }

    stubs.append(el("div", { class: "stub" },
      el("div", { class: "stubhead" },
        el("div", { class: "stubname" }, esc(s.name)),
        el("div", { class: "stubwhen" }, esc(p.venue.name), el("br"), when)),
      el("table", {}, rows),
      el("div", { class: "stubfoot" },
        worked.join(" · "),
        el("br"),
        // only worth explaining on a slip that actually carries a gratuity line
        (s.gratuity_cents
          ? "Auto-gratuity (service charges) is paid as wages, not tips. " : "")
        + "Questions about this slip: ask your manager.")));
  }
  view.append(stubs);
}

/* ---------- audit log ---------- */

async function renderAudit() {
  if (ME.role !== "admin") { location.hash = "#/day"; return; }
  const allKey = "auditAllVenues";
  const all = ME.super_admin && sessionStorage.getItem(allKey) === "1";
  const rows = await api(`/api/audit-log?limit=250${all ? "&all_venues=true" : ""}`);
  view.append(el("div", { class: "row spread" },
    el("h1", {}, all ? "Audit — all venues" : `Audit — ${ME.venue.name}`),
    ME.super_admin ? (() => {
      const cb = el("input", { type: "checkbox", ...(all ? { checked: "" } : {}) });
      cb.addEventListener("change", () => {
        sessionStorage.setItem(allKey, cb.checked ? "1" : "0");
        route();
      });
      return el("label", { class: "check", style: "margin:0" }, cb, "All venues");
    })() : null));
  const card = el("div", { class: "card auditcard" });
  if (!rows.length) {
    card.append(el("div", { class: "note" }, "No audit entries yet."));
  } else {
    card.append(el("table", { class: "audittable" },
      el("thead", {}, el("tr", {},
        el("th", {}, "When"), el("th", {}, "Venue"), el("th", {}, "User"),
        el("th", {}, "Action"), el("th", {}, "Target"), el("th", {}, "Details"))),
      el("tbody", {}, rows.map((r) => {
        let detail = r.detail_json || "";
        try { detail = JSON.stringify(JSON.parse(detail), null, 1); } catch {}
        // venue-local time, two tidy lines (stored timestamps are UTC)
        const when = asDate(r.ts);
        const dateStr = when.toLocaleDateString("en-US", {
          timeZone: ME.venue.timezone, month: "short", day: "numeric" });
        const timeStr = when.toLocaleTimeString("en-US", {
          timeZone: ME.venue.timezone, hour: "numeric", minute: "2-digit" });
        return el("tr", {},
          el("td", { class: "auditwhen", "data-label": "When" },
            el("div", {},
              el("span", { class: "d" }, dateStr),
              el("span", { class: "t" }, timeStr))),
          el("td", { "data-label": "Venue" }, r.venue_name),
          el("td", { "data-label": "User" }, (r.user_email || "system").split("@")[0]),
          el("td", { "data-label": "Action" },
            el("span", { class: "auditaction" }, r.action.replace(/_/g, " "))),
          el("td", { "data-label": "Target" }, `${r.entity}${r.entity_id ? ` #${r.entity_id}` : ""}`),
          el("td", { class: "auditdetail", "data-label": "Details" }, detail));
      }))));
  }
  view.append(card);
}

/* ---------- employees (admin) ---------- */

async function renderEmployees() {
  if (ME.role !== "admin") { location.hash = "#/day"; return; }
  const employees = await api("/api/employees");
  view.append(el("h1", {}, `Staff — ${ME.venue.name}`));

  const isLF = ME.venue.tip_model === "PERCENT_TIPOUT";
  const groups = isLF
    ? { SERVER: "Servers", BUSSER: "Bussers", HOST: "Hosts", BOH: "Kitchen",
        EXCLUDED: "Managers / owners (no pools)" }
    : { FOH: "Front of house", BOH: "Kitchen", EXCLUDED: "Managers / owners (no pools)" };
  const roleOptions = Object.keys(groups);
  for (const [role, title] of Object.entries(groups)) {
    const card = el("div", { class: "card" }, el("h2", {}, title));
    for (const e of employees.filter((x) => x.pool_role === role)) {
      const roleSel = el("select", { style: "width:auto" },
        ...roleOptions.map((r) =>
          el("option", { value: r, ...(r === e.pool_role ? { selected: "" } : {}) }, r)));
      roleSel.addEventListener("change", async () => {
        await api(`/api/employees/${e.id}`, { method: "PATCH", body: { pool_role: roleSel.value } });
        toast(`${e.display_name} → ${roleSel.value}`);
        route();
      });
      // round-up moved to the export screens (per period); Staff keeps only
      // the durable person attribute: salaried kitchen always in the pool
      let poolFlag = null;
      if (isLF && role === "BOH") {
        poolFlag = el("button", {
          class: `small ${e.always_in_boh_pool ? "" : "ghost"}`, type: "button",
          title: "Salaried — pre-selected in the monthly kitchen pool even without timecards",
        }, e.always_in_boh_pool ? "★ always in pool" : "☆ always in pool");
        poolFlag.addEventListener("click", async () => {
          await api(`/api/employees/${e.id}`, { method: "PATCH",
            body: { always_in_boh_pool: !e.always_in_boh_pool } });
          toast(`${e.display_name} ${e.always_in_boh_pool ? "no longer" : "now"} always in the kitchen pool`);
          route();
        });
      }
      // Not every account is a payroll employee — an admin login or a
      // contractor still needs a staff record, but must not print on the
      // sheet that gets typed into payroll. Distinct from Deactivate, which
      // says they no longer work here at all.
      const payrollFlag = el("button", {
        class: `small ${e.in_payroll ? "ghost" : ""}`, type: "button",
        title: e.in_payroll
          ? "On payroll — appears on the payroll entry sheet"
          : "Not a payroll employee — kept off the payroll entry sheet",
      }, e.in_payroll ? "on payroll" : "not on payroll");
      payrollFlag.addEventListener("click", async () => {
        try {
          await api(`/api/employees/${e.id}`, { method: "PATCH",
            body: { in_payroll: !e.in_payroll } });
          toast(`${e.display_name} ${e.in_payroll ? "removed from" : "added to"} payroll`);
          route();
        } catch (err) { toast(err.message, true); }   // never fail silently
      });
      // Contract labour that has since been taken on as an employee: clearing
      // the flag is the documented move and had no control at all, so the
      // button simply refused and said nothing.
      const toPayroll = e.is_contractor
        ? el("button", { class: "small", type: "button",
                         title: "Clear the contract flag and put them on the payroll sheet" },
             "Move to payroll")
        : null;
      if (toPayroll) {
        toPayroll.addEventListener("click", async () => {
          try {
            await api(`/api/employees/${e.id}`, { method: "PATCH",
              body: { is_contractor: false, in_payroll: true } });
            toast(`${e.display_name} moved to payroll — now link their Square `
                  + "account in Setup", false);
            route();
          } catch (err) { toast(err.message, true); }
        });
      }
      const activeBtn = el("button", { class: "ghost small" }, e.active ? "Deactivate" : "Activate");
      activeBtn.addEventListener("click", async () => {
        await api(`/api/employees/${e.id}`, { method: "PATCH", body: { active: !e.active } });
        route();
      });
      card.append(el("div", { class: "staffrow" },
        el("span", { class: "name", style: e.active ? "" : "opacity:.4" },
          e.display_name,
          e.square_team_member_id
            ? el("span", { class: "src square", title: e.square_team_member_id }, "Square")
            : null,
          e.is_contractor
            ? el("span", { class: "src manual",
                           title: `Contract labour${e.hourly_rate_cents ? " · " + fmt(e.hourly_rate_cents) + "/h" : ""}`
                                  + (e.w9_received ? " · W-9 on file" : " · NO W-9 on file") },
                 e.w9_received ? "contract" : "contract · no W-9")
            : (e.in_payroll ? null : el("span", { class: "src manual" }, "no payroll"))),
        el("div", { class: "row" }, ...(poolFlag ? [poolFlag] : []),
          ...(toPayroll ? [toPayroll] : []),
          payrollFlag, roleSel, activeBtn)));
    }
    view.append(card);
  }

  const name = el("input", { placeholder: "Name" });
  const role = el("select", {},
    ...roleOptions.map((r) =>
      el("option", { value: r }, r === "EXCLUDED" ? "EXCLUDED (manager/owner)" : r)));
  const addBtn = el("button", {}, "Add");
  // Contract labour: someone who works shifts and shares the pool but has no
  // Square account and is paid directly against a W-9. Their hours are typed
  // on the day screen, and the app tracks the $600 calendar-year total.
  const contractBox = el("input", { type: "checkbox" });
  const rateInput = el("input", { inputmode: "decimal", placeholder: "0.00",
                                  style: "width:110px" });
  const w9Box = el("input", { type: "checkbox" });
  const contractFields = el("div", { hidden: "" },
    el("label", {}, "Hourly rate paid directly"),
    el("div", { class: "money" }, el("span", { class: "cur" }, "$"), rateInput),
    el("label", { class: "row", style: "gap:10px;align-items:center;margin-top:8px" },
      el("span", { style: "flex:none;display:flex" }, w9Box),
      el("span", { style: "flex:1" }, "W-9 on file")));
  contractBox.addEventListener("change", () => {
    contractFields.hidden = !contractBox.checked;
  });
  addBtn.addEventListener("click", async () => {
    if (!name.value.trim()) return;
    const body = { display_name: name.value.trim(), pool_role: role.value };
    if (contractBox.checked) {
      body.is_contractor = true;
      body.hourly_rate_cents = centsFromInput(rateInput);
      body.w9_received = w9Box.checked;
    }
    try {
      await api("/api/employees", { method: "POST", body });
      toast("Added");
      route();
    } catch (e) { toast(e.message, true); }
  });
  view.append(el("div", { class: "card" },
    el("h2", {}, "Add employee"),
    el("label", {}, "Name"), name,
    el("label", {}, "Pool role"), role,
    el("label", { class: "row", style: "gap:10px;align-items:center;margin-top:10px" },
      el("span", { style: "flex:none;display:flex" }, contractBox),
      el("span", { style: "flex:1" }, "Contract labour — no Square account, paid directly")),
    contractFields,
    el("div", { style: "margin-top:12px" }, addBtn),
    el("div", { class: "note" }, "EXCLUDED staff are hard-blocked from every pool (WA law). Days that reference them will refuse to compute."),
    el("div", { class: "note" }, "Contract labour shares the tip pool like anyone else, but never appears on the payroll entry sheet. When you move someone onto payroll, link their Square account and clear the contract flag — the same record keeps every night they worked."),
    el("div", { class: "note" }, "The pool role decides where their share comes from. FOH shares the hourly pool, weighted by the hours you type; BOH shares the kitchen split evenly per head, so their hours are recorded for pay only. Someone working the host station is FOH — mark the Door toggle on the night, which halves their tip credit per hour.")));
}

/* ---------- settings / setup (admin, M3) ---------- */

const mm2hhmm = (m) =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const hhmm2mm = (s) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

async function renderSettings() {
  if (ME.role !== "admin") { location.hash = "#/day"; return; }
  const [s, employees] = await Promise.all([api("/api/settings"), api("/api/employees")]);
  const isLF = ME.venue.tip_model === "PERCENT_TIPOUT";
  view.append(el("h1", {}, `Setup — ${ME.venue.name}`));

  /* --- connection --- */
  view.append(el("div", { class: "card" },
    el("h2", {}, "Square connection"),
    el("div", {}, s.square.configured
      ? `Connected (${s.square.env}, ${s.square.location_ids.length > 1 ? "locations" : "location"} ${s.square.location_ids.join(", ")}) — all locations pool together`
      : "Not configured — set SQUARE_ACCESS_TOKEN and SQUARE_LOCATION_ID in .env and restart."),
    el("div", { class: "note" }, s.square.configured
      ? (s.square.nightly_sync
          ? `Nightly auto-sync pulls the prior day at ${s.square.nightly_sync_hour}:00.`
          : "Nightly auto-sync is off (NIGHTLY_SYNC=0).")
      : "")));

  /* --- categories (collapsible; opens itself when mapping needs attention) --- */
  const catIdsAll = Object.keys(s.category_map);
  const unmappedCount = catIdsAll.filter((cid) => s.category_map[cid].group === null).length;
  const catCard = el("details", { class: "card", ...(unmappedCount ? { open: "" } : {}) },
    el("summary", {},
      el("h2", {}, "Category mapping",
        unmappedCount
          ? el("span", { class: "src blocked" }, `${unmappedCount} unmapped`)
          : el("span", { class: "src manual" }, `${catIdsAll.length}`))));
  const syncCatBtn = el("button", { class: "ghost small" }, "⟳ Sync categories from Square");
  syncCatBtn.addEventListener("click", async () => {
    try {
      const out = await api("/api/square/sync-catalog", { method: "POST" });
      // menu sections are dropped on sight; say so, or the count appears to fall
      toast(`${out.total} categories, ${out.unmapped} unmapped`
            + (out.removed ? `, ${out.removed} POS menu section(s) dropped` : ""));
      route();
    } catch (e) { toast(e.message, true); }
  });
  catCard.append(el("div", { style: "margin-bottom:8px" }, syncCatBtn));
  const catIds = Object.keys(s.category_map).sort(
    (a, b) => s.category_map[a].name.localeCompare(s.category_map[b].name));
  if (!catIds.length) {
    catCard.append(el("div", { class: "note" }, "No categories yet — sync from Square."));
  }
  for (const cid of catIds) {
    const entry = s.category_map[cid];
    const sel = el("select", { style: "width:auto" },
      el("option", { value: "" }, "— unmapped —"),
      ...s.category_groups.map((g) =>
        el("option", { value: g, ...(entry.group === g ? { selected: "" } : {}) }, g)));
    sel.addEventListener("change", async () => {
      s.category_map[cid] = { ...entry, group: sel.value || null };
      try {
        await api("/api/settings", { method: "PUT", body: { category_map: s.category_map } });
        toast(`${entry.name} → ${sel.value || "unmapped"}`);
      } catch (e) { toast(e.message, true); }
    });
    catCard.append(el("div", { class: "staffrow" },
      el("span", { class: "name" }, entry.name,
        entry.group === null ? el("span", { class: "src blocked" }, "unmapped") : null),
      sel));
  }
  if (!isLF) view.append(catCard);  // no food-sales carve-out in PERCENT_TIPOUT

  /* --- LF tip-out percentages (PERCENT_TIPOUT venues only) --- */
  if (isLF) {
    const pctCard = el("div", { class: "card" },
      el("h2", {}, "Tip-out percentages"),
      el("div", { class: "note" },
        "Of each server's OWN tips. Must sum to exactly 100. Pools split evenly among who worked (owner ruling)."));
    const pctEls = {};
    for (const key of ["server", "busser", "host", "boh"]) {
      const input = el("input", { inputmode: "decimal", value: s.lf_percentages[key],
                                  style: "width:86px;text-align:right" });
      pctEls[key] = input;
      pctCard.append(el("div", { class: "staffrow" },
        el("span", { class: "name" }, key === "boh" ? "Kitchen" :
          key[0].toUpperCase() + key.slice(1) + (key === "server" ? " keeps" : " pool")),
        el("div", { class: "row" }, input, el("span", { class: "hint" }, "%"))));
    }
    const saveBtn = el("button", { class: "small" }, "Save percentages");
    saveBtn.addEventListener("click", async () => {
      const body = Object.fromEntries(
        Object.entries(pctEls).map(([k, i]) => [k, i.value.trim()]));
      try {
        await api("/api/settings", { method: "PUT", body: { lf_percentages: body } });
        toast("Percentages saved");
      } catch (e) { toast(e.message, true); }
    });
    pctCard.append(el("div", { style: "margin-top:10px" }, saveBtn));
    view.append(pctCard);

    const thrInput = el("input", { type: "number", min: "0", max: "20",
      inputmode: "numeric", value: s.lf_no_host_min_bussers,
      style: "width:80px;text-align:right" });
    thrInput.addEventListener("blur", async () => {
      const n = parseInt(thrInput.value, 10);
      if (!Number.isFinite(n) || n < 0) { toast("enter a number", true); return; }
      try {
        await api("/api/settings", { method: "PUT",
          body: { lf_no_host_min_bussers: n } });
        toast("No-host flag threshold saved");
      } catch (e) { toast(e.message, true); }
    });
    view.append(el("div", { class: "card" },
      el("h2", {}, "No-host day flag"),
      el("div", { class: "row" },
        el("span", { class: "hint", style: "flex:1" },
          "Flag a no-host day only when fewer than this many bussers worked (the 10%-to-bussers re-split always applies; 0 = never flag):"),
        thrInput)));
  } else if (ME.venue.tip_model === "POINTS_HOURS") {
    /* --- POINTS_HOURS: card fee + pool split --- */
    const mk = (key, value, label, hint) => {
      const inp = el("input", { type: "text", inputmode: "decimal", value,
        style: "width:90px;text-align:right" });
      inp.addEventListener("blur", async () => {
        const v = inp.value.trim();
        const n = parseFloat(v);
        if (!Number.isFinite(n) || n < 0 || n > 100) {
          toast("enter a percentage between 0 and 100", true); return;
        }
        try {
          await api("/api/settings", { method: "PUT", body: { [key]: v } });
          toast(`${label} saved`);
        } catch (e) { toast(e.message, true); }
      });
      return el("div", { class: "card" }, el("h2", {}, label),
        el("div", { class: "row" },
          el("span", { class: "hint", style: "flex:1" }, hint), inp,
          el("span", { class: "unit" }, "%")));
    };
    view.append(mk("poq_card_fee_pct", s.poq_card_fee_pct ?? "0",
      "Card processing fee",
      "Withheld from CREDIT card tips before anything is pooled, so every "
      + "share is of money the venue actually received. Cash tips are never "
      + "reduced. Set 0 for no deduction. Finalized days keep the rate they "
      + "were locked with."));
    view.append(mk("poq_foh_pct", s.poq_foh_pct ?? "80",
      "Front-of-house share",
      "Percent of pooled tips to FOH; the kitchen takes the exact remainder."));

    /* Which Square logon marks a private event. Poquitos rings contracted
       events under a shared "Event Host" pin, and that is the only thing that
       tells an event apart from an ordinary large party — private-dining-room
       tickets carry the same 20% charge but are NOT events (owner 2026-08-28).
       Without this, an event's service charge is paid to the daily pool. */
    (async () => {
      const emps = await api("/api/employees");
      const linked = emps.filter((e) => (e.square_team_member_ids || []).length);
      const sel = el("select", { style: "width:auto" },
        el("option", { value: "" }, "— none: enter events by hand —"));
      for (const e of linked) {
        for (const tmid of e.square_team_member_ids) {
          sel.append(el("option", { value: tmid,
            ...((s.poq_event_logon_tmid || "") === tmid ? { selected: "" } : {}) },
            e.display_name));
        }
      }
      sel.addEventListener("change", async () => {
        try {
          await api("/api/settings", { method: "PUT",
            body: { poq_event_logon_tmid: sel.value } });
          toast("Event logon saved");
        } catch (e) { toast(e.message, true); }
      });
      const markInput = el("input", {
        value: (s.poq_event_charge_markers || []).join(", ") });
      const markSave = el("button", { class: "small" }, "Save");
      markSave.addEventListener("click", async () => {
        const names = markInput.value.split(",").map((x) => x.trim()).filter(Boolean);
        try {
          await api("/api/settings", { method: "PUT",
            body: { poq_event_charge_markers: names } });
          toast("Saved");
        } catch (e) { toast(e.message, true); }
      });
      view.append(el("div", { class: "card" }, el("h2", {}, "Private event logon"),
        el("div", { class: "row" },
          el("span", { class: "hint", style: "flex:1" },
            "The Square account events are rung under. Its orders become the "
            + "event pool instead of the day's auto-gratuity, and its own "
            + "timecards are ignored — a shared pin is a till, not a person."),
          sel),
        el("label", { style: "margin-top:10px" },
          "If nothing was rung under it, treat as the event any ticket with a charge named (comma separated)"),
        el("div", { class: "row" }, markInput, markSave),
        el("div", { class: "hint" },
          "Only when someone also clocked in on an event job — a ticket with "
          + "an event fee and nobody on an event job stays a regular day.")));
    })();

    /* overtime is REPORTING ONLY — it never moves a tip payout. These two
       must mirror the venue's point-of-sale labor settings or the period
       report will not reconcile against it. */
    const wkSel = el("select", { style: "width:auto" },
      ...[["SUN", "Sunday"], ["MON", "Monday"], ["TUE", "Tuesday"],
          ["WED", "Wednesday"], ["THU", "Thursday"], ["FRI", "Friday"],
          ["SAT", "Saturday"]].map(([v, label]) =>
        el("option", { value: v,
          ...((s.poq_workweek_start ?? "SUN") === v ? { selected: "" } : {}) },
          label)));
    wkSel.addEventListener("change", async () => {
      try {
        await api("/api/settings", { method: "PUT",
          body: { poq_workweek_start: wkSel.value } });
        toast("Workweek start saved");
      } catch (e) { toast(e.message, true); }
    });
    const otInput = el("input", { type: "text", inputmode: "decimal",
      value: s.poq_overtime_after ?? "40", style: "width:80px;text-align:right" });
    otInput.addEventListener("blur", async () => {
      const n = parseFloat(otInput.value.trim());
      if (!Number.isFinite(n) || n <= 0) { toast("enter a number of hours", true); return; }
      try {
        await api("/api/settings", { method: "PUT",
          body: { poq_overtime_after: otInput.value.trim() } });
        toast("Overtime threshold saved");
      } catch (e) { toast(e.message, true); }
    });
    view.append(el("div", { class: "card" },
      el("h2", {}, "Overtime (reporting only)"),
      el("div", { class: "note" },
        "Used only to reconcile the period report against your point-of-sale's "
        + "labor figures — overtime never changes a tip payout. Match these to "
        + "the venue's payroll settings. Washington is weekly overtime only."),
      el("div", { class: "row" },
        el("span", { class: "hint", style: "flex:1" }, "Workweek starts on"), wkSel),
      el("div", { class: "row" },
        el("span", { class: "hint", style: "flex:1" }, "Overtime after"), otInput,
        el("span", { class: "unit" }, "h/week"))));

    /* --- POINTS_HOURS: what each Square job is worth -------------------
       Same rule as Tavern Law: the job chosen at clock-in sets the points,
       and a job seen on a timecard but missing here blocks the day. */
    const poqRoles = s.poq_roles || {};
    const poqJobs = { ...(s.poq_job_roles || {}) };
    const SIDE_LABEL = { FOH: "front", BOH: "kitchen", EVENT: "event only",
                         EXCLUDED: "earns nothing" };
    const roleLabel = (key) => {
      const r = poqRoles[key];
      const name = key.toLowerCase().replace(/_/g, " ");
      const cap = name.charAt(0).toUpperCase() + name.slice(1);
      if (!r) return cap;
      return r.side === "EXCLUDED" ? `${cap} — earns nothing`
        : `${cap} — ${SIDE_LABEL[r.side] || r.side}, ${r.points} pt`;
    };
    const roleKeys = Object.keys(poqRoles).sort((a, b) =>
      roleLabel(a).localeCompare(roleLabel(b)));
    const roleSelect = (current) => {
      const sel = el("select", { style: "width:auto" });
      if (!current) sel.append(el("option", { value: "", selected: "" }, "Choose a role…"));
      for (const k of roleKeys) {
        sel.append(el("option", { value: k,
          ...(current === k ? { selected: "" } : {}) }, roleLabel(k)));
      }
      return sel;
    };
    const savePoqJobs = () => api("/api/settings", { method: "PUT",
      body: { poq_job_roles: poqJobs } });
    const poqJobRows = el("div", { class: "maprows" });
    function poqJobRow(title) {
      const sel = roleSelect(poqJobs[title]);
      sel.addEventListener("change", async () => {
        const was = poqJobs[title];
        poqJobs[title] = sel.value;
        try {
          await savePoqJobs();
          toast(`${title} → ${roleLabel(sel.value)}`);
        } catch (e) {
          poqJobs[title] = was; sel.value = was; toast(e.message, true);
        }
      });
      return el("div", { class: "row" },
        el("span", { class: "hint", style: "flex:1" }, title), sel);
    }
    for (const title of Object.keys(poqJobs).sort()) poqJobRows.append(poqJobRow(title));
    const newPoqJob = el("input", { type: "text",
      placeholder: "Job title, exactly as Square spells it" });
    const newPoqRole = roleSelect("");
    const addPoqJob = el("button", { class: "ghost", type: "button" }, "Add job");
    addPoqJob.addEventListener("click", async () => {
      const title = newPoqJob.value.trim();
      if (!title) { toast("type the job title", true); return; }
      if (title in poqJobs) { toast("that job is already listed", true); return; }
      // no default role: a guessed role is a guessed rate
      if (!newPoqRole.value) { toast("choose what this job is worth", true); return; }
      poqJobs[title] = newPoqRole.value;
      try { await savePoqJobs(); }
      catch (e) { delete poqJobs[title]; toast(e.message, true); return; }
      toast(`${title} → ${roleLabel(newPoqRole.value)} — pull the day again`);
      newPoqJob.value = ""; newPoqRole.value = "";
      poqJobRows.append(poqJobRow(title));
    });
    view.append(el("div", { class: "card" },
      el("h2", {}, "What each Square job is worth"),
      el("div", { class: "note" },
        "Read off every timecard's job — the job chosen at clock-in sets the "
        + "points, not the person. A job that turns up on a timecard but is "
        + "missing from this list blocks the day rather than being guessed at. "
        + "After adding one, pull the blocked day again."),
      poqJobRows,
      el("div", { class: "row" }, newPoqJob, newPoqRole, addPoqJob)));
  } else {
    /* --- POOL_HOURS: host/door tip credit per hour --- */
    const doorInput = el("input", { type: "text", inputmode: "decimal",
      value: s.tl_door_weight ?? "0.5", style: "width:80px;text-align:right" });
    doorInput.addEventListener("blur", async () => {
      const v = doorInput.value.trim();
      const n = parseFloat(v);
      if (!Number.isFinite(n) || n < 0 || n > 1) {
        toast("enter a number between 0 and 1", true); return;
      }
      try {
        await api("/api/settings", { method: "PUT", body: { tl_door_weight: v } });
        toast("Door tip credit saved");
      } catch (e) { toast(e.message, true); }
    });
    view.append(el("div", { class: "card" },
      el("h2", {}, "Host / door tip credit"),
      el("div", { class: "row" },
        el("span", { class: "hint", style: "flex:1" },
          "Tip credit per hour for a host/door shift. Applied automatically to any shift clocked in under a job mapped to Host/door below, and available as a per-person override on the Daily screen. 0.5 = half credit; 1 = no reduction. Applies to tips and auto-gratuity. Finalized days keep the rate they were locked with."),
        doorInput)));

    /* --- POOL_HOURS: what each Square job is worth ---------------------
       The SHIFT decides the pool role, not the person: staff hold two jobs
       (a bartender who also manages, a server who also hosts) and the job
       chosen at clock-in is the one that counts. A job seen on a timecard
       but missing here blocks the day rather than being guessed at. */
    const jobRoles = { ...(s.tl_job_roles || {}) };
    const ROLE_LABEL = { FOH: "Front of house", DOOR: "Host / door (half credit)",
                         BOH: "Kitchen", EXCLUDED: "Not in the pool" };
    const jobCard = el("div", { class: "card" },
      el("h2", {}, "What each Square job is worth"),
      el("div", { class: "note" },
        "Read off every timecard's job. Square marks nearly every job "
        + "\u201ctip eligible\u201d, including Owner \u2014 that flag is ignored here. "
        + "A job that turns up on a timecard but is missing from this list "
        + "blocks the day rather than being guessed at."));
    const jobRows = el("div", { class: "maprows" });
    function jobRow(title) {
      const sel = el("select");
      for (const [val, label] of Object.entries(ROLE_LABEL)) {
        sel.append(el("option", { value: val,
          ...(jobRoles[title] === val ? { selected: "" } : {}) }, label));
      }
      sel.addEventListener("change", async () => {
        const was = jobRoles[title];
        jobRoles[title] = sel.value;
        try {
          await api("/api/settings", { method: "PUT", body: { tl_job_roles: jobRoles } });
          toast(`${title} \u2192 ${ROLE_LABEL[sel.value]}`);
        } catch (e) {
          jobRoles[title] = was; sel.value = was; toast(e.message, true);
        }
      });
      return el("div", { class: "row" },
        el("span", { class: "hint", style: "flex:1" }, title), sel);
    }
    for (const title of Object.keys(jobRoles).sort()) jobRows.append(jobRow(title));
    const newJob = el("input", { type: "text", placeholder: "Job title, exactly as Square spells it" });
    const addJob = el("button", { class: "ghost", type: "button" }, "Add job");
    addJob.addEventListener("click", async () => {
      const title = newJob.value.trim();
      if (!title) return;
      if (title in jobRoles) { toast("that job is already listed", true); return; }
      jobRoles[title] = "FOH";
      try {
        await api("/api/settings", { method: "PUT", body: { tl_job_roles: jobRoles } });
      } catch (e) { delete jobRoles[title]; toast(e.message, true); return; }
      newJob.value = "";
      jobRows.append(jobRow(title));
    });
    jobCard.append(jobRows, el("div", { class: "row" }, newJob, addJob));
    view.append(jobCard);
  }

  /* --- this user's own preferences (never anyone else's) --- */
  const skipBox = el("input", { type: "checkbox",
    ...(ME?.prefs?.skip_confirmations ? { checked: "" } : {}) });
  skipBox.addEventListener("change", async () => {
    try {
      const prefs = await api("/api/me/prefs", { method: "PUT",
        body: { skip_confirmations: skipBox.checked } });
      ME.prefs = prefs;
      toast(prefs.skip_confirmations ? "Prompts off" : "Prompts on");
    } catch (e) {
      skipBox.checked = !skipBox.checked;
      toast(e.message, true);
    }
  });
  view.append(el("div", { class: "card" },
    el("h2", {}, "Your preferences"),
    el("div", { class: "note" },
      "Yours alone — everyone else keeps their own setting."),
    el("label", { class: "row", style: "gap:10px;align-items:center" },
      el("span", { style: "flex:none;display:flex" }, skipBox),
      el("span", { style: "flex:1" },
        "Skip the confirm prompts on finalize and reopen")),
    el("div", { class: "note" },
      "Neither action destroys anything: reopening keeps every snapshot, and "
      + "finalizing again writes a new version rather than replacing one. "
      + "Worth leaving on if you close one night at a time.")));

  /* --- gratuity service charge --- */
  const gc = s.gratuity_service_charge.name_contains;
  const gratInput = el("input", {
    value: Array.isArray(gc) ? gc.join(", ") : (gc || "") });
  const gratSave = el("button", { class: "small" }, "Save");
  gratSave.addEventListener("click", async () => {
    try {
      await api("/api/settings", { method: "PUT", body: {
        gratuity_service_charge: { catalog_object_id: null,
                                   name_contains: gratInput.value.trim() } } });
      toast("Saved");
    } catch (e) { toast(e.message, true); }
  });
  view.append(el("div", { class: "card" },
    el("h2", {}, "Auto-gratuity service charge"),
    el("div", { class: "note" }, "Square catalog gratuity charges (type AUTO_GRATUITY) are detected automatically, pre-tax. The name match below additionally catches custom/ad-hoc charges."),
    el("label", {}, "Also match service charges whose name contains (comma separated)"),
    el("div", { class: "row" }, gratInput, gratSave),
    el("div", { class: "note" }, "Matched charges are pulled as the auto-gratuity pool (reported as wages, separate from tips). List every name the venue uses \u2014 Tavern Law rings some nights as a catalog gratuity and others as a custom charge called \u201cService Charge\u201d. Anything that matches nothing is reported on the day rather than dropped.")));

  /* --- house service charges: the exclusion that outranks everything ---
     A charge named here is never staff money, whatever type Square gives it.
     It has to outrank the AUTO_GRATUITY test above, because that type is set
     by whoever created the charge in the dashboard — Poquitos's 3% event
     administrative fee would otherwise be pooled on a mis-ticked box. */
  const houseInput = el("input", {
    value: (s.house_service_charges || []).join(", ") });
  const houseSave = el("button", { class: "small" }, "Save");
  houseSave.addEventListener("click", async () => {
    const names = houseInput.value.split(",").map((x) => x.trim()).filter(Boolean);
    try {
      await api("/api/settings", { method: "PUT",
        body: { house_service_charges: names } });
      toast("Saved");
    } catch (e) { toast(e.message, true); }
  });
  view.append(el("div", { class: "card" },
    el("h2", {}, "House service charges — never pooled"),
    el("div", { class: "note" },
      "Charges the house keeps for its own account. Checked before anything "
      + "else, so a charge named here stays out of every pool even if Square "
      + "marks it as gratuity. Poquitos's 3% event administrative fee belongs "
      + "to the manager who organised the event, not the staff."),
    el("label", {}, "Never pool charges whose name contains (comma separated)"),
    el("div", { class: "row" }, houseInput, houseSave),
    el("div", { class: "note" },
      "Held-out charges are still reported on the day, so money is never "
      + "dropped without saying so.")));

  /* --- tippable windows --- */
  const winCard = el("div", { class: "card" },
    el("h2", {}, "Tippable window (open to public)"),
    el("div", { class: "note" }, "Hours outside this window never earn tip-pool shares. 24:00 = midnight (hard cutoff)."));
  for (let wd = 0; wd < 7; wd++) {
    const w = s.tippable_windows[String(wd)];
    const openIn = el("input", { value: mm2hhmm(w.open_minutes), style: "width:86px" });
    const closeIn = el("input", { value: mm2hhmm(w.close_minutes), style: "width:86px" });
    const save = async () => {
      const open = hhmm2mm(openIn.value), close = hhmm2mm(closeIn.value);
      if (open === null || close === null) { toast("Use HH:MM", true); return; }
      try {
        await api("/api/settings", { method: "PUT", body: {
          tippable_windows: { [String(wd)]: { open_minutes: open, close_minutes: close } } } });
        toast(`${WEEKDAYS[wd]} window saved`);
      } catch (e) { toast(e.message, true); }
    };
    openIn.addEventListener("blur", save);
    closeIn.addEventListener("blur", save);
    winCard.append(el("div", { class: "staffrow" },
      el("span", { class: "name" }, WEEKDAYS[wd]),
      el("div", { class: "row" }, openIn, el("span", { class: "hint" }, "to"), closeIn)));
  }
  view.append(winCard);

  /* --- venue timezone --- */
  const TZ_CHOICES = ["America/Los_Angeles", "America/Denver", "America/Phoenix",
                      "America/Chicago", "America/New_York", "Pacific/Honolulu",
                      "America/Anchorage"];
  const tzSel = el("select", {});
  const tzOpts = [...new Set([ME.venue.timezone, ...TZ_CHOICES])];
  for (const z of tzOpts) {
    tzSel.append(el("option", { value: z, ...(z === ME.venue.timezone ? { selected: "" } : {}) }, z));
  }
  const tzNow = el("span", { class: "hint" });
  const drawTzNow = () => {
    tzNow.textContent = `It is ${tzTime(new Date().toISOString())} there now`
      + (deviceTz() === ME.venue.timezone ? "" : `, and ${new Date().toLocaleTimeString(
          /* deviceClockOnPurpose: showing the traveller both clocks side by side */
          "en-US", { hour: "numeric", minute: "2-digit" })} on this device (${deviceTz()})`);
  };
  drawTzNow();
  tzSel.addEventListener("change", async () => {
    try {
      await api("/api/venue/timezone", { method: "PUT", body: { timezone: tzSel.value } });
      ME.venue.timezone = tzSel.value;
      drawTzNow();
      drawTravelNote();
      toast("Venue timezone saved — re-pull any day you want rebuilt on it");
    } catch (e) { tzSel.value = ME.venue.timezone; toast(e.message, true); }
  });
  view.append(el("div", { class: "card" },
    el("h2", {}, "Venue timezone"),
    el("div", { class: "row" }, tzSel, tzNow),
    el("div", { class: "note" },
      "Where the venue is — not where you are. Business days, tippable windows, "
      + "hours and every report are built in this zone on the server, so working "
      + "from another country never moves a figure. Square's own dashboards follow "
      + "your device instead, which is why their dates can disagree with ours while "
      + "you travel; this screen always shows venue time.")));

  /* --- business day boundary --- */
  const cutoffIn = el("input", { value: mm2hhmm(s.day_cutoff_minutes), style: "width:86px" });
  cutoffIn.addEventListener("blur", async () => {
    const m = hhmm2mm(cutoffIn.value);
    if (m === null || m > 360) { toast("Use HH:MM, up to 06:00", true); return; }
    try {
      await api("/api/settings", { method: "PUT", body: { day_cutoff_minutes: m } });
      toast("Day boundary saved — re-pull affected days");
    } catch (e) { toast(e.message, true); }
  });
  view.append(el("div", { class: "card" },
    el("h2", {}, "Business day ends at"),
    el("div", { class: "row" }, cutoffIn, el("span", { class: "hint" }, "after midnight (00:00 = midnight)")),
    el("div", { class: "note" },
      "Square pulls cover the service day up to this time — late check settlements after midnight stay on the prior day. This does NOT extend the tippable window, which still ends at midnight.")));

  /* --- warning muting --- */
  const WARNING_LABELS = {
    missing_clockout: "Missing clock-out — FOH hours skipped for that shift",
    all_cash_tips_zero: "Every declared cash tip is $0",
    uncataloged_line_items: "Custom-amount sales not counted as food",
  };
  const warnCard = el("div", { class: "card" },
    el("h2", {}, "Pull warnings"),
    el("div", { class: "note" },
      "Unchecked warnings stay hidden on the Daily screen. Blocking issues (unmapped categories or staff) can never be hidden."));
  const muted = new Set(s.muted_warnings || []);
  for (const [code, label] of Object.entries(WARNING_LABELS)) {
    const cb = el("input", { type: "checkbox", ...(muted.has(code) ? {} : { checked: "" }) });
    cb.addEventListener("change", async () => {
      cb.checked ? muted.delete(code) : muted.add(code);
      try {
        await api("/api/settings", { method: "PUT", body: { muted_warnings: [...muted] } });
        toast(cb.checked ? "Warning enabled" : "Warning hidden");
      } catch (e) { toast(e.message, true); }
    });
    warnCard.append(el("label", { class: "check" }, cb, label));
  }
  view.append(warnCard);

  /* --- paid hours: where the point-of-sale's reporting day begins --- */
  {
    const cur = Number(s.labor_day_start_minutes || 0);
    const sel = el("select", { style: "width:auto" },
      ...[0, 60, 120, 180, 240, 300, 360].map((m) => el("option",
        { value: String(m), ...(m === cur ? { selected: "" } : {}) },
        m === 0 ? "Midnight" : `${m / 60}:00 am`)));
    sel.addEventListener("change", async () => {
      try {
        await api("/api/settings", { method: "PUT",
          body: { labor_day_start_minutes: Number(sel.value) } });
        toast("Reporting day saved");
      } catch (e) { toast(e.message, true); }
    });
    view.append(el("div", { class: "card" },
      el("h2", {}, "Paid hours: reporting day"),
      el("div", { class: "note" },
        "Where the Square account's reporting day begins — shown on Square's "
        + "sales reports as e.g. \"Reporting day (3:00 am – 2:59 am)\". A shift "
        + "running past midnight but ending before this time counts entirely on "
        + "the day it started, which decides which pay period its hours land in. "
        + "Paid hours, overtime and wages only; the tip pool is unaffected."),
      el("div", { class: "row" },
        el("span", { class: "hint", style: "flex:1" }, "Reporting day starts at"), sel)));
  }

  /* --- team linking (collapsible; opens itself when links are missing) --- */
  const linkedTmidsPre = new Set(employees.flatMap((e) => e.square_team_member_ids || []));
  const teamAll = s.square_team_cache || [];
  const unlinkedCount = teamAll.filter((tm) => !linkedTmidsPre.has(tm.id)).length;
  const teamCard = el("details", { class: "card", ...(unlinkedCount ? { open: "" } : {}) },
    el("summary", {},
      el("h2", {}, "Square team members",
        unlinkedCount
          ? el("span", { class: "src blocked" }, `${unlinkedCount} unlinked`)
          : el("span", { class: "src manual" }, `${teamAll.length}`))));
  const syncTeamBtn = el("button", { class: "ghost small" }, "⟳ Sync team from Square");
  syncTeamBtn.addEventListener("click", async () => {
    try {
      const out = await api("/api/square/sync-team", { method: "POST" });
      const bits = [`${out.team.length} team members`,
                    `${out.unlinked.length} unlinked`];
      if ((out.deactivated || []).length) {
        bits.push(`${out.deactivated.length} deactivated (left in Square)`);
      }
      toast(bits.join(", "));
      // Active in Square but switched off here — possibly deliberate, so it
      // is reported and never undone automatically.
      if ((out.active_in_square || []).length) {
        toast(`Active in Square but inactive here: ${out.active_in_square.join(", ")}`);
      }
      route();
    } catch (e) { toast(e.message, true); }
  });
  teamCard.append(el("div", { style: "margin-bottom:8px" }, syncTeamBtn));
  const linkedTmids = new Set(employees.flatMap((e) => e.square_team_member_ids || []));
  // a person can hold several Square accounts — every active employee is linkable
  const linkableEmps = employees.filter((e) => e.active);
  const team = s.square_team_cache || [];
  if (!team.length) {
    teamCard.append(el("div", { class: "note" }, "No team cache yet — sync from Square."));
  }
  for (const tm of team) {
    if (linkedTmids.has(tm.id)) {
      const emp = employees.find((e) => (e.square_team_member_ids || []).includes(tm.id));
      teamCard.append(el("div", { class: "staffrow" },
        el("span", { class: "name" }, tm.name),
        el("span", { class: "src square" }, `→ ${emp.display_name}`)));
      continue;
    }
    const venueRoles = isLF
      ? ["SERVER", "BUSSER", "HOST", "BOH", "EXCLUDED"]
      : ["FOH", "BOH", "EXCLUDED"];
    const sel = el("select", { style: "width:auto" },
      el("option", { value: "" }, "link to…"),
      ...linkableEmps.map((e2) => el("option", { value: e2.id },
        (e2.square_team_member_ids || []).length
          ? `${e2.display_name} (add 2nd account)` : e2.display_name)),
      ...venueRoles.map((r) => el("option", { value: `new:${r}` }, `＋ create as ${r}`)));
    sel.addEventListener("change", async () => {
      if (!sel.value) return;
      try {
        if (sel.value.startsWith("new:")) {
          await api("/api/employees", { method: "POST", body: {
            display_name: tm.name, pool_role: sel.value.slice(4),
            square_team_member_id: tm.id } });
        } else {
          await api(`/api/employees/${sel.value}`, { method: "PATCH", body: {
            square_team_member_id: tm.id } });
        }
        toast(`${tm.name} linked`);
        route();
      } catch (e) { toast(e.message, true); }
    });
    teamCard.append(el("div", { class: "staffrow" },
      el("span", { class: "name" }, tm.name,
        el("span", { class: "src blocked" }, "unlinked")),
      sel));
  }
  view.append(teamCard);
}

/* ---------- boot ---------- */
route();
