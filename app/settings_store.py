"""Venue settings stored as JSON key-values: category mapping, gratuity
service-charge matcher, tippable windows per weekday, rounding increment.

Category groups: FOOD counts toward food_sales; everything else doesn't.
A Square category with group null is UNMAPPED and blocks the day's pull
(CLAUDE.md §3.1 — never silently guess)."""

from __future__ import annotations

import json
import sqlite3
from decimal import Decimal
from fractions import Fraction

from engine import TippableWindow

from .db import audit, utcnow

# EVENT is private-event money (deposits, food packages, beverage packages,
# room fees). It is deliberately NOT part of FOOD: the venue's own food-sales
# figure excludes every event line, and the event lines are read separately
# into the day's event food and event tips (owner 2026-08-29).
CATEGORY_GROUPS = ("FOOD", "ALCOHOL", "NA_BEV", "RETAIL", "EVENT", "OTHER")

DEFAULTS = {
    # square_category_id -> {"name": str, "group": one of CATEGORY_GROUPS or None}
    "category_map": {},
    # matches an order service charge by exact catalog id, else name substring
    "gratuity_service_charge": {"catalog_object_id": None, "name_contains": "gratuity"},
    # Service charges the HOUSE keeps — never staff money, whatever type Square
    # gives them. Matched by case-insensitive name substring and checked before
    # anything else, because Square types a charge AUTO_GRATUITY whenever it is
    # flagged as gratuity in the dashboard, and a mis-ticked box would otherwise
    # put the house's cut straight into a staff pool. Poquitos adds a 3% "Event
    # Administrative Fee" to private events; by policy it goes to the manager
    # who organised the event and never touches the pool.
    "house_service_charges": ["administrative fee"],
    # weekday index (0=Mon .. 6=Sun) -> minutes after local midnight
    "tippable_windows": {
        str(wd): {"open_minutes": 17 * 60, "close_minutes": 24 * 60} for wd in range(7)
    },
    # Owner ruling 2026-07-29: credit tippable hours in 0.05 steps, always
    # rounded UP ("to the next 5 or 0": 0.78 -> 0.80). Applies to Square-pulled
    # and hand-entered hours alike. Clock times themselves are never rounded;
    # window clipping still applies. Supersedes the 2026-07-05 0.01 ruling.
    "rounding_increment": "0.05",
    # When the business day ends, in minutes past midnight (120 = 2:00 AM).
    # Governs which calendar day a Square transaction/timecard belongs to —
    # late check settlements after midnight stay on the prior service day.
    # Independent of the tippable window, which still hard-stops at 24:00.
    "day_cutoff_minutes": 0,
    # warning codes hidden on the day screen (stored pulls keep everything)
    "muted_warnings": [],
    # cache of Square team members for the mapping UI (id, name, status)
    "square_team_cache": [],
    # PERCENT_TIPOUT (La Fontana) — of each server's OWN tips; must sum to 100
    "lf_percentages": {"server": "65", "busser": "20", "host": "10", "boh": "5"},
    # per-pool split: EVEN (owner default) or HOURS_PROPORTIONAL (ships OFF)
    "lf_pool_split_mode": {"busser": "EVEN", "host": "EVEN", "boh": "EVEN"},
    # no-host days re-split silently (low season runs thin); FLAG the day
    # only when fewer than this many bussers worked
    "lf_no_host_min_bussers": 3,
    # POOL_HOURS (Tavern Law) — tip credit per hour for a host/door shift,
    # marked per day on the day screen (staff work dual roles, so this is not
    # a fixed per-person role). Owner ruling 2026-07-29: half credit, applied
    # to the tip pool AND the auto-gratuity pool. "1" disables the reduction.
    "tl_door_weight": "0.5",
    # Square job title (verbatim) -> pool role, read off each timecard's
    # `wage.title`. Staff hold two jobs — a bartender who also manages, a
    # server who also hosts — so the shift decides, not the person (owner
    # 2026-08-29, same mechanism as Poquitos). DOOR is FOH at
    # `tl_door_weight`. A title seen on a timecard but missing here BLOCKS
    # the day: never guess what a shift is worth. Square marks Host, Kitchen
    # Staff and even Owner `is_tip_eligible` — that flag is meaningless here
    # and is never seeded from.
    "tl_job_roles": {
        "Bartender": "FOH",
        "Server": "FOH",
        "Host": "DOOR",
        "Kitchen Staff": "BOH",
        "Bar Manager": "EXCLUDED",
        "Manager": "EXCLUDED",
        "Bussines Accountant": "EXCLUDED",
        "Owner": "EXCLUDED",
    },
    # Within the EVENT category, which line items are which. Matched as a
    # case-insensitive substring of the item name. Everything else in the
    # category (beverage packages, room fees, event taxes) is event money the
    # pool never sees: out of food sales, reported on the day, paid to nobody.
    "tl_event_items": {"food_contains": "food", "deposit_contains": "deposit"},
    # How far back the day screen looks for an unattached event deposit. A
    # deposit is rung days or weeks ahead of its event (8/15 for 8/22) and
    # only some carry a note naming the date, so the manager attaches one by
    # hand from this list — nothing is parsed and nothing is guessed.
    "tl_deposit_lookback_days": 90,
    # ---- POINTS_HOURS (Poquitos, M6) ----
    # Role catalogue: points per hour and which pool the role feeds.
    # side FOH/BOH share the daily split; EVENT is event-pool only (and out
    # of the daily pool); EXCLUDED earns nothing anywhere. Owner rulings
    # 2026-08-03 and 2026-08-13 — see docs/M6-poquitos.md.
    "poq_roles": {
        "BARTENDER": {"points": "1.25", "side": "FOH"},
        "SHIFT_LEAD": {"points": "1.25", "side": "FOH"},
        "SERVER": {"points": "1", "side": "FOH"},
        "BARBACK": {"points": "0.5", "side": "FOH"},
        "BAR_PREP": {"points": "0.5", "side": "FOH"},
        "HOST": {"points": "0.5", "side": "FOH"},
        "BUSSER": {"points": "0.5", "side": "FOH"},
        "EXPEDITOR": {"points": "0.5", "side": "FOH"},
        "FOOD_RUNNER": {"points": "0.5", "side": "FOH"},
        "SOUS_CHEF": {"points": "1", "side": "BOH"},
        "LINE_COOK": {"points": "1", "side": "BOH"},
        "PREP_COOK": {"points": "1", "side": "BOH"},
        "DISHWASHER": {"points": "1", "side": "BOH"},
        "EVENT_SERVER": {"points": "1", "side": "EVENT"},
        "EVENT_BARTENDER": {"points": "1.25", "side": "EVENT"},
        "SHIFT_MANAGER": {"points": "0", "side": "EXCLUDED"},
        "KITCHEN_MANAGER": {"points": "0", "side": "EXCLUDED"},
        "OWNER": {"points": "0", "side": "EXCLUDED"},
        "JANITORIAL": {"points": "0", "side": "EXCLUDED"},
        "STAFF_TRAINER": {"points": "0", "side": "EXCLUDED"},
        "TRAINING_SHIFT": {"points": "0", "side": "EXCLUDED"},
    },
    # Square job title (exactly as Square spells it) -> role above. A title
    # seen on a timecard but missing here BLOCKS the day — never guess a rate.
    "poq_job_roles": {
        "Bartender": "BARTENDER",
        "Shift Lead": "SHIFT_LEAD",
        "Server": "SERVER",
        "Bar Prep": "BAR_PREP",
        "Busser": "BUSSER",
        "Host": "HOST",
        "Runner": "FOOD_RUNNER",
        "Line Cook": "LINE_COOK",
        "Prep Cook": "PREP_COOK",
        "Dishwasher": "DISHWASHER",
        "Event Server": "EVENT_SERVER",
        "Shift manager": "SHIFT_MANAGER",
        "Kitchen Manager": "KITCHEN_MANAGER",
        "Owner": "OWNER",
        "Janitorial": "JANITORIAL",
        "Staff Trainer": "STAFF_TRAINER",
        "Training Shift": "TRAINING_SHIFT",
    },
    # % of pooled tips to FOH; BOH takes the exact remainder.
    "poq_foh_pct": "80",
    # event support tip-out, per role group, of the event's FOH portion
    "poq_support_pct": "3",
    # Card processing fee withheld before pooling, from EVERYTHING the card
    # processor handled — credit tips AND auto-gratuity (owner 2026-08-14,
    # widening the 2026-08-13 credit-tips-only rule). Each pool bears its own
    # share. Only CASH is exempt: no processor handles it. "0" = no deduction;
    # set the venue's real processor rate in Setup.
    "poq_card_fee_pct": "0",
    # Square team member whose orders mark a PRIVATE EVENT. Poquitos rings
    # contracted events under a shared "Event Host" pin (owner 2026-08-28), so
    # this one id separates the event's service charge and tips from the day's
    # ordinary large-party gratuity. Blank = no auto-detection; events are then
    # entered by hand. The account is a till, not a person: its timecards are
    # ignored so its clocked hours never take a share.
    "poq_event_logon_tmid": "",
    # Fallback event detection (owner 2026-12-15). When the Event Host pin
    # rang nothing but someone clocked in on an event job, any ticket carrying
    # a service charge whose name contains one of these is the event. Staff
    # forget to switch to the Event Host logon; the event's own charges do
    # not lie. The event-job condition is what keeps a small event served
    # from the regular menu (2026-12-10: admin fee, no event servers) a
    # regular day.
    "poq_event_charge_markers": ["event service charge", "event administrative fee"],
    # Overtime, for REPORTING only — it never touches a tip payout. Mirrors
    # the venue's Square labor settings so the period report reconciles
    # against Square's own regular/overtime/paid figures. Verified against
    # 2026-08-01..15: Sunday weeks + 40h reproduce Square's 16.80 exactly.
    # Washington is weekly-only overtime; there is no daily rule here.
    # Pay type per Square team member, cached by the team sync. Salaried
    # staff never clock in, so this is the only record that they are paid at
    # all. {team_member_id: {pay_type, hourly_rate_cents, annual_rate_cents,
    # weekly_hours, job_title}}
    "square_wage_settings": {},
    "poq_workweek_start": "SUN",
    # Minutes past midnight the point-of-sale's REPORTING DAY begins, for paid
    # hours and overtime only (never the tip pool, which has its own
    # `day_cutoff_minutes`). Must mirror the Square account: Poquitos reports
    # midnight to midnight (0), Tavern Law 3:00 am to 2:59 am (180).
    "labor_day_start_minutes": 0,
    "poq_overtime_after": "40",
}

WEEKDAYS = ("MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN")



def get_raw(conn: sqlite3.Connection, venue_id: int, key: str, default=None):
    """Free-form venue records (e.g. per-month BOH rosters) that live in the
    setting table but are not part of DEFAULTS."""
    row = conn.execute(
        "SELECT value_json FROM setting WHERE venue_id = ? AND key = ?",
        (venue_id, key)).fetchone()
    return json.loads(row["value_json"]) if row else default


def put_raw(conn: sqlite3.Connection, venue_id: int, key: str, value,
            user_id: int | None) -> None:
    conn.execute(
        "INSERT INTO setting (venue_id, key, value_json, updated_at, updated_by)"
        " VALUES (?, ?, ?, ?, ?)"
        " ON CONFLICT (venue_id, key) DO UPDATE SET value_json = excluded.value_json,"
        " updated_at = excluded.updated_at, updated_by = excluded.updated_by",
        (venue_id, key, json.dumps(value), utcnow(), user_id))
    audit(conn, venue_id, user_id, "setting_updated", "setting", key)


def get_setting(conn: sqlite3.Connection, venue_id: int, key: str):
    row = conn.execute(
        "SELECT value_json FROM setting WHERE venue_id = ? AND key = ?", (venue_id, key)
    ).fetchone()
    if row is None:
        return json.loads(json.dumps(DEFAULTS[key]))  # deep copy of default
    return json.loads(row["value_json"])


def put_setting(
    conn: sqlite3.Connection, venue_id: int, key: str, value, user_id: int | None
) -> None:
    if key not in DEFAULTS:
        raise KeyError(key)
    conn.execute(
        "INSERT INTO setting (venue_id, key, value_json, updated_at, updated_by)"
        " VALUES (?, ?, ?, ?, ?)"
        " ON CONFLICT (venue_id, key) DO UPDATE SET value_json = excluded.value_json,"
        " updated_at = excluded.updated_at, updated_by = excluded.updated_by",
        (venue_id, key, json.dumps(value), utcnow(), user_id),
    )
    audit(conn, venue_id, user_id, "setting_updated", "setting", key)


def all_settings(conn: sqlite3.Connection, venue_id: int) -> dict:
    return {key: get_setting(conn, venue_id, key) for key in DEFAULTS}


def windows_by_weekday(settings: dict) -> dict[int, TippableWindow]:
    return {
        int(wd): TippableWindow(
            open_minutes=w["open_minutes"], close_minutes=w["close_minutes"]
        )
        for wd, w in settings["tippable_windows"].items()
    }


def rounding_increment(settings: dict) -> Decimal:
    return Decimal(settings["rounding_increment"])


# ---- POOL_HOURS (Tavern Law) helpers ----

def tl_job_roles(settings: dict) -> dict[str, str]:
    """Square job title (verbatim) -> FOH | DOOR | BOH | EXCLUDED."""
    return dict(settings["tl_job_roles"])


def tl_door_weight(settings: dict) -> Fraction:
    return Fraction(str(settings["tl_door_weight"]))


# ---- POINTS_HOURS (Poquitos) helpers: settings -> engine shapes ----

def poq_role_points(settings: dict) -> dict[str, Decimal]:
    return {r: Decimal(str(v["points"])) for r, v in settings["poq_roles"].items()}


def poq_role_side(settings: dict) -> dict[str, str]:
    return {r: v["side"] for r, v in settings["poq_roles"].items()}


def poq_workweek_start(settings: dict) -> int:
    """Python weekday index (Mon=0) the workweek begins on."""
    return WEEKDAYS.index(str(settings.get("poq_workweek_start", "SUN")).upper())


def poq_job_roles(settings: dict) -> dict[str, str]:
    """Square job title (verbatim) -> role key."""
    return dict(settings["poq_job_roles"])
