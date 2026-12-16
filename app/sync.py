"""Per-day Square pull + override-preserving merge + nightly-sync helpers.

Provenance is DERIVED, never stored: a field's source is
  - "manual"   if the day has no pull or the pull didn't produce the field
  - "blocked"  if the latest pull flagged it (unmapped category/staff)
  - "square"   if the current input equals the pulled value
  - "override" if it differs (manager edited after the pull)
so re-pulls are idempotent and reverting an override is just setting the
input back to the Square value. Overrides survive re-pulls: a field whose
current value differs from the *previous* pull's value is manager-touched
and is left alone."""

from __future__ import annotations

import json
import sqlite3
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from zoneinfo import ZoneInfo

from engine import business_day_bounds

from . import settings_store
from .db import audit, utcnow
from .square import SquareClient
from .square_extract import (
    _amount,
    extract_timecards_poq,
    build_catalog_lookup,
    extract_auto_gratuity,
    _iso,
    extract_credit_tips,
    extract_event_items,
    extract_event_money,
    event_orders_by_charge,
    extract_event_tips,
    extract_food_sales,
    extract_lf_timecards,
    extract_server_tips,
    extract_timecards,
)

SQUARE_FIELDS = ("food_sales_cents", "credit_tips_cents", "auto_gratuity_cents",
                 "cash_tips_cents", "boh_worked", "foh_hours",
                 "foh_role_weights", "event_food_sales_cents",
                 "event_tips_cents")
LF_SQUARE_FIELDS = ("server_tips", "server_cash_tips", "auto_gratuity_cents",
                    "hours", "unattributed_tips_cents")
POQ_SQUARE_FIELDS = ("credit_tips_cents", "cash_tips_cents",
                     "auto_gratuity_cents", "shifts", "net_sales_cents",
                     "event_service_charge_cents", "event_tips_cents",
                     "event_card_cents", "event_start", "event_end",
                     "event_bartender_employee_id", "event_bartender_hours")
SQUARE_FIELDS_BY_MODEL = {"POOL_HOURS": SQUARE_FIELDS,
                          "PERCENT_TIPOUT": LF_SQUARE_FIELDS,
                          "POINTS_HOURS": POQ_SQUARE_FIELDS}


def blocked_fields(square: dict | None) -> set[str]:
    if not square:
        return set()
    out: set[str] = set()
    for issue in square.get("issues", []):
        out.update(issue.get("blocks", []))
    return out


# Fields the pull derives and the manager never edits directly. They carry no
# override protection — a re-pull always replaces them — and they are not
# audited as overrides, because nobody chose them.
# Never hand-typed, so a pull always wins: treating one of these as a manager
# override freezes a stale value that no later pull can correct. `net_sales`
# is reporting only (the average tip rate) and never enters a payout.
DERIVED_FIELDS = frozenset({"foh_role_weights", "net_sales_cents"})

# Money a manager may have typed before Square could see it. On the FIRST pull
# a non-zero manual figure is kept rather than overwritten: event tips in
# particular arrive as a deposit rung weeks earlier, and a pull that silently
# zeroed a hand-entered event would take real money off real people. Once a
# pull has run, the ordinary override rule takes over.
STICKY_IF_MANUAL = frozenset({"event_food_sales_cents", "event_tips_cents",
                              # Poquitos: a pull with no event now reports the
                              # event fields as zero (so a stale pulled event is
                              # cleared), which must not wipe one typed by hand
                              # — 2026-12-09 was entered manually.
                              "event_service_charge_cents", "event_card_cents",
                              "event_bartender_employee_id",
                              "event_bartender_hours"})


def merge_pull_into_inputs(old_inputs: dict, old_square: dict | None,
                           new_square: dict,
                           fields: tuple = SQUARE_FIELDS) -> dict:
    """Apply pulled values to day inputs, preserving manager overrides
    (fields whose current value differs from the previous pull's value)."""
    inputs = dict(old_inputs)
    old_values = (old_square or {}).get("values", {})
    blocked = blocked_fields(new_square)
    for field in fields:
        if field in blocked or field not in new_square["values"]:
            continue
        if field in DERIVED_FIELDS:
            inputs[field] = new_square["values"][field]
            continue
        if field in old_values and inputs.get(field) != old_values[field]:
            continue  # manager override — keep it
        if (field not in old_values and field in STICKY_IF_MANUAL
                and inputs.get(field)):
            continue  # typed by hand before Square could see it
        inputs[field] = new_square["values"][field]
    return inputs


def pull_day(conn: sqlite3.Connection, client: SquareClient, venue: sqlite3.Row,
             business_day: date, user_id: int | None) -> dict:
    """Fetch one business day from Square, extract, and return the square
    record to store on the day row. Pure fetch+extract — the caller merges
    and persists."""
    settings = settings_store.all_settings(conn, venue["id"])
    start, end = business_day_bounds(
        business_day, ZoneInfo(venue["timezone"]),
        cutoff_minutes=settings["day_cutoff_minutes"],
    )
    begin_iso, end_iso = start.isoformat(), end.isoformat()

    payments = client.list_payments(begin_iso, end_iso)
    orders = client.search_orders(begin_iso, end_iso)
    timecards = client.search_timecards(begin_iso, end_iso)

    emp_rows_all = conn.execute(
        "SELECT l.team_member_id AS tmid, e.* FROM square_link l"
        " JOIN employee e ON e.id = l.employee_id"
        " WHERE l.venue_id = ?",
        (venue["id"],),
    ).fetchall()
    # several Square accounts may map to the same person; extractors
    # aggregate by employee id, so hours/tips just sum across accounts
    emp_by_tmid = {r["tmid"]: dict(r) for r in emp_rows_all}

    if venue["tip_model"] == "PERCENT_TIPOUT":
        return _pull_values_lf(payments, orders, timecards, emp_by_tmid,
                               settings, user_id)
    if venue["tip_model"] == "POINTS_HOURS":
        return _pull_values_poq(payments, orders, timecards, emp_by_tmid,
                                settings, venue, user_id)

    var_ids = sorted({
        li["catalog_object_id"]
        for o in orders for li in o.get("line_items", [])
        if li.get("catalog_object_id")
    })
    catalog_lookup = build_catalog_lookup(
        client.batch_retrieve_catalog(var_ids) if var_ids else {}
    )

    food = extract_food_sales(orders, catalog_lookup, settings["category_map"])
    event = extract_event_items(orders, catalog_lookup, settings["category_map"],
                                settings["tl_event_items"])
    # Event tips are the attached DEPOSIT and nothing else (owner
    # 2026-10-01). A card tip left on the event ticket is an ordinary tip for
    # the night's floor and stays in credit tips, exactly like the gratuity
    # service charge stays in auto-gratuity (2026-09-01). Both supersede the
    # 2026-08-29 rule that pulled an event ticket's own tip money out of the
    # daily pools. At Tavern Law the whole night is one pool, so this moves
    # nothing between people — it is which line the money is reported on.
    ev_ids = event["order_ids"]
    ev_tips = extract_event_tips(orders, payments, ev_ids,
                                 settings["gratuity_service_charge"],
                                 settings["house_service_charges"])
    tips = extract_credit_tips(payments)
    # An event ticket's gratuity service charge is NOT excluded (owner
    # 2026-09-01): a service charge is wages wherever it was rung, so it
    # belongs on the auto-gratuity line and keeps that line reconcilable
    # against the point-of-sale. Only the ticket's card TIPS move to the
    # event, which is why credit tips above still exclude these orders.
    grat = extract_auto_gratuity(orders, settings["gratuity_service_charge"],
                                 payments,
                                 house_names=settings["house_service_charges"])
    labor = extract_timecards(
        timecards, emp_by_tmid, business_day,
        settings_store.windows_by_weekday(settings), venue["timezone"],
        settings_store.rounding_increment(settings),
        job_roles=settings_store.tl_job_roles(settings),
        door_weight=settings_store.tl_door_weight(settings),
    )

    # Deposits the manager has already attached to this day. They are the
    # party's gratuity, rung days earlier, so they can only be resolved from
    # what other days pulled — never re-fetched here.
    attached = attached_deposits(conn, venue["id"], business_day)

    issues = food["issues"] + labor["issues"] + grat.get("issues", [])
    labor_blocked = any(i.get("severity") == "blocking" for i in labor["issues"])
    values = {
        "food_sales_cents": food["food_sales_cents"],
        "credit_tips_cents": tips["credit_tips_cents"],
        "auto_gratuity_cents": grat["auto_gratuity_cents"],
        "event_food_sales_cents": event["event_food_cents"],
        # the deposit only; the ticket's own card tip is in credit tips above
        "event_tips_cents": sum(d["gross_cents"] for d in attached),
    }
    if not labor_blocked:
        values.update({
            "cash_tips_cents": labor["cash_tips_cents"],
            "boh_worked": labor["boh_worked"],
            "foh_hours": labor["foh_hours"],
            "foh_role_weights": labor["foh_role_weights"],
        })

    return {
        "pulled_at": utcnow(),
        "pulled_by": user_id,
        "values": values,
        "issues": issues,
        "raw": {
            "food_lines": food["lines"],
            "payments": tips["payments"],
            "service_charges": grat["charges"],
            "held_out_charges": grat.get("held_out", []),
            "timecards": labor["timecards"],
            "event_food_lines": event["event_food_lines"],
            "event_other_lines": event["other_lines"],
            "event_other_cents": event["other_cents"],
            "event_ticket_tips": ev_tips["lines"],
            "event_ticket_tips_cents": ev_tips["event_tips_cents"],
            "event_deposits_found": event["deposits"],
            "event_deposits_attached": attached,
            "counts": {"payments": len(payments), "orders": len(orders),
                       "timecards": len(timecards)},
        },
    }


def deposit_ledger(conn: sqlite3.Connection, venue_id: int,
                   since: date) -> list[dict]:
    """Every event deposit this venue has pulled since `since`, each marked
    with the day it is attached to (or None).

    Deposits are discovered by the ordinary daily pull and read back from
    storage rather than re-fetched: a 90-day Orders search would be ~90 API
    pages, far too slow for a screen, and every day that matters has been
    pulled anyway. A day never pulled simply contributes nothing — its
    deposits are not invented.
    """
    rows = conn.execute(
        "SELECT date, inputs_json, square_json FROM day"
        " WHERE venue_id = ? AND date >= ? ORDER BY date",
        (venue_id, since.isoformat()),
    ).fetchall()
    found: dict[str, dict] = {}
    claimed: dict[str, str] = {}
    for r in rows:
        for did in (json.loads(r["inputs_json"]).get("event_deposit_ids") or []):
            claimed[did] = r["date"]
        if not r["square_json"]:
            continue
        for d in (json.loads(r["square_json"]).get("raw", {})
                  .get("event_deposits_found") or []):
            found.setdefault(d["deposit_id"], {**d, "rung_on": r["date"]})
    return [{**d, "attached_to": claimed.get(did)}
            for did, d in sorted(found.items(), key=lambda kv: kv[1]["rung_on"])]


def unpulled_dates(conn: sqlite3.Connection, venue_id: int,
                   since: date, until: date) -> list[str]:
    """Days in [since, until] this venue has never pulled from Square.

    `deposit_ledger` reads deposits back from what the daily pull stored, so a
    day never pulled contributes none — and a list with rows in it looks
    complete whether or not anything is missing. Tavern Law pulled through
    10/18, jumped to 10/31, and the two deposits rung on 10/19 for that night
    simply were not offered. The gap has to be stated, not inferred.
    """
    have = {r["date"] for r in conn.execute(
        "SELECT date FROM day WHERE venue_id = ? AND date BETWEEN ? AND ?"
        " AND square_json IS NOT NULL",
        (venue_id, since.isoformat(), until.isoformat()),
    ).fetchall()}
    out, d = [], since
    while d <= until:
        if d.isoformat() not in have:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


def attached_deposits(conn: sqlite3.Connection, venue_id: int,
                      business_day: date) -> list[dict]:
    """The deposits attached to one day, resolved to amounts."""
    row = conn.execute(
        "SELECT inputs_json FROM day WHERE venue_id = ? AND date = ?",
        (venue_id, business_day.isoformat()),
    ).fetchone()
    wanted = set((json.loads(row["inputs_json"]).get("event_deposit_ids") or [])
                 if row else ())
    if not wanted:
        return []
    ledger = deposit_ledger(conn, venue_id, business_day - timedelta(days=400))
    return [d for d in ledger if d["deposit_id"] in wanted]


def _pull_values_lf(payments, orders, timecards, emp_by_tmid,
                    settings, user_id) -> dict:
    """PERCENT_TIPOUT pull: per-server tip attribution + full-shift hours.
    No food-sales/category mapping (not part of the LF model, M5 §4) and no
    tippable-window clipping (M5 §3)."""
    tips = extract_server_tips(payments, emp_by_tmid)
    labor = extract_lf_timecards(timecards, emp_by_tmid)
    grat = extract_auto_gratuity(orders, settings["gratuity_service_charge"], payments)

    issues = tips["issues"] + labor["issues"]
    # blocking issues from either source suppress all labor/tip fields
    blocked = any(i["severity"] == "blocking" for i in issues)
    values = {"auto_gratuity_cents": grat["auto_gratuity_cents"]}
    if not blocked:
        values.update({
            "server_tips": tips["server_tips"],
            "server_cash_tips": labor["server_cash_tips"],
            "hours": labor["hours"],
            "unattributed_tips_cents": tips["unattributed_tips_cents"],
        })

    return {
        "pulled_at": utcnow(),
        "pulled_by": user_id,
        "values": values,
        "issues": issues,
        "raw": {
            "payments": tips["payments"],
            "service_charges": grat["charges"],
            "timecards": labor["timecards"],
            "counts": {"payments": len(payments), "orders": len(orders),
                       "timecards": len(timecards)},
        },
    }


# ---------- nightly sync ----------

def seconds_until_hour(now: datetime, hour: int) -> float:
    """Seconds from `now` (tz-aware, venue tz) until the next occurrence of
    `hour`:00 local."""
    target = now.replace(hour=hour, minute=0, second=0, microsecond=0)
    if target <= now:
        target += timedelta(days=1)
    return (target - now).total_seconds()


def nightly_target_day(now: datetime) -> date:
    """The nightly job syncs the *prior* business day."""
    return now.date() - timedelta(days=1)


def should_auto_sync(day_row: sqlite3.Row | None) -> bool:
    """Skip days a human already finalized; drafts and untouched days sync."""
    return day_row is None or day_row["status"] != "finalized"


def _event_bartender(shifts: list[dict], window: dict) -> tuple[dict | None, list[dict]]:
    """Who tended bar during the event, and for how many of their hours.

    Poquitos has no Event Bartender job, so the bartender on duty covers a
    private event on an ordinary Bartender clock-in (owner 2026-08-28). Any
    bartender whose shift overlaps the event window is a candidate; when
    exactly one does, they are drafted automatically. When more than one does,
    nobody is drafted and the manager is asked to say which — the app must not
    guess who was behind the event bar.

    The hours returned are the overlap only. The rest of the shift stays in
    the daily pool, so the bartender earns from both.
    """
    start, end = _iso(window["start_at"]), _iso(window["end_at"])
    candidates = []
    for sh in shifts:
        if sh.get("role") != "BARTENDER" or not sh.get("start_at") or not sh.get("end_at"):
            continue
        overlap = (min(_iso(sh["end_at"]), end).timestamp()
                   - max(_iso(sh["start_at"]), start).timestamp())
        if overlap <= 0:
            continue
        hours = float((Decimal(round(overlap)) / 3600).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP))
        # never credit more event hours than the shift actually holds
        hours = min(hours, float(sh["hours"]))
        if hours <= 0:
            continue
        candidates.append({"employee_id": sh["employee_id"],
                           "name": sh.get("name") or str(sh["employee_id"]),
                           "hours": hours})
    candidates.sort(key=lambda c: c["name"])
    return (candidates[0] if len(candidates) == 1 else None), candidates


def _pull_values_poq(payments, orders, timecards, emp_by_tmid, settings,
                     venue, user_id) -> dict:
    """POINTS_HOURS (Poquitos): card tips, auto-gratuity, and one shift per
    timecard carrying the Square job chosen at clock-in. No food sales — the
    pool is a straight 80/20 of tips, not a % of food."""
    # A private event is whatever the shared "Event Host" pin rang (owner
    # 2026-08-28). Pull it out FIRST: its 20% service charge is an
    # AUTO_GRATUITY like any other, so without this the event's money would be
    # distributed to the daily pool and the event's own staff would get
    # nothing — which is exactly what happened to 2026-08-17.
    event_tmid = str(settings.get("poq_event_logon_tmid") or "")
    house_names = settings.get("house_service_charges") or []
    labor = extract_timecards_poq(
        timecards, emp_by_tmid, venue["timezone"],
        # unused by this extractor: Poquitos keeps hours as Square reports
        # them (2dp, nearest) rather than rounding to an increment
        Decimal("0"),
        settings_store.poq_job_roles(settings),
        ignore_tmids=[event_tmid] if event_tmid else [],
    )
    event = extract_event_money(orders, payments, event_tmid, venue["timezone"],
                                settings["gratuity_service_charge"], house_names)
    event_source = "event_host" if event["window"] else None

    # Fallback (owner 2026-12-15): staff forgot the Event Host pin, but the
    # event's own charges and the event-job clock-ins both say there was one.
    # BOTH are required — 2026-12-10 carried an event admin fee with nobody on
    # an event job, and was rightly a regular day.
    sides = {r: v.get("side") for r, v in (settings.get("poq_roles") or {}).items()}
    event_shifts = [sh for sh in labor["shifts"] if sides.get(sh["role"]) == "EVENT"]
    if not event["window"] and event_shifts:
        marked = event_orders_by_charge(
            orders, settings.get("poq_event_charge_markers") or [])
        if marked:
            event = extract_event_money(orders, payments, "", venue["timezone"],
                                        settings["gratuity_service_charge"],
                                        house_names, order_ids=marked)
            # The ticket is often rung late (12/11's was opened at 20:44, hours
            # into the event), so its timestamps are no guide to when the event
            # ran. The event servers' own clock-ins are.
            starts = [sh["start_at"] for sh in event_shifts if sh.get("start_at")]
            ends = [sh["end_at"] for sh in event_shifts if sh.get("end_at")]
            if starts and ends:
                event["window"] = {"start_at": min(starts), "end_at": max(ends)}
            event_source = "event_charges"

    tips = extract_credit_tips(payments, exclude_order_ids=event["order_ids"])
    grat = extract_auto_gratuity(orders, settings["gratuity_service_charge"],
                                 payments, exclude_order_ids=event["order_ids"],
                                 house_names=house_names)
    # Net sales (ex tax, tip and service charge) — not part of the payout math,
    # but it is the denominator for the period's tip rate. Reproduces Square's
    # own "Total Sales" figure exactly.
    net_sales = sum(
        _amount((o.get("net_amounts") or {}).get("total_money"))
        - _amount((o.get("net_amounts") or {}).get("tax_money"))
        - _amount((o.get("net_amounts") or {}).get("tip_money"))
        - _amount((o.get("net_amounts") or {}).get("service_charge_money"))
        for o in orders
    )

    # Charges that matched nothing are reported, never silently dropped —
    # the decisions log has said so since 2026-08-29, but this model only
    # passed on the labor issues, so 12/11 and 12/12's "Event Service Charge"
    # ($1,214.80) vanished without a word.
    issues = labor["issues"] + grat["issues"]
    if event_source == "event_charges":
        issues.append({
            "severity": "warning", "code": "event_from_charges",
            "detail": [r.get("ticket_name") or r["order_id"] for r in event["orders"]],
            "blocks": []})
    blocked = {i["code"] for i in issues if i["severity"] == "blocking"}
    values = {
        "credit_tips_cents": tips["credit_tips_cents"],
        "auto_gratuity_cents": grat["auto_gratuity_cents"],
        "net_sales_cents": net_sales,
    }
    if not blocked:
        values["cash_tips_cents"] = labor["cash_tips_cents"]
        values["shifts"] = [
            {"employee_id": s["employee_id"], "role": s["role"], "hours": s["hours"]}
            for s in labor["shifts"]
        ]

    if not event["window"]:
        # Say "no event" explicitly. Leaving the fields out kept whatever an
        # earlier pull found: a day pulled as an event, then re-pulled after
        # its Event Server timecards were corrected away, would have paid the
        # charge from BOTH pools — back in the daily gratuity and still in the
        # event. Hand-typed events survive (STICKY_IF_MANUAL / override rule).
        values.update({"event_service_charge_cents": 0, "event_tips_cents": 0,
                       "event_card_cents": 0, "event_start": None,
                       "event_end": None, "event_bartender_employee_id": None,
                       "event_bartender_hours": 0.0})
    if event["window"]:
        values["event_service_charge_cents"] = event["event_service_charge_cents"]
        values["event_tips_cents"] = event["event_tips_cents"]
        values["event_card_cents"] = event["card_cents"]
        values["event_start"] = event["window"]["start_at"]
        values["event_end"] = event["window"]["end_at"]
        # Someone clocked in under the Event Bartender job (created 2026-12-15)
        # is already in the event pool at bartender points. Drafting a daily
        # bartender on top would move a second person's hours into the event
        # — and with exactly one bartender overlapping it happens silently.
        event_bar_on = any(sides.get(sh["role"]) == "EVENT"
                           and sh["role"] == "EVENT_BARTENDER"
                           for sh in labor["shifts"])
        if not blocked and event_bar_on:
            values["event_bartender_employee_id"] = None
            values["event_bartender_hours"] = 0.0
        elif not blocked:
            picked, candidates = _event_bartender(labor["shifts"], event["window"])
            values["event_bartender_employee_id"] = picked["employee_id"] if picked else None
            values["event_bartender_hours"] = picked["hours"] if picked else 0.0
            if len(candidates) > 1:
                issues.append({
                    "severity": "warning", "code": "pick_event_bartender",
                    "detail": [f"{c['name']} ({c['hours']:.2f} h on the event)"
                               for c in candidates],
                    "blocks": [],
                })
            elif not candidates:
                issues.append({"severity": "warning", "code": "no_event_bartender",
                               "detail": [], "blocks": []})
        # Charges held out of the pool. A NAMED house charge is routine — the
        # 3% admin fee is expected on every event — so it is reported as its
        # own line rather than a warning to chase. An unrecognised charge is
        # money nobody has accounted for and does want a human look.
        def _describe(c):
            pct = "" if c.get("percentage") is None else c["percentage"] + "% "
            return f"{c['name']} {pct}${c['cents'] / 100:.2f}"

        for code, want_house in (("event_house_charge", True),
                                 ("event_non_gratuity_charge", False)):
            rows = [c for c in event["other_charges"]
                    if bool(c.get("house")) is want_house]
            if rows:
                issues.append({"severity": "warning", "code": code,
                               "detail": [_describe(c) for c in rows], "blocks": []})

    return {
        "pulled_at": utcnow(),
        "pulled_by": user_id,
        "values": values,
        "issues": issues,
        "raw": {
            "payments": tips["payments"],
            "service_charges": grat["charges"],
            "event_orders": event["orders"],
            "event_other_charges": event["other_charges"],
            "event_source": event_source,
            "held_out_charges": grat["held_out"],
            "shifts": labor["shifts"],
            "counts": {"payments": len(payments), "orders": len(orders),
                       "timecards": len(timecards)},
        },
    }


def refresh_labor_shifts(conn, client, venue, business_day: date) -> list[dict]:
    """Re-fetch just the day's timecards and return (raw key, extracted rows).

    Each model stores its timecard list under a different key and extracts it
    with a different function, so the key travels with the rows rather than
    being guessed at by the caller.

    Used to backfill clock times and hourly rates onto days that were
    finalized before those were stored. Deliberately narrower than
    `pull_day`: it touches no money, so the caller can write the result onto
    a FINALIZED day without any risk of moving a locked payout.
    """
    settings = settings_store.all_settings(conn, venue["id"])
    start, end = business_day_bounds(
        business_day, ZoneInfo(venue["timezone"]),
        cutoff_minutes=settings["day_cutoff_minutes"],
    )
    timecards = client.search_timecards(start.isoformat(), end.isoformat())
    emp_rows = conn.execute(
        "SELECT l.team_member_id AS tmid, e.* FROM square_link l"
        " JOIN employee e ON e.id = l.employee_id"
        " WHERE l.venue_id = ?",
        (venue["id"],),
    ).fetchall()
    emp_by_tmid = {r["tmid"]: dict(r) for r in emp_rows}
    model = venue["tip_model"]
    if model == "POINTS_HOURS":
        labor = extract_timecards_poq(
            timecards, emp_by_tmid, venue["timezone"],
            Decimal("0"), settings_store.poq_job_roles(settings),
        )
        return "shifts", labor["shifts"]
    if model == "PERCENT_TIPOUT":
        return "timecards", extract_lf_timecards(timecards, emp_by_tmid)["timecards"]
    # the SAME arguments the day's pull uses — without the job map every
    # title reads as unmapped and the extractor returns nothing at all
    labor = extract_timecards(
        timecards, emp_by_tmid, business_day,
        settings_store.windows_by_weekday(settings), venue["timezone"],
        settings_store.rounding_increment(settings),
        job_roles=settings_store.tl_job_roles(settings),
        door_weight=settings_store.tl_door_weight(settings),
    )
    return "timecards", labor["timecards"]
