#!/usr/bin/env python3
"""Open a private, read-only dashboard for the local Oura database."""

import argparse
from contextlib import closing
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3
from urllib.parse import parse_qs, urlsplit

from oura_sync import ROOT


ASSETS = Path(__file__).resolve().parent / "dashboard"
DATABASE = ROOT / "oura.sqlite3"
PAGE_SIZE = 25
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/dashboard.css": ("dashboard.css", "text/css; charset=utf-8"),
    "/dashboard.js": ("dashboard.js", "text/javascript; charset=utf-8"),
    "/charts.js": ("charts.js", "text/javascript; charset=utf-8"),
}


def day_range(db, period):
    if period not in ("7", "30", "90", "all"):
        raise ValueError("Choose 7, 30, 90, or all days.")
    first, last = db.execute("SELECT MIN(day), MAX(day) FROM records").fetchone()
    if first and period != "all":
        start = date.fromisoformat(last) - timedelta(days=int(period) - 1)
        first = max(first, start.isoformat())
    return first, last


def number(payload, key, divisor=1):
    value = payload.get(key)
    return value / divisor if isinstance(value, (int, float)) else None


def trend_data(db, period):
    first, last = day_range(db, period)
    coverage = [dict(row) for row in db.execute("""
        SELECT collection, COUNT(*) AS total, MIN(day) AS first_day, MAX(day) AS last_day,
               SUM(CASE WHEN day BETWEEN ? AND ? OR day IS NULL THEN 1 ELSE 0 END) AS in_range
        FROM records GROUP BY collection ORDER BY collection
    """, (first, last))]
    data = {"start": first, "end": last, "coverage": coverage, "days": []}
    if not first:
        return data

    start, end = date.fromisoformat(first), date.fromisoformat(last)
    days = {}
    for offset in range((end - start).days + 1):
        day = (start + timedelta(days=offset)).isoformat()
        days[day] = {"day": day}

    for row in db.execute("SELECT * FROM daily_scores WHERE day BETWEEN ? AND ?", (first, last)):
        days[row["day"]].update(dict(row))

    # Keep the primary overnight sleep separate from naps and deleted periods.
    for row in db.execute("""
        WITH nights AS (
            SELECT day, payload, ROW_NUMBER() OVER (
                PARTITION BY day ORDER BY json_extract(payload, '$.total_sleep_duration') DESC, record_id
            ) AS position
            FROM records WHERE collection = 'sleep' AND day BETWEEN ? AND ?
                AND json_extract(payload, '$.type') = 'long_sleep'
        )
        SELECT day, payload FROM nights WHERE position = 1
    """, (first, last)):
        sleep = json.loads(row["payload"])
        days[row["day"]].update(
            sleep_hours=number(sleep, "total_sleep_duration", 3600),
            deep_hours=number(sleep, "deep_sleep_duration", 3600),
            light_hours=number(sleep, "light_sleep_duration", 3600),
            rem_hours=number(sleep, "rem_sleep_duration", 3600),
            sleep_efficiency=number(sleep, "efficiency"),
            sleep_latency=number(sleep, "latency", 60),
            sleep_hrv=number(sleep, "average_hrv"),
            lowest_sleep_hr=number(sleep, "lowest_heart_rate"),
        )

    for row in db.execute("""
        SELECT day, collection, payload FROM records WHERE day BETWEEN ? AND ? AND collection IN (
            'daily_activity', 'daily_readiness', 'daily_stress', 'daily_spo2',
            'daily_cardiovascular_age', 'daily_resilience', 'vO2_max'
        ) ORDER BY day, record_id
    """, (first, last)):
        metrics = days[row["day"]]
        payload = json.loads(row["payload"])
        collection = row["collection"]
        if collection == "daily_activity":
            metrics.update(steps=number(payload, "steps"), active_calories=number(payload, "active_calories"),
                           low_activity=number(payload, "low_activity_time", 60),
                           medium_activity=number(payload, "medium_activity_time", 60),
                           high_activity=number(payload, "high_activity_time", 60), workouts=0)
        elif collection == "daily_readiness":
            metrics["temperature_deviation"] = number(payload, "temperature_deviation")
        elif collection == "daily_stress":
            metrics.update(stress=number(payload, "stress_high", 60), recovery=number(payload, "recovery_high", 60))
        elif collection == "daily_spo2":
            metrics["spo2"] = number(payload.get("spo2_percentage") or {}, "average")
        elif collection == "daily_cardiovascular_age":
            metrics["vascular_age"] = number(payload, "vascular_age")
        elif collection == "daily_resilience":
            metrics["resilience"] = payload.get("level")
        elif collection == "vO2_max":
            metrics["vo2_max"] = number(payload, "vo2_max")

    for row in db.execute("""
        SELECT day,
            AVG(CASE WHEN collection = 'heartrate' THEN json_extract(payload, '$.bpm') END) AS heart_rate,
            MIN(CASE WHEN collection = 'ring_battery_level' THEN json_extract(payload, '$.level') END) AS battery_low,
            MAX(CASE WHEN collection = 'ring_battery_level' THEN json_extract(payload, '$.level') END) AS battery_high,
            COUNT(CASE WHEN collection = 'workout' THEN 1 END) AS workouts
        FROM records WHERE collection IN ('heartrate', 'ring_battery_level', 'workout')
            AND day BETWEEN ? AND ? GROUP BY day
    """, (first, last)):
        metrics = days[row["day"]]
        metrics.update(heart_rate=row["heart_rate"], battery_low=row["battery_low"], battery_high=row["battery_high"])
        if row["workouts"]:
            metrics["workouts"] = row["workouts"]

    data["days"] = list(days.values())
    return data


def collection_data(db, period, collection, page):
    first, last = day_range(db, period)
    selected = (collection, first, last)
    total, = db.execute("""
        SELECT COUNT(*) FROM records WHERE collection = ? AND (day BETWEEN ? AND ? OR day IS NULL)
    """, selected).fetchone()
    pages = max(1, (total + PAGE_SIZE - 1) // PAGE_SIZE)
    page = min(page, pages)
    records = db.execute("""
        SELECT day, payload FROM records WHERE collection = ? AND (day BETWEEN ? AND ? OR day IS NULL)
        ORDER BY day DESC, record_id DESC LIMIT ? OFFSET ?
    """, (*selected, PAGE_SIZE, (page - 1) * PAGE_SIZE))
    return {"total": total, "page": page, "pages": pages,
            "records": [{"day": row["day"], "payload": json.loads(row["payload"])} for row in records]}


class DashboardHandler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def respond(self, body, mime, status=200):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; "
                         "connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

    def json_response(self, data, status=200):
        self.respond(json.dumps(data, separators=(",", ":")).encode(), "application/json", status)

    def do_GET(self):
        port = self.server.server_port
        if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            self.json_response({"error": "Use the local dashboard address."}, 403)
            return
        url = urlsplit(self.path)
        if url.path in STATIC_FILES:
            filename, mime = STATIC_FILES[url.path]
            self.respond((ASSETS / filename).read_bytes(), mime)
            return
        if url.path not in ("/api/trends", "/api/records"):
            self.json_response({"error": "Page not found."}, 404)
            return

        params = parse_qs(url.query)
        period = params.get("period", ["90"])[0]
        try:
            with closing(sqlite3.connect(DATABASE.as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
                db.row_factory = sqlite3.Row
                db.execute("BEGIN")
                if url.path == "/api/trends":
                    data = trend_data(db, period)
                else:
                    collection = params.get("collection", [""])[0]
                    page = int(params.get("page", ["1"])[0])
                    if page < 1 or not collection:
                        raise ValueError("Choose a collection and a positive page number.")
                    data = collection_data(db, period, collection, page)
        except ValueError as error:
            self.json_response({"error": str(error)}, 400)
            return
        except sqlite3.OperationalError:
            message = ("The Oura database is temporarily unavailable. Try refreshing in a moment."
                       if DATABASE.is_file() else "Run an Oura sync first to create the local database.")
            self.json_response({"error": message}, 503)
            return
        self.json_response(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765, help="local HTTP port (default 8765)")
    args = parser.parse_args()
    try:
        with ThreadingHTTPServer(("127.0.0.1", args.port), DashboardHandler) as server:
            print(f"Oura Trends is available at http://127.0.0.1:{server.server_port}", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    except (OSError, OverflowError) as error:
        parser.exit(1, f"Could not start the dashboard. {error}\n")


if __name__ == "__main__":
    main()
