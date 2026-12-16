# Tavern Law Tip Pool App — Project Brief for Codex

> Paste this file into a new repo as `AGENTS.md` (or feed it to Codex as the project prompt).
> It fully specifies the business logic, Square integration, and acceptance criteria.

## 0. Current implementation status / handoff notes (updated 2026-07-07)

This repo is no longer a greenfield M1/M2 build. It is a release-candidate app
with:

- **M1/M2/M3 built:** core engine, manual-entry app, CSV export, Square sync,
  category/team mapping, override preservation, snapshots, and nightly sync.
- **M5 built:** multi-venue support for Tavern Law (+ Needle & Thread as one
  venue) and La Fontana Siciliana (`PERCENT_TIPOUT` model).
- **RBAC now enforced:** schema version is `7`; `user.super_admin` exists;
  `user_venue_access` is enforced. Super Admin sees all venues and manages
  users/passwords. Non-super users only see/edit assigned venues. The first
  existing admin is promoted to Super Admin during migration v7 so the owner
  is not locked out.
- **Admin UI:** `#/users` lets Super Admin create users, reset passwords,
  enable/disable accounts, assign venue access, and grant Super Admin. Existing
  users render as collapsed cards by default with a dropdown handle; keep this
  compact pattern as users are added.
- **Audit UI:** `#/audit` shows audit log entries; venue admins see their
  venue, Super Admin can toggle all venues. Long detail payloads are
  pretty-printed and word-wrapped, with a stacked layout on small screens.
  API: `GET /api/audit-log`.
- **Frontend:** no-build vanilla JS in `static/app.js`; do not introduce a
  build step casually. The Daily screen is the stepper only — the classic
  `#/day-classic` fallback was retired 2026-07-07 (owner). Do not reintroduce it.
- **Print views (2026-07-07):** `#/print-summary/{anchor}` (signable period
  report, both venues — closes the M4 PDF summary via browser print-to-PDF)
  and `#/print-4070/{anchor}` (IRS Form 4070 facsimile per employee, LF
  monthly only; data from `GET /api/periods/{anchor}/form4070`). SSN/address
  intentionally never stored — blank for hand-fill. Gratuity excluded from
  the 4070 (wages, not tips). Buttons live on the Export screen.
- **Container runtime (2026-07-07):** owner decision: Docker Compose is now
  the normal local runtime. Use the active clone at
  `/Users/saulocruz/Projects/TipPool`, not the stale iCloud working copy.
  Docker support is one app container plus one persistent SQLite volume. Files:
  `Dockerfile`, `.dockerignore`, `docker-compose.yml`; health endpoint:
  `GET /healthz` opens SQLite and returns schema version. Compose uses named
  volume `tippool-data` and forces `NIGHTLY_SYNC=0`; manual Square pulls still
  work, but nightly auto-pull should only be enabled after backup/monitoring is
  confirmed.
  Imported SQLite backups may arrive in the volume as `root`; repair with
  `chown -R app:app /data && chmod 700 /data && chmod 600 /data/tippool.sqlite3`
  before startup or SQLite will fail with "unable to open database file".
  Run exactly one app container per SQLite volume; do not scale replicas while
  the in-process nightly sync loop exists.
- **Host/door half credit (2026-07-29):** POOL_HOURS role weighting is now
  LIVE. Day inputs carry `door_worked: [employee_id]` (per day, not a fixed
  role — staff work dual roles); `compute_outputs` turns it into
  `foh_role_weights` at `tl_door_weight` (default 0.5) and the engine applies
  weighted hours to the tip pool AND auto-gratuity. Outputs gained
  `door_weight`, per-person `door`/`weighted_hours`, and
  `totals.total_weighted_hours`; the CSV gained a "Credited Hours" column.
  NOTE `tips_per_hour` is now the rate per WEIGHTED hour (was raw hours — that
  reported a rate nobody was paid once a weight existed). Engine 1.2.0.
- **Hours round UP to 0.05 (2026-07-29):** `rounding_increment` is now "0.05"
  and `engine.round_hours_up` rounds with ROUND_CEILING, never to nearest
  (0.78 -> 0.80). Applied in `clip_timecard` for Square pulls AND in
  `put_day` for hand-typed hours, so both paths store identical values; the
  day screen mirrors the rule via `computed.hours_increment`. Supersedes the
  2026-07-05 exact-minutes ruling — do not restore 0.01/half-up.
- **Pulls never 500 on one bad punch (2026-07-29):** a timecard whose
  clock-out is not after its clock-in (same-minute double punch, or a
  backwards manual edit in Square) used to reach `clip_timecard` and raise,
  failing the whole day's pull with a bare "Internal Server Error" (real case:
  2026-07-25). Both extractors now report it as the `invalid_timecard` warning
  (0 hours credited, declared cash still collected) instead of raising; the LF
  path would previously have gone further and subtracted NEGATIVE hours. The
  pull endpoint also wraps unexpected exceptions into a 500 that names the
  date and the actual error, and logs the traceback.
- **M6 Poquitos LIVE (2026-08-14):** third venue, third tip model
  `POINTS_HOURS` — 80/20 FOH/BOH split, points x hours per role, role read
  from each timecard's Square job (`wage.title`). Engine, venue row and
  credentials, compute dispatch, day screen, period screen and exports are all
  DONE and running on real payroll; spec in `docs/M6-poquitos.md`. The event
  sub-model is built (`compute_event_points_hours`) but three minor event rules
  remain open in that doc — do not invent them. Still to do: the job-title ->
  role map lives in settings (`poq_job_roles`) with no Setup screen, so a new
  Square job title blocks the day until someone edits the setting; and no
  `Event Bartender` job exists in Square, so the bartender on duty is drafted
  into the event pool for the hours overlapping the event window and stays in
  the daily pool for the rest (owner 2026-08-28).
- **Tests:** `make test` / `.venv/bin/python -m pytest -q`. Everything must
  pass before you commit; do not record the count here, it only goes stale.
- **Live-data safety:** before schema/auth/data-handling work, run
  `make backup`. Recent rollback backups were created in `data/backups/`.
  Do not mutate `data/tippool.sqlite3` casually.
- **GitHub safety:** `.gitignore` intentionally excludes `.env*` except
  `.env.example`, live SQLite data/backups, `.claude/`, `.codex/`, caches,
  logs, and archive bundles. Before pushing, inspect the staged files and run a
  secret scan; never commit venue data or real Square/admin credentials.
- **License (2026-07-07):** Elastic License 2.0 (`LICENSE`, owner decision) —
  free use/copy/modify/self-host with notices preserved; providing the software
  as a hosted/managed service or commercial offering is reserved to the owner
  (keeps a future monetization path). Never remove or weaken the license or
  copyright notices.
- **Version control workflow:** this repo lives at
  `https://github.com/SauloCruz/TipPool`. Every AI agent and developer must work
  from git, pull the latest `main` before starting when possible, keep changes
  small, update Markdown handoff notes as behavior/status changes, inspect
  staged files for secrets/live data, run safe validation, and commit each
  completed unit of work with a clear message.

When this status conflicts with older sections below (for example “RBAC
deferred” or “multi-venue non-goal”), this status block and the Owner Decisions
Log updates are the current source of truth.

---

## 1. What we're building

A web app that replaces the Excel "Payroll Tip Pool" workbook used at **Tavern Law**
(Seattle bar/gastropub) to calculate daily tip distribution for FOH and BOH staff,
aggregated per semi-monthly pay period (1st–15th and 16th–EOM).

Today a manager enters ~7 data points per day into a protected spreadsheet. The app
should auto-pull most of those from the **Square API**, let the manager enter/confirm
the rest, compute payouts deterministically, and export a payroll-ready summary.

**Users:** 1–3 managers + owner/Super Admin across two current venues. Low volume.
Prioritize correctness, auditability, and simplicity over scale.

---

## 2. Business rules (the tip pool algorithm — DO NOT deviate)

All amounts in USD. All calculations are **per day**, then summed per pay period.

### Pool membership rules (owner-confirmed)
- **All employees participate in the tip pool except managers.** Managers are
  hard-blocked from any pool (WA law + house policy). It does not matter who
  collected a payment — all credit and cash tips are pooled.
- **Tippable hours = hours worked during open-to-public business hours only**
  (typically 5:00 PM – 12:00 AM). Prep hours before open and closing work after
  midnight do NOT count toward the tip pool. The app clips each timecard to the
  tippable window automatically (see §2a).
- BOH (kitchen) staff do not share in the hourly FOH pool; they receive the
  5%/10% food-sales allocation, split evenly among BOH staff who worked that day.

### Daily inputs
| # | Field | Type | Source |
|---|-------|------|--------|
| 1 | `food_sales` | $ | Square (auto) — gross sales of items in FOOD categories, excluding alcohol |
| 2 | `event_food_sales` | $ | Manual (v1) — food sold as part of private events |
| 3 | `credit_tips` | $ | Square (auto) — sum of `tip_money` on card payments; collector identity is irrelevant (pooled) |
| 4 | `cash_tips` | $ | Square (auto) — sum of `declared_cash_tip_money` across ALL non-manager timecards for the day (employees declare cash tips at clock-out), with manual override |
| 5 | `event_tips` | $ | Manual — tips attributable to private events |
| 6 | `auto_gratuity` | $ | Square (auto) — gratuity-type service charges on orders |
| 7 | `boh_worked` | list of employee IDs | Square timecards (auto) filtered to BOH jobs, with manual override |
| 8 | `foh_hours` | map employee ID → **tippable** hours | Square timecards (auto), clipped to the tippable window, filtered to non-manager FOH jobs, with manual override/adjust |

### 2a. Tippable-hours clipping (critical logic)
```
tippable_window = [open_time, close_time]   # default 17:00–24:00, configurable
                                            # per day-of-week and per venue

for each timecard:
    worked_intervals = [clock_in, clock_out] minus unpaid breaks
    tippable_hours   = total overlap(worked_intervals, tippable_window)
```
- Example: clock-in 3:00 PM (prep), clock-out 12:40 AM → tippable = 5:00 PM–12:00 AM
  = 7.00 h. This matches the historical spreadsheet pattern (flat 7.0 entries).
- The window is a **setting with per-day-of-week values and effective dates**
  (e.g., extended weekend hours), never hardcoded.
- Show both raw hours and clipped tippable hours in the UI so managers can sanity-
  check; allow per-shift manual adjustment with audit logging.
- BOH "worked that day" = any BOH timecard that day (no window clipping needed
  for the even split; kitchen prep hours still count as having worked).

### Daily calculations
```
total_tips     = credit_tips + cash_tips + event_tips
boh_allocation = 0.05 * food_sales + 0.10 * event_food_sales
foh_pool       = total_tips - boh_allocation

boh_per_person = boh_allocation / count(boh_worked)        # even split
                 (0 if no BOH worked; then boh_allocation must be 0 or flagged)

foh_total_hours = sum(foh_hours.values())
tips_per_hour   = foh_pool / foh_total_hours               # 0 if no hours
foh_payout[e]   = tips_per_hour * foh_hours[e]

# Automatic gratuity (service charges) is a SEPARATE pool.
# OWNER DECISION (confirmed): distributed HOURS-PROPORTIONAL, same mechanics
# as the tip pool — NOT an even per-head split. FOH only; managers excluded.
# Reported separately on payroll export (service charges are wages, not tips —
# different tax treatment; never merge with the tips line).
grat_per_hour     = auto_gratuity / foh_total_hours         # 0 if no hours
grat_payout[e]    = grat_per_hour * foh_hours[e]
```

### Pay-period aggregation
- Periods: **1st–15th** and **16th–end of month**.
- Per employee: sum of daily `foh_payout` (reported as "Tips"), sum of daily
  `grat_payout` (reported separately as "Additional Payout / Auto Gratuity"),
  sum of daily `boh_per_person` for BOH staff, plus days-worked / total-hours counts.

### Rules the app must enforce (these fix known Excel bugs)
1. **BOH divisor = actual roster count.** The per-person BOH split divides by the
   number of BOH staff actually marked as worked — never a separately entered
   headcount. (The spreadsheet had both and they could disagree.)
2. **Conservation invariants (test these):**
   - `sum(foh_payout) == foh_pool` (± $0.01 rounding)
   - `sum(boh_per_person payouts) == boh_allocation` (± $0.01)
   - `sum(grat_payout) == auto_gratuity` (± $0.01)
3. **Rounding:** compute in cents (integer math or Decimal). Round individual
   payouts to cents; assign any residual cent(s) to the employee(s) with the most
   hours (deterministic largest-remainder method) so pools always balance exactly.
4. **Negative FOH pool** (BOH allocation > total tips — slow day edge case): do not
   silently pay negative tips. Flag the day for manager review and carry the shortfall
   as an explicit warning; owner decides policy.
5. FOH roles weigh equally per hour (servers, bartenders, support) **except a
   host/door shift, which earns half credit per hour** (owner ruling 2026-07-29;
   `tl_door_weight`, marked per person per day — see the decisions log). The
   engine's `foh_role_weights` map carries this and any future weighting.
6. Every computed day stores a **snapshot** of inputs + outputs (immutable audit
   record). Recomputing after an edit creates a new version; history is retained.

---

## 3. Square integration

- **APIs:** Square Web SDK / REST — Payments API, Orders API, Catalog API,
  Labor API (**SearchTimecards** — the Shift object/endpoints are deprecated;
  use Square API version 2025-05-21 or later), Team API. OAuth or a personal
  access token stored server-side; **never in client code**.
- **Location:** single location ID, configured in settings (env/config), not hardcoded.
- **Timezone:** America/Los_Angeles. A business "day" = calendar day in that TZ.
  Optionally support a configurable day-end cutoff (e.g., 3:00 AM) — build the day
  boundary as a setting, default midnight.

### Data pulls (per day)
1. **Food sales:** Search Orders for the day (state COMPLETED), expand line items,
   resolve each item's catalog category. Sum gross sales for categories mapped as
   FOOD. Admin UI must include a **category mapping screen** (each Square category →
   Food / Alcohol / N&A Bev / Retail / Other). Unmapped categories block the day's
   calc with a "map this category" prompt — never silently guess.
2. **Credit tips:** Payments API for the day, sum `tip_money` on CARD payments
   (status COMPLETED; subtract tips on refunded payments). Exclude cash-tender
   payments' tip fields.
3. **Auto gratuity:** From Orders' service charges where the charge is the venue's
   gratuity service charge (configurable by service charge catalog ID/name match).
4. **Timecards (one call, three inputs):** Labor API `SearchTimecards` for the day
   returns, per timecard: `team_member_id`, clock-in/out, breaks, `wage.tip_eligible`,
   and `declared_cash_tip_money`. From this single pull derive:
   - **FOH tippable hours** — worked intervals minus unpaid breaks, clipped to the
     tippable window (§2a), for non-manager FOH jobs. Clock times are never
     rounded; the clipped total is then rounded UP to the next `rounding_
     increment` (0.05 h — owner ruling 2026-07-29, superseding the 2026-07-05
     exact-minutes 0.01 rule).
   - **BOH worked roster** — any BOH-job timecard that day.
   - **Cash tips** — Σ `declared_cash_tip_money` across all non-manager timecards.
   Map each team member's job to FOH / BOH / Manager-excluded via an **employee &
   job mapping screen** (synced from Team API; seed defaults from Square's
   `tip_eligible` flag, with per-employee override).
   Flag for review: days where every declared cash tip is $0 (possible skipped
   declarations) and timecards missing clock-out.
5. **Manual fields:** event food sales, event tips — entered on the daily review
   screen, default 0. Cash tips is auto-filled from declarations but manually
   overridable (override logged).

### Sync behavior
- "Pull from Square" per day (idempotent re-pull allowed) + a nightly auto-sync for
  the prior day.
- Manager can **override any auto-pulled value**; overrides are visibly flagged
  (badge + original Square value shown) and logged (who/when/old/new).
- Store raw Square responses (or their relevant extracts) alongside the day for
  reconciliation/debugging.

---

## 4. App structure

**Stack (suggested — keep it boring):**
- Backend: Python + FastAPI (or Node/TypeScript + Express if preferred), SQLite
  database (single venue, low volume; use Postgres only if deployment demands it).
- Frontend: React + Tailwind, single-page app. Mobile-friendly — managers will use
  tablets/phones at close.
- Auth: email+password with 3 effective access levels: **Manager** (daily entry),
  **Admin** (venue setup/staff/audit/reopen for assigned venues), and
  **Super Admin** (user/password setup and all venues).
- Money handling: integer cents everywhere, or Python `Decimal`. Never floats.

**Screens:**
1. **Daily Review** (core screen): date picker → auto-pulled values with
   Square/manual/override badges → manual fields → live computed distribution
   (BOH allocation, FOH pool, per-person table) → "Finalize day" button.
2. **Pay Period Dashboard:** grid of days (status: not started / draft / finalized /
   flagged), running totals, per-employee period summary.
3. **Payroll Export:** per-employee totals for the period — Tips, Auto-Gratuity,
   Days/Hours — as CSV formatted for Square Payroll import, plus a printable PDF
   summary the owner can review/sign.
4. **Settings:** Square connection & location, category mapping, employee/job
   mapping (FOH / BOH / Manager-excluded), gratuity service charge selector,
   **tippable window per day-of-week** (default 17:00–24:00) with effective dates,
   day-boundary cutoff, rounding increment, BOH percentages (default 5% food /
   10% event food — configurable constants with effective dates so history isn't
   rewritten).
5. **Users:** Super Admin creates users, resets passwords, enables/disables
   accounts, assigns venue access, and grants Super Admin.
6. **Audit Log:** all overrides, recomputes, user changes, exports, roster edits,
   settings changes, and Square pulls.

---

## 5. Migration & validation

- Include a one-off importer script that reads the historical Excel workbook
  (`Payroll_Tip_Pool_-_2025.xlsx`, tabs named like `6.30.26`, layout: input rows 4–9,
  BOH allocation row 11, FOH pool row 12, kitchen Y-grid rows 15–20, FOH hours rows
  24–43, gratuity block rows 49–72, FOH payouts rows 75–95, BOH payouts rows 98–104)
  and loads past periods as finalized historical data.
- **Golden-file tests:** recompute at least 3 historical pay periods from the Excel
  inputs and assert the app's outputs match the spreadsheet's payouts within $0.02
  per employee per day (differences beyond that must be explained — e.g., the known
  spreadsheet bugs: B:P vs B:Q summation ranges, and headcount-vs-roster divisor).
- Unit tests for: conservation invariants, zero-hours day, zero-BOH day, negative
  FOH pool flag, rounding residual assignment, day-boundary/timezone handling,
  refunded-payment tip handling, and **tippable-window clipping** (clock-in before
  open, clock-out after midnight, shift entirely outside the window, unpaid break
  straddling the window boundary, DST transition days).

---

## 6. Compliance guardrails (Washington State)

Build these as assertions/warnings, not legal advice:
- BOH tip share via a mandatory tip pool is lawful in WA **only if no employer/
  manager participates**. The app must make it impossible to include salaried
  managers in any pool; the employee mapping screen needs an "excluded (manager/
  owner)" flag that hard-blocks inclusion.
- Auto-gratuity (service charges) in WA must be disclosed and paid per the stated
  disclosure; keep it tracked separately from tips end-to-end (the app already does).
- Retain daily records ≥ 3 years (never hard-delete finalized days).
- Show a footer note on exports: "Review with bookkeeper (CBS) before payroll submission."

---

## 7. Build order (milestones)

1. **M1 — Core engine + tests:** pure calculation module with the algorithm in §2,
   full unit test suite, golden-file test against Excel extracts. No UI, no Square.
2. **M2 — Manual-entry app:** DB schema, daily review screen with all-manual inputs,
   pay period dashboard, CSV export. Usable in production without Square.
3. **M3 — Square sync:** category & job mappings, per-day pull, override flow,
   nightly sync.
4. **M4 — Polish:** audit log, role-based auth, and the printable summary are
   implemented. Historical Excel import was DROPPED (owner, 2026-07-07) — the
   app went live with real data, so back-loading spreadsheet history is
   unnecessary. §5's importer spec is retained for reference only; do not
   build it.

Ship M2 to real use before building M3 — it already beats the spreadsheet.

---

## 8. Non-goals (v1)

- Additional venue models beyond Tavern Law/Needle & Thread and La Fontana.
- Scheduling, payroll tax, or wage calculations (Square Payroll owns those).
- Role-weighted tip points (model-friendly, not implemented).
- Direct write-back to Square Payroll (CSV export only in v1).
- Manual per-day tippable-window input (v2 backlog — v1 uses the configured
  per-day-of-week window with a hard midnight cutoff).

---

## 9. Owner decisions log (do not re-ask; do not deviate)

| Decision | Ruling |
|---|---|
| Tippable window cutoff | Hard midnight cutoff in v1, even on late-close nights. Per-day manual window input deferred to v2. |
| Auto-gratuity distribution | **Hours-proportional** (rate = gratuity ÷ total FOH tippable hours × individual hours). Same mechanics as tip pool. Not per-head. |
| Auto-gratuity reporting | Separate payroll line from tips (wages, not tips — distinct tax treatment). |
| Pool membership | All employees except managers. Managers hard-blocked from all pools. |
| Cash tips source | Σ `declared_cash_tip_money` from daily timecards; pooled regardless of who collected; manual override with audit log. |
| BOH allocation | 5% food sales + 10% event food sales; even split among BOH who worked that day (any timecard counts, no window clipping for roster). |
| Hours rounding (2026-07-05) | ~~Hours exact within the window: minutes/60 to 2 decimals, increment 0.01.~~ **SUPERSEDED 2026-07-29** — see the round-up-to-0.05 row below. |
| Venue model (M5) | TL+NT = one venue. La Fontana = separate venue, separate Square merchant, PERCENT_TIPOUT model. |
| LF percentages (M5) | Server keeps 65%; 20% bussers, 10% host, 5% BOH — of each server's OWN tips. Configurable with effective dates; must sum to 100%. |
| LF pool splits (M5) | **EVEN SPLIT** among role members who worked that day (busser, host, BOH pools). Hours-proportional toggle exists but ships OFF. |
| LF no host worked (updated 2026-07-06) | Host share goes **entirely to the busser pool** — an extra busser covers host duties on no-host nights. Effective 65 server / 30 busser / 5 BOH. Day flagged. (Supersedes the 75/20/5 re-split in docs/M5-la-fontana.md §3.) |
| LF no bussers / no BOH (M5) | Pool returns pro-rata to contributing servers; day flagged. No re-split defined — do not invent. |
| LF granularity (M5) | One shift per day at LF → per business day in v1. Per-shift pooling reserved for a future revision. |
| LF roles (M5) | **Fixed per person** (servers always servers, etc.), set on the employee mapping screen. Per-job/per-day roles out of v1 scope; mismatch = warning, assigned role wins. |
| LF cash tips (M5) | Declaration policy imminent; pipeline built now, zeros until staff start declaring. |
| RBAC (updated 2026-07-07) | Enforced. Super Admin sees all venues and manages users/passwords; non-super users only see/edit venues listed in `user_venue_access` (legacy home venue fallback retained). |
| LF report periods (2026-07-06) | Two schemes: **weekly Friday–Thursday** (tip payout report; tips paid in cash every Friday) and **monthly 1st–EOM** (populates payroll). Semi-monthly does not apply to LF. |
| LF hours (2026-07-06) | Not tracked in the UI — single shift, so day membership is a **worked checkbox** per person (like TL's BOH roster). Pools AND auto-gratuity split **evenly** among each role's workers (gratuity was hours-proportional; superseded). Square-pulled hours are stored but unreported; Hours column dropped from LF exports. |
| LF BOH pool (2026-07-06) | Kitchen is NOT tracked or paid daily. The 5% slice accumulates all month and is split **evenly** among a kitchen roster chosen on the **monthly export screen** (pre-populated from who worked that month, persisted per month, audit-logged). BOH pool never returns to servers. Daily payouts = tips − carried BOH slice. |
| LF cash round-up (updated 2026-07-06) | Cash payouts are decided **per employee, per period, on the export screen** — pre-filled to the next amount ending in zero (ceil to $10: 507.39 → 510), editable, persisted per period, total round-up tracked. Applies to the weekly FOH cash report and the monthly kitchen cash payout; payroll (FOH monthly) rows stay exact. Supersedes the per-employee Staff-screen increment. |
| LF no-host flag threshold (2026-07-06) | The no-host re-split itself is routine (low season runs with fewer bussers) and shows only as a reminder. A day is FLAGGED only when no host worked AND fewer than N bussers worked — N configurable in Setup (`lf_no_host_min_bussers`, default 3). |
| Export footer note (2026-07-06) | The "review with bookkeeper (CBS)" footer is removed from all exports/screens per owner request. (Supersedes §6.) |
| LF salaried BOH (2026-07-06) | Kitchen staff flagged **always in pool** (chef Elpidio Torralba — salaried, never clocks in) are pre-selected on the monthly kitchen roster regardless of timecards. Stored rosters are never silently changed by the flag. |
| Historical Excel import (2026-07-07) | **Dropped.** The app went live with real data; back-loading spreadsheet history is unnecessary. Do not build the §5 importer. Golden-file tests (already extracted) stay. |
| Legacy Daily Review (2026-07-07) | **Retired.** `#/day-classic` route, `renderDayLegacy`, and cross-links removed; the stepper is the only day screen. Do not reintroduce. |
| TL host/door shifts (2026-07-29) | A host/door shift earns **half an hour of tip credit per hour worked** (`tl_door_weight`, default 0.5, Setup-configurable 0–1). Marked **per person per day** with the Door toggle on the day screen (step 2) — NOT a fixed per-person role, because staff work dual roles (server/host, bartender/host). Applies to the tip pool **and** auto-gratuity (same weight map). Snapshots record the rate used, so changing the setting never rewrites finalized days. Split shifts (part floor, part door) are out of scope: adjust hours by hand on those rare nights. |
| Hours rounding (updated 2026-07-29) | Credited tippable hours step in **0.05 and always round UP** ("to the next 5 or 0": 0.78 → 0.80, 0.71 → 0.75; exact multiples untouched). Applies to Square-pulled AND hand-typed hours — enforced server-side on save, mirrored in the day screen so the field shows what is stored. Clock times themselves are still never rounded and window clipping is unchanged. `rounding_increment` setting = "0.05". **Supersedes the 2026-07-05 exact-to-the-minute 0.01 ruling.** |
| Poquitos venue (2026-08-03) | Third venue, third model **POINTS_HOURS** (`engine/points_hours.py`, spec `docs/M6-poquitos.md`). 100% of tips pooled, **80% FOH / 20% BOH**, each side split by **points × hours**: Bartender/Shift Lead 1.25, Server 1.0, Barback/Bar Prep/Host/Busser/Expeditor/Food Runner 0.5; all BOH roles 1.0 (so BOH is hours-proportional). **Role comes from the SHIFT, not the person** — Square's `wage.title`/`wage.job_id` records the job chosen at clock-in, so multi-role staff and split nights are credited automatically (verified on 260 live timecards). Unmapped job title blocks the day. Semi-monthly payroll, no cash payout run. |
| Poquitos gratuity (2026-08-03) | Service charges stay a **separate pool on their own payroll line** (wages, not tips — as at TL), distributed by the same 80/20 + points mechanics. Never merged into tips. |
| Poquitos Bar Manager (2026-08-03) | Policy allows Bar Managers in the pool **when working Bartender shifts**. Implemented as a narrow allowlist: an EXCLUDED person's shift is permitted only when its role is in `manager_pool_roles` (default `BARTENDER`); every other manager shift still raises ManagerInPoolError. The timecard's job decides — no manual toggle. |
| Poquitos events (2026-08-03) | Owner wants the private/special-event model BUILT, not deferred. Specifics still open — see `docs/M6-poquitos.md` §2; do not invent the missing rules. |
| Poquitos event membership (2026-08-03) | **The clock-in role decides.** Poquitos uses separate Square job titles for event work; anyone clocked in under an event service role is in that event's pool and OUT of the daily pool for those hours. Same `wage.title` mechanism as daily points — no manual marking. |
| Poquitos event support tip-out (2026-08-03) | Busser, expo/food-runner and host are tipped out **3% of the FOH portion each, per ROLE** (9% of the FOH portion total), each role's share then divided among the people in that role — NOT 3% per person. Support staff also remain in the daily pool. |
| Poquitos event math (2026-08-03) | Support 3% shares go to **everyone who worked that role that day** (not just event workers). The remaining service pool splits **points × hours** among event service staff; the event's 20% BOH portion splits **by kitchen hours that day**. The 3% admin fee is **charged in addition** and never touches the staff pool, so the engine does not model it. If a support role had nobody that day its 3% stays in the service pool and the event is flagged (assumption — confirm). |
| Poquitos job mapping (2026-08-13) | Audited the live account: 1 location `LB3CVZKR3BMND`, 17 jobs, **all with `is_tip_eligible=True` including `Owner` — that flag is meaningless here, do NOT seed from it**. Mapping confirmed in `docs/M6-poquitos.md` §2a. **EXCLUDED (earn nothing): Shift manager, Kitchen Manager, Owner, Janitorial, Staff Trainer, Training Shift.** Exclusion is a property of the JOB, not the person — a person who bartends one night and manages the next earns on the bartender hours only, and excluded hours never dilute anyone else's share. `Runner` = policy Food Runner (0.5) and fills the expo/food-runner event slot. No `Event Bartender` job exists yet — a bartender working an event would land in the DAILY pool. |
| Poquitos card processing fee (2026-08-13) | The card processor's fee is withheld from **CREDIT tips only**, before anything is pooled, so every share is of money the venue actually received. **Cash tips and auto-gratuity are never reduced.** Rate is the Setup input `poq_card_fee_pct`, **default "0" — a rate must be set deliberately, never assumed**. The rate used is stored on each snapshot, so changing it never moves a finalized day. `poq_foh_pct` (80) is editable in Setup too. |
| Poquitos fee base (updated 2026-08-14) | The processing fee applies to **everything the card processor handled — credit tips AND auto-gratuity**. **Only CASH is exempt.** Each pool bears its own share, rounded once to the cent, and the gratuity is distributed NET. Supersedes the 2026-08-13 card-tips-only rule. This closed the last gap with the venue's previous tip-pool service: 2026-08-05 now reconciles at $1,052.42 exactly. |
| Refunded service charges (2026-08-14) | Auto-gratuity is now netted for REFUNDS, using the same split rule as tips: a refund eats the non-charge part of the check first, so a **fully refunded check returns its whole gratuity** and a small partial refund returns none. Applies to ALL venues. Found because one fully refunded check ($366.80) carried $55.30 of gratuity that we were still distributing; netting it reproduces Square's 'Net Service Charges' exactly. |
| Money-source breakdown on reports (2026-08-14) | Every Poquitos total now shows its components — card tips gross, cash tips, and the processing fee withheld — on the period tiles, the printable summary and the CSV, so a period can be checked line-by-line against Square's own card / cash / service-charge figures. |
| Excluded staff contribute but never earn (2026-08-15) | Owner: *"my hours don't count, but any tip I capture goes into the pool as I cannot retain them."* So a pool-EXCLUDED person may work an EXCLUDED-side job (Owner, Shift manager, Training) **without breaking the day** — that shift earns nothing by construction. Their declared cash tips and any card tips they ring **are still pooled**. The hard block still fires if an excluded person works an EARNING role. NOTE Poquitos differs from Tavern Law here, where manager timecards are ignored outright including their declared tips — do not harmonise them. |
| Average tip rate (2026-08-15) | Period reports show **discretionary tips (card gross + cash) ÷ net sales**, so the owner can track whether tipping improves as service does. Auto-gratuity is EXCLUDED from the headline (it is contractual, not a service signal) and shown as a second line including it. Net sales = order totals minus tax, tip and service charge — pulled from the orders we already fetch and reproduces Square's own 'Total Sales' exactly. Reporting only: `net_sales_cents` never enters the payout math. No sales pulled = no rate shown, never a misleading 0%. |
| Tip rate refuses partial data (2026-08-15) | If ANY day in the period has tips but no net sales (finalized before sales capture existed), the rate is **not shown at all** — the tile and report say which dates need a re-pull. A short denominator overstates the rate (a live period read 18.11% instead of 16.97%), and a plausible wrong number is worse than none for a metric being trended. |
| Poquitos hours rounding (2026-08-14) | Poquitos keeps hours **as Square reports them, 2 decimals, nearest** — NOT Tavern Law's round-up-to-0.05. Rounding up was inflating hours (~+0.26 h/day) and was the main reason Poquitos figures drifted from the venue's previous tip-pool service. `rounding_increment` stays a Tavern Law rule; `extract_timecards_poq` ignores it. |
| Poquitos daily view columns (2026-08-14) | The distribution table shows **Tips, Grat, (Event), Total** plus a totals row, because tips/gratuity/event are three pools but take-home is the sum — and that sum is what another system reports as a single figure. |
| Take-home column on exports (2026-08-15) | Every Poquitos period surface — period view, Export screen, print summary and payroll CSV — carries a **Take Home / Total** column (tips + event + auto-gratuity) alongside the separate pools. Payroll still needs tips and gratuity on distinct lines (different tax treatment), so the columns stay; the total is for the manager checking one number per person. Computed by one shared `takeHome()` helper in the frontend so the screens cannot drift. |
| Take-home stubs (2026-08-15) | The export screen prints a **pay-envelope slip per employee** (`#/print-stubs`), 3 or 4 to a page with a dashed cut line, to hand out with the paystub. All three venues; rows differ by model (TL/POQ pooled tips, POQ event, LF weekly cash round-up) and the total is always the sum of the rows printed above it. Built off the same `/export` payload the report renders, so a slip can never disagree with the report beside it. A staff-facing app to check take-home is BACKLOG, not v1. |
| Declared-cash breakdown (2026-08-16) | The Poquitos day screen lists **who declared** the cash under the Cash tips field — name, Square job, amount, and a "pooled, earns nothing" tag on EXCLUDED-side jobs. Square's own labor dashboard counts a manager's HOURS but drops the manager's declared cash from its declared-cash tile (2026-08-15: their $40 vs our $152, the gap being a Shift manager's $112), so the totals disagree with no way to see why from the outside. Each shift now carries `declared_cents`; `square_payload` exposes only that slice of `raw`. Days pulled before this change show nothing until re-pulled. |
| Hours on the clock (2026-08-16) | Poquitos period reports show **worked hours (every timecard)** beside **credited hours (earned a pool share)** and the non-earning remainder, because an EXCLUDED job works real hours and earns nothing, so the per-person Hours column can never tie to Square's paid-hours figure. Summed from the day's stored `shifts`, not the payout rows — an excluded person never reaches a payout. Reporting only; hours never re-enter the payout math. **Overtime is NOT reported:** SearchTimecards carries no OT field and no workweek start day reproduces Square's figure (their 16.80 for Aug 1–15 vs our best 16.60 on a Sunday week), so a computed OT number would disagree with the dashboard it is meant to reconcile against. |
| Overtime + paid hours (2026-08-16) | Poquitos period reports carry **paid hours = regular + overtime** beside **tip-credited hours**, reconciling exactly against the point-of-sale (Aug 1–15: 1597.08 / 1580.28 / 16.80). Two non-obvious rules, both verified against live data and pinned in `engine/labor_hours.py`: a shift is **split at local midnight** (a 00:06 clock-out puts 0.10 h on the next calendar day, unlike the tip pool which credits the whole shift to the business day), and **overtime is weekly**, accruing on the shift that carries the running weekly total past the threshold — so the week straddling the period start must be loaded whole. `poq_workweek_start` (default SUN) and `poq_overtime_after` (default 40) are Setup-configurable and must mirror the venue's payroll settings; WA has no daily-overtime rule. REPORTING ONLY — never enters a payout. Needs clock times, so days pulled before this change read "needs re-pull" rather than showing a short total. |
| Payroll sheet (2026-08-16) | The printable summary is now the **payroll sheet**: Points and Days dropped (pool mechanics, useless at payroll), replaced by **Reg hrs / OT hrs / Wages / Tips / Event / Gratuity / Gross pay**. Hours are PAID hours (split at midnight), never tippable hours. Wages = hours rounded to 2dp **then** multiplied by the job's Square rate, overtime as a half-time premium, result rounded **UP** to the cent — reverse-engineered from the 2026-08-01..15 pay run, where half-up was $0.01 light (53.67 x 21.30 = 1143.171 paid as 1143.18). Gross = wages + tips + event + gratuity; reproduces Square's gross exactly for Abel 1153.22 / Alexander 2376.99 / Angel 1455.23. Square's "Additional pay" = our auto-gratuity, "Paycheck tips" = our tips. CROSS-CHECK ONLY — Square Payroll computes what is actually paid. Needs clock times, so pre-2026-08-16 days show "—" until re-pulled. |
| Payroll entry sheet (2026-08-16) | Separate lean print view `#/print-payroll`, built for typing into the payroll form: **Employee · Reg hrs · OT hrs · Gratuity · Tips · Gross pay** plus a totals row to check the entry against. Gratuity sits BEFORE tips (it is the form's additional-pay field); **event money rides in the Tips column** because the venue pays it as tips. Lists **everyone who worked, including jobs that earn no tip share** — a manager takes no tip but is still owed wages, and omitting them under-pays a real person (this was a bug in the first payroll sheet: the venue's Shift manager, 80.93 h, was missing). Including them makes the overtime total reconcile exactly. The fuller tip-distribution summary stays on its own route. |
| Labor backfill (2026-08-16) | `POST /api/periods/{anchor}/refresh-labor` (admin, POINTS_HOURS only) re-fetches a period's timecards and writes **only** the extracted shifts back onto each day's stored pull. `inputs_json` and day snapshots are untouched, so **no finalized payout can move** — which is why it is allowed to run on finalized days, unlike a normal re-pull (that needs a reopen and recomputes payouts from whatever Square says today, which can shift a locked figure if a timecard was edited since). Days never pulled are skipped, not invented; every day is audit-logged as `labor_refreshed`. Surfaced on the Export screen only when `hours_unknown_dates` is non-empty. |
| Blended overtime rate (2026-08-16) | Overtime is a half-time premium on the **regular rate of that workweek** (straight-time ÷ hours worked, per week) — NOT a period-wide average, which was the first implementation and was wrong for anyone holding two jobs at different rates. Affects only staff with BOTH multiple rates AND overtime (2 of 31 in 2026-08-01..15: a bartender/shift-lead at $25/$32 and one other). The fix roughly halves the residual (+$0.73 → +$0.48, +$2.70 → +$1.80) but does NOT close it: how the payroll engine blends the rate is undocumented and could not be reproduced. Those rows are marked **†** on the payroll sheet with a footnote saying to take their gross from payroll; every single-rate row is exact. |
| Payroll sheet lists everyone (2026-08-16) | The payroll entry sheet lists **every active employee**, including people with nothing that period and salaried staff who never clock in (Poquitos has one, Eduardo Solis), because the sheet is read line for line against the payroll form and a missing name is how pay gets typed onto the wrong person. Rows with no timecards are marked **‡**, greyed, and show **em dashes rather than zeros** for hours and gross — we have no wages for them and must not imply their gross is $0; a salaried figure comes from payroll. Totals row reads "N listed, M with hours". |
| Salaried staff (2026-08-16) | Salaried employees never clock in, so no timecard-driven report can see them. The team sync now also caches each member's Square **wage setting** (`square_wage_settings`; one `/v2/team-members/{id}/wage-setting` call per member — Square has no bulk endpoint — and a failure on one member never loses the sync). A SALARY pay type is converted the way Square converts it: **weekly_hours × 52 ÷ periods-per-year** standard hours at the equivalent hourly rate, rounded up to the cent. Verified against the live 2026-08-01..15 run: Kitchen Manager on $91,000/yr, 40 h/wk, $43.75/h → **86.67 h, $3,791.82**, exact. Marked **§** on the payroll sheet, because those hours are standard hours, not hours worked. Poquitos has exactly one such employee. |
| Staff not on payroll (2026-08-16) | Schema **v8** adds `employee.in_payroll` (default 1, so every existing person is unaffected). The point-of-sale allows a staff account that is not a payroll employee — an admin login, a contractor — and deactivating them is the wrong tool, since they have not left. Toggled per person on the Staff screen ("on payroll" / "not on payroll", distinct from Deactivate); the only effect is that they are dropped from the **payroll entry sheet**. Tip reports are unaffected. If someone marked off payroll nonetheless has hours or earnings, the sheet **names them in a footnote** (`totals.off_payroll_with_pay`) rather than dropping the row silently and losing real money. |
| Square employment status (2026-08-16) | The team sync now also fetches **INACTIVE** team members and **deactivates** any employee whose every linked Square account has gone inactive — Square is the record of who still works here, and otherwise a leaver lingers on the payroll sheet forever. Audit-logged with the reason. **Asymmetric on purpose:** an employee inactive here but still active in Square is only REPORTED, never silently reactivated, because a local deactivation may be deliberate. Someone with two linked accounts needs both gone. Deactivating never erases them from a period they worked — the payroll sheet keeps anyone with hours or earnings regardless of status, so a mid-period leaver is still paid. |
| Straight time uses the REPORTED hours (2026-08-16) | Regular and overtime hours are rounded **separately** before pricing, because those are the two figures the payroll form shows and multiplies. Rounding the combined total instead lands a hundredth of an hour away: 63.1333 reg + 3.9333 OT reports as 63.13 + 3.93 = 67.06 h, but 67.0667 rounds to 67.07 — $0.21 at $21.30/h. Found via Edilberto Pacheco, whose sheet printed 63.13/3.93 yet priced 67.07. Single-rate staff with overtime are the affected case; multi-rate rows are unchanged. |
| Square pre-fills "Tips already paid" (2026-08-16) | Square Payroll auto-fills that column from each person's **declared cash tips** (verified: Scott Yeager declared $27.78, column read $27.78). At Poquitos cash tips are POOLED and redistributed, so the declarer is not entitled to them — Vianeey Palalia declared $411 as Shift manager and earns nothing from the pool. **The column must be cleared every run**, or gross pay overstates by the declared amount and pays tips to people the rules exclude. Our figures were correct; the gap was data entry. Not modelled in the app — the payroll sheet reports only what the pool actually owes. |
| Date navigation on every day screen (2026-08-30) | All three day screens now carry the same three affordances: **‹ ›** to step a day, a **🗓 button**, and the date itself tappable (a transparent `input[type=date]` overlaying the heading). Tavern Law had only the invisible overlay and La Fontana only the button — each alone is undiscoverable, and La Fontana's input was `width:0;pointer-events:none` so it could not be tapped at all. One shared `datePickButton()` helper, asserted used exactly three times, so they cannot drift apart again. |
| Payroll features are venue-agnostic (2026-08-30) | **Payroll entry sheet, take-home stubs, the timecard backfill and the paid-hours tile now run at every venue** — a timecard is a timecard whatever the tip policy is. Required carrying `start_at`/`end_at`/`rate_cents` on TL and LF timecards too (they had hours only), teaching `labor_hours_for` to read `raw.timecards` as well as `raw.shifts`, and dispatching `refresh_labor_shifts` per model. The payroll TIPS line is one shared `payroll_tips()` helper summing whatever that model pays as tips — points-model event money, the hourly pool's kitchen share — with auto-gratuity deliberately excluded because it is wages. **Contractors are filtered out of `payroll` at every venue** (1099 staff imported into payroll get paid twice). Verified on live data: TL 170.92 h and LF 470.27 h appear after a backfill with **every finalized payout byte-identical**. **Form 4070 stays LF-monthly-only** — it is a tip-out venue's IRS report, genuinely policy-specific. Days pulled before this change read "needs re-pull" until the backfill runs. |
| A save must round-trip what it does not show (2026-09-01) | The Poquitos day screen's `collectInputs()` omitted `net_sales_cents`, so **any edit to a day silently zeroed it**; the zero then differed from the stored pull, `merge_pull_into_inputs` read that as a manager override, and **no amount of re-pulling could restore it** — 2026-08-29 sat at $0 with $14,673.10 in the pull, permanently suppressing the period's average tip rate. Two fixes: the screen now round-trips the field (Tavern Law already did this for `foh_role_weights`), and `net_sales_cents` joins **`DERIVED_FIELDS`** so a pull always wins — correct because it is reporting-only and no human ever types it, which also repairs already-stranded days on the next pull. A test now asserts every screen round-trips every field its model pulls. |
| The payroll sheet explains its own total (2026-09-01) | Contract labour is paid directly and is deliberately absent from the payroll sheet, which makes the sheet's totals **short of the venue's own reports by the contractors' share** — Tavern Law 2026-08-16..31 read $630.18 of auto-gratuity on the period tile (matching Square exactly) but $621.66 on the payroll sheet, the $8.52 being one contractor, with nothing on the page to say why. `totals.contractor_pay` now carries the names and the tips/gratuity held back, and the sheet footnotes it. Same principle as `off_payroll_with_pay`: money kept off a report is named, never silently dropped. |
| Event gratuity is wages, not event tips (2026-09-01) | **Supersedes the 2026-08-29 ruling** that rolled an event ticket's gratuity service charge into Event Tips. A service charge is **wages wherever it was rung**, so it stays on the auto-gratuity line — right tax treatment, and it keeps that line reconcilable against the point-of-sale's own service-charge report (TL 8/16–8/31 read $574.38 against Square's $630.18; the $55.80 gap was 8/22's event charge). `extract_event_tips` now counts only a voluntary **card tip** on an event ticket and merely REPORTS the charge; `extract_auto_gratuity` no longer excludes event orders. Event card tips still move to the event. Found because the charge was landing in neither line — held out of auto-gratuity but blocked from event tips by the hand-typed deposit, so $55.80 was paid to nobody. |
| Paid hours exclude unpaid breaks (2026-09-16) | Paid hours, overtime and wages now subtract **unpaid breaks**, as Square's labor report and the tip pool already did. Every venue's stored timecard carries `unpaid_breaks` (closed, unpaid only) and `split_at_midnight` removes each break from whichever calendar-day piece it overlaps. Found at Poquitos 2026-09-01..15: Camilo Posse read **21.82 h against Square's 18.05** — 1.80 h and 1.97 h unpaid breaks — and Cleto Rojas carried four 30-minute breaks; August reconciled exactly only because nobody took a break that fortnight. **A shift stored without the key is treated as unknown** ("needs re-pull") rather than trusted, since it cannot say whether it had a break — one press of Fetch timecard data per period fixes it, and cannot move a payout. Tips and gratuity were never affected. |
| Overtime lookback days are fetched and reported (2026-09-16) | A period starting mid-week needs the previous period's days to settle the first week's overtime. Two gaps, both surfaced when the break fix made pre-fix shifts untrustworthy: the labor reader **silently dropped** a lookback day it could not trust (only in-period days were named as "needs re-pull"), and **Fetch timecard data only fetched the period itself**. Poquitos 2026-09-01..15 (a Tuesday start) therefore reported **2.58 h overtime against Square's 5.03** — Sun 8/30 and Mon 8/31 were missing from the first week. Now any untrusted day in the loaded range, lookback included, is named in `hours_unknown_dates`, and `refresh-labor` reaches back to the start of the workweek containing the period start. After one fetch the period reconciles exactly: paid 1819.17 / regular 1814.13 / overtime 5.03, no payout moved. |
| Paid hours follow the Square account's reporting day (2026-09-16) | Paid hours and overtime split a shift at the **point-of-sale account's reporting-day start**, not always midnight — setting `labor_day_start_minutes` (0–360, Setup card "Paid hours: reporting day"), independent of the tip pool's `day_cutoff_minutes`. **Tavern Law = 180 (Square reports 3:00 am–2:59 am); Poquitos = 0**, where the Aug 1–15 run reconciled at midnight. Found via Bree Staab, TL 9/1–9/15: her 8/31 15:59–01:02 shift put 1.03 h into the new period — app 28.70 h vs Square Payroll 27.67. At 180 she reads 27.67; Collin Finley, Jacob Ruley and Talia Gragg lose their 8/31 closing hour, and Kelly Lemons, Jarod Schiebout, Talia and Rachel Smith gain their 9/15 one. The reader loads one day past the period end so a 2:30 am punch stored on the next business day is still counted. Inferred from one confirmed shift plus the reporting-day label on TL's own sales report — spot-check another name before relying on it. |
| Kitchen and manager punches keep their clock (2026-09-16) | Tavern Law stored kitchen roster punches and EXCLUDED (manager) shifts **without clock times**, since neither earns an hourly tip share — so the payroll sheet silently omitted every kitchen and manager hour (TL 9/1–9/15: 699.40 h reported, 995.48 h actually paid, 13.62 h of kitchen overtime invisible). Both branches now store `start_at`/`end_at`/`unpaid_breaks`/`rate_cents` via `_clock()`. The labor reader now also refuses **partial** days — any closed timecard stored without the break field makes the day "needs re-pull" — instead of dropping that one card while the rest of the day looks complete. |
| Contract labour can be moved onto payroll (2026-10-01) | The contractor flag forces `in_payroll` off, and a PATCH asking for payroll was **silently flipped back** — a 200 with a success toast and no visible change, so the button looked dead (Ray Gomez and Angelica Cuxim, once Square accounts existed for them). Now that request is **refused with a reason**, the Staff screen offers **"Move to payroll"** (clears `is_contractor`, sets `in_payroll`) — previously the documented conversion had no control at all, only a creation path — and both toggles surface failures instead of swallowing them. Order still matters: clear the flag first, then link the Square account; the two states stay exclusive. Converting mid-period puts them on that period's payroll sheet, so finish any period already paid to them directly first. |
| A handler must redraw through route() (2026-10-01) | The event-deposit picker called `renderDayDispatch(dateStr)` directly after saving. `route()` clears the view first; calling a screen renderer straight **appends a second copy of the day under the stale one**, so ticking a deposit saved correctly server-side while the tick never appeared and the page quietly doubled — it read as a dead checkbox (TL 2026-09-24, the $492.07 #hMyY deposit was in fact attached the whole time). Now routed. A test pins it: only the renderers named in the `routes` table (plus the day dispatcher) are screen-level and must go through `route()`; local section helpers such as `renderRail` / `renderReview` redraw their own container and are untouched. |
| Event tips are the deposit alone (2026-10-01) | **Supersedes the last of the 2026-08-29 rule.** A card tip left on an event ticket is an ordinary tip for the night's floor and stays in **credit tips**; `event_tips_cents` is now the **attached deposit and nothing else**. Completes the pair with the 2026-09-01 ruling that kept an event ticket's gratuity SERVICE CHARGE on the auto-gratuity line — an event ticket no longer pulls anything out of the daily pools. TL 2026-09-24 read $889.15 of event tips ($492.07 deposit + a $397.08 card tip on the ticket) and now reads $492.07, with credit tips $621.21 → $1,018.29. **Nobody's pay moves:** Tavern Law pools credit + cash + event together, so this only changes which line reports the money. `extract_event_tips` still identifies the ticket's tip so the day can show it. |
| A refund equal to the tip is a refunded tip (2026-10-01) | Credit tips net a refund in full when the **refund amount exactly equals the tip**, instead of the general "a refund eats the non-tip part of the check first" rule. Tavern Law 9/17: a $55.28 check carried a $12.00 tip and was refunded $12.00 four minutes later, reason *Accidental Charge* — the tip was keyed wrong and handed back, yet we distributed it, which was the whole $12.00 gap against Square's $1,113.48. Square exposes no field saying which part of a payment a refund hit (a payment-level refund leaves the order with no `returns`), so an exact match is the only signal available. The general rule is unchanged and still reproduces Square's Net Service Charges on partial refunds — a $9.95 item refund on a $76.94 check with a $12.82 tip still touches no tips. Applies to ALL venues; only new or deliberate re-pulls move, finalized days keep their stored payouts. |
| The refresh diff reads every payout list (2026-10-01) | `moved` on a day/period refresh was read from an outputs key called `people`, which only Poquitos and La Fontana emit — **Tavern Law splits its rows into `foh` and `boh`, so every TL refresh reported nothing moved.** Found re-pulling 9/17: five payouts changed by $2.40 each and the diff came back empty. Rows are now collected from EVERY top-level list carrying `employee_id` (someone in two pools accumulates), and which fields are money is named per model in `PAYOUT_FIELDS` rather than summing every `*_cents`: La Fontana rows carry `payout_cents` AND its three components AND the server's own collected `tips_cents`, so a blanket sum counted the same money three times. `TestPayoutFieldsCoverEveryModel` computes a day through all three engines and fails if a model emits a money field nobody classified, so a new pool cannot drop out of the diff unnoticed. |
| Times on screen are VENUE time (2026-10-24) | Every instant the app renders is formatted in `venue.timezone`, never the device's — `tzTime`/`tzDate`/`tzStamp`/`tzLabel` in the frontend, with a test that fails any `toLocale*String` on an instant that does not name a timeZone. The owner travels, and a browser on another clock silently re-buckets what it formats: from Japan (UTC+9 vs Seattle UTC-7) a 15:28 clock-in reads 07:28 the next morning. **Square's own dashboards bucket by the browser**, which is how a Poquitos week read 54.77 h against our 51.22 — their window was really 10/15–10/21 PDT (her 10/15 shift pulled in at +7.62, her 10/22 pushed out at −4.07). A banner names both clocks whenever they differ, because the figures are only reconcilable once you know the boundaries are not the same. Day-to-day navigation uses `shiftDate()` on the date string instead of a Date built at local noon, which is a day out east of UTC+12. **`PUT /api/venue/timezone`** (admin, audit-logged, IANA-validated) makes the zone settable on Setup; it is the venue's physical location, NOT the traveller's, and the server builds every day boundary from it, so working abroad never moves a figure. Finalized days keep their payouts; only later pulls use a changed zone. |
| Paid hours load the day before the period (2026-11-16) | `labor_hours_for` looked back only to the first day of the workweek containing the period start, to get weekly overtime right. When the period STARTS on the workweek's first day that lookback is the start day itself, so the previous evening's row was never loaded — and a shift that ends after midnight stores its whole record there while its tail belongs to the period's first day. Poquitos 11/01 was a Sunday and its workweek starts Sunday: **2.67 h vanished across six people**, Cleto Rojas reporting 70.83 h against the point-of-sale's 71.17. The lookback is now `min(week_start, start − 1 day)`. The existing test covered the mirror case (a tail leaving at the period END) which is why this survived. Hours are reporting-only, so no payout ever moved. |
| POS menu sections are not categories (2026-12-04) | Square returns **two** kinds of category and `sync-catalog` now keeps only `REGULAR_CATEGORY`. An item reports under a regular category (`reporting_category`), which is what the map exists to group; a `MENU_CATEGORY` is a Square for Restaurants menu section — Dinner > Liquor > Gin — and only decides POS layout (owner: *"the menu categories are how items are shown in the POS"*). Poquitos had **49 menu sections against 41 real categories**, so the Setup screen listed a second "Gin" mapped FOOD and a "Soup" mapped ALCOHOL that read as live mis-mappings until item counts showed each is the reporting category for **zero** items. Menu ids already in a map are **removed**, not just skipped; an id in neither list is a category deleted in Square and is **left alone** — matching nothing either way, and dropping it would be a cleanup rather than a filter. Also why the dashboard's category search finds one "Gin" while the API returns two. |
| Poquitos event support cover (2026-12-15) | **Bussers are always part of the event support team.** When **no expo/food runner** worked that day, the expo 3% goes to the bussers who worked that day; when **no host** worked, the host 3% goes to them too — so with bussers only, they take all **9%**, shared by hours. Only when no busser worked either does a missing role's 3% stay with the event service staff and flag the day (`event_no_expo_worked` / `event_no_host_worked`). Supersedes the "stays in the service pool (assumption — confirm)" clause of the 2026-08-03 event-math ruling whenever a busser worked. `DEFAULT_SUPPORT_COVER` in `engine/points_hours.py`; the day screen notes "paid to bussers". Finalized snapshots keep the split they were locked with. |
| Poquitos event from its charges (2026-12-15) | When **nothing was rung under the Event Host logon** but someone **clocked in on an event job**, any ticket carrying a charge named in `poq_event_charge_markers` (default **"Event Service Charge"**, **"Event Administrative Fee"**) is the event: its staff charges become the event pool and leave the daily gratuity, its card tips become event tips, and the fee is taken on the card-paid part as usual. **Both conditions are required** — 2026-12-10 carried an event admin fee with nobody on an event job and is a regular day. The event window comes from the **event servers' clock-ins**, not the ticket (12/11's was rung at 20:44, hours into the event). The day shows `event_from_charges` so the manager knows how it was found. Found because 12/11 and 12/12 were rung under a server's own logon. Same day: Poquitos now recognises a custom **"Event Service Charge"** as staff money (`gratuity_service_charge.name_contains`), which it had been silently dropping ($334.80 on 12/11, $880.00 on 12/12); unmatched charges are now REPORTED on Poquitos days as the 2026-08-29 ruling always required (the pull had been passing on only labor issues); and a pull with no event zeroes previously pulled event money so a corrected timecard cannot pay a charge from both pools, while hand-typed event figures are kept. |
| Poquitos Event Bartender job (2026-12-15) | Square now has an **"Event Bartender"** job, mapped to `EVENT_BARTENDER` (event pool, **1.25 points** — the bartender rate; Event Server is 1.0). Whoever clocks in under it is the event's bartender, and **no daily bartender is drafted on top**: the 2026-08-28 draft rule now runs only when nobody clocked in as Event Bartender, because with exactly one bartender overlapping it would otherwise move a second person's hours into the event without asking. Found because Scott Yeager bartended the 12/11 and 12/12 events clocked in as Event Server (no such job existed), which paid him at server points: $47.90 across the two nights that belonged to him rather than the other event server. Staff briefing: servers clock in as Event Server, the bartender as Event Bartender, the ticket is rung under Event Host. |
