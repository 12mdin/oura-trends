#!/usr/bin/env python3
"""Create a GitHub Pages bundle with fictional Oura records."""

import argparse
from contextlib import closing
from datetime import date, timedelta
import json
import math
from pathlib import Path
from random import Random
import sqlite3

from oura_dashboard import ASSETS, PAGE_SIZE, trend_data
from oura_sync import SCHEMA


def synthetic_records():
    random = Random(731)
    first = date(2025, 2, 3)
    for offset in range(90):
        if 25 <= offset <= 39 or 61 <= offset <= 69:
            continue
        day = (first + timedelta(days=offset)).isoformat()
        cycle = math.sin(offset / 5.0)
        rhythm = math.cos(offset / 12.0)

        activity_score = round(84 + 7 * rhythm + random.uniform(-8, 8))
        steps = round(8100 + 2400 * rhythm + random.uniform(-3400, 3300))
        yield "daily_activity", day, {
            "score": activity_score, "steps": steps, "active_calories": round(steps / 20),
            "low_activity_time": steps * 2, "medium_activity_time": steps // 3,
            "high_activity_time": random.randrange(0, 35) * 60,
        }

        if offset % 13 != 4:
            sleep_score = round(80 + 7 * cycle + random.uniform(-7, 7))
            seconds = round(26300 + 2100 * cycle + random.uniform(-3700, 3200))
            deep = round(seconds * random.uniform(0.14, 0.22))
            rem = round(seconds * random.uniform(0.19, 0.26))
            yield "daily_sleep", day, {"score": sleep_score}
            yield "sleep", day, {
                "type": "long_sleep", "total_sleep_duration": seconds, "deep_sleep_duration": deep,
                "rem_sleep_duration": rem, "light_sleep_duration": seconds - deep - rem,
                "efficiency": random.randrange(81, 98), "latency": random.randrange(6, 30) * 60,
                "average_hrv": round(51 + 9 * cycle + random.uniform(-7, 7)),
                "lowest_heart_rate": round(53 - 4 * cycle + random.uniform(-3, 3)),
            }
            yield "daily_readiness", day, {
                "score": round(83 + 5 * cycle + 3 * rhythm + random.uniform(-6, 6)),
                "temperature_deviation": round(cycle * 0.21 + random.uniform(-0.16, 0.16), 2),
            }
            yield "daily_spo2", day, {"spo2_percentage": {"average": round(random.uniform(95.8, 99.6), 1)}}

        yield "daily_stress", day, {"stress_high": random.randrange(0, 13) * 900,
                                    "recovery_high": random.randrange(1, 9) * 900}
        yield "daily_cardiovascular_age", day, {"vascular_age": round(35 + 2 * rhythm)}
        if offset % 7 in (1, 4):
            yield "workout", day, {"activity": random.choice(("walking", "cycling", "strength training"))}
        for hour in (3, 9, 15, 21):
            timestamp = f"{day}T{hour:02}:00:00+00:00"
            yield "heartrate", day, {"timestamp": timestamp, "bpm": random.randrange(53, 86),
                                     "source": "sleep" if hour == 3 else "awake"}
        yield "ring_battery_level", day, {"timestamp": f"{day}T08:00:00+00:00", "level": random.randrange(21, 50)}
        yield "ring_battery_level", day, {"timestamp": f"{day}T20:00:00+00:00", "level": random.randrange(53, 101)}

    yield "ring_configuration", None, {"hardware_type": "demo", "color": "silver", "size": 9}


def sample_data():
    # Build entirely in memory. No local account, database, or credentials are used.
    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        db.executescript(SCHEMA)
        for index, (collection, day, record) in enumerate(synthetic_records()):
            record_id = f"demo-{index:05}"
            record = {"id": record_id, **record}
            if day:
                record["day"] = day
            db.execute("INSERT INTO records VALUES (?, ?, ?, ?, ?)",
                       (collection, record_id, day, record.get("score"), json.dumps(record)))
        trends = trend_data(db, "all")
        records = {}
        for row in db.execute("SELECT collection, day, payload FROM records ORDER BY day DESC, record_id DESC"):
            records.setdefault(row["collection"], []).append({"day": row["day"], "payload": json.loads(row["payload"])})
    return {"trends": trends, "records": records, "page_size": PAGE_SIZE}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ASSETS.parent / "docs")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for filename in ("dashboard.css", "dashboard.js", "charts.js"):
        (args.output / filename).write_bytes((ASSETS / filename).read_bytes())
    markup = (ASSETS / "index.html").read_text(encoding="utf-8")
    markup = markup.replace("<body>", '<body data-mode="demo">').replace("<title>Oura Trends</title>", "<title>Oura Trends Demo</title>")
    (args.output / "index.html").write_text(markup, encoding="utf-8")
    (args.output / "demo-data.json").write_text(json.dumps(sample_data(), separators=(",", ":")), encoding="utf-8")
    (args.output / ".nojekyll").touch()
    print(f"Built synthetic demo in {args.output}")


if __name__ == "__main__":
    main()
