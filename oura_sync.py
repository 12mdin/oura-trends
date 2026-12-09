#!/usr/bin/env python3
"""Back up one Oura account to SQLite and keep it current on macOS."""

import argparse
import base64
from contextlib import contextmanager
from datetime import date, datetime, time, timedelta
import fcntl
from getpass import getpass
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import plistlib
import secrets
import sqlite3
import subprocess
import sys
from tempfile import NamedTemporaryFile
from time import monotonic, sleep, time as unix_time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen
import webbrowser


ROOT = Path.home() / "Library" / "Application Support" / "Personal Oura Sync"
AUTHORIZE_URL = "https://cloud.ouraring.com/oauth/authorize"
TOKEN_URL = "https://api.ouraring.com/oauth/token"
COLLECTION_URL = "https://api.ouraring.com/v2/usercollection/"
REDIRECT_URI = "http://localhost:8989/callback"
SCOPES = "daily heartrate workout tag session spo2 ring_configuration stress heart_health"
SCORE_COLLECTIONS = ("daily_sleep", "daily_activity", "daily_readiness")
TIME_SERIES = ("heartrate", "ring_battery_level")
COLLECTIONS = SCORE_COLLECTIONS + (
    "sleep", "workout", "tag", "enhanced_tag", "session", "daily_spo2",
    "sleep_time", "rest_mode_period", "ring_configuration", "daily_stress",
    "daily_resilience", "daily_cardiovascular_age", "vO2_max",
) + TIME_SERIES
INFO_PAGES = {
    "/": "Personal Oura Sync saves results from the Oura API to SQLite on its owner's Mac.",
    "/privacy": "The app stores its owner's selected Oura data and OAuth credentials locally on the Mac. "
    "It contacts Oura for authorization and data retrieval and does not transmit the stored records to another service.",
    "/terms": "This is a private project for the owner's own Oura account. Use of the Oura API is subject to Oura's terms.",
}
LABEL = "local.personal-oura-sync"


class SyncError(Exception):
    pass


class ApiError(SyncError):
    def __init__(self, status, operation, retry_after):
        super().__init__(f"Oura {operation} returned HTTP {status}.")
        self.status = status
        self.retry_after = retry_after


def request_json(url, operation, *, form=None, token=None):
    headers = {"User-Agent": "PersonalOuraSync/1.0", "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    body = None if form is None else urlencode(form).encode()
    try:
        with urlopen(Request(url, data=body, headers=headers), timeout=30) as response:
            return json.load(response)
    except HTTPError as error:
        retry_after = error.headers.get("Retry-After", "")
        error.close()
        raise ApiError(error.code, operation, retry_after) from None
    except (URLError, TimeoutError, OSError):
        raise SyncError(f"Could not contact Oura for {operation}. Check your connection and retry.") from None
    except (ValueError, UnicodeError):
        raise SyncError(f"Oura returned invalid JSON for {operation}.") from None


def write_private(path, contents):
    with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temporary_path = Path(temp.name)
        try:
            temp.write(contents)
            temp.flush()
            os.fsync(temp.fileno())
            os.replace(temporary_path, path)
        finally:
            temporary_path.unlink(missing_ok=True)


@contextmanager
def exclusive_sync():
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (ROOT / "sync.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SyncError("Another Oura sync or connection is already running.") from None
        yield


class OuraClient:
    def __init__(self, credentials):
        self.credentials = credentials

    def exchange(self, grant):
        form = {**grant, "client_id": self.credentials["client_id"],
                "client_secret": self.credentials["client_secret"]}
        try:
            result = request_json(TOKEN_URL, "token exchange", form=form)
        except ApiError as error:
            if error.status in (400, 401, 403):
                raise SyncError(f"{error} Run connect with the current client credentials to reauthorize.") from None
            raise
        try:
            self.credentials.update(access_token=result["access_token"],
                                    refresh_token=result["refresh_token"],
                                    expires_at=unix_time() + int(result["expires_in"]))
        except (KeyError, TypeError, ValueError):
            raise SyncError("Oura returned an incomplete token response. Run connect again.") from None

    def save(self):
        write_private(ROOT / "credentials.json", json.dumps(self.credentials).encode())

    def refresh(self):
        self.exchange({"grant_type": "refresh_token", "refresh_token": self.credentials["refresh_token"]})
        # Refresh tokens rotate. Persist the replacement before making any further API calls.
        self.save()

    def get(self, collection, params=None):
        url = COLLECTION_URL + collection
        if params:
            url += "?" + urlencode(params)
        if self.credentials["expires_at"] <= unix_time() + 60:
            self.refresh()
        refreshed = False
        for attempt in range(4):
            try:
                return request_json(url, collection, token=self.credentials["access_token"])
            except ApiError as error:
                if attempt == 3:
                    raise
                if error.status == 401 and not refreshed:
                    self.refresh()
                    refreshed = True
                    continue
                if error.status not in (429, 500, 502, 503, 504):
                    raise
                delay = int(error.retry_after) if error.retry_after.isdecimal() else 2 ** attempt
                if delay > 30:
                    raise
                sleep(delay)


def authorization_code(client_id, include_profile):
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    scopes = SCOPES + (" personal email" if include_profile else "")
    auth_url = AUTHORIZE_URL + "?" + urlencode({
        "client_id": client_id, "response_type": "code", "redirect_uri": REDIRECT_URI,
        "scope": scopes, "state": state, "code_challenge": challenge, "code_challenge_method": "S256",
    })
    result = {}

    class Callback(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass  # The URL contains the one-time code.

        def do_GET(self):
            target = urlsplit(self.path)
            if target.path in INFO_PAGES:
                status, message = 200, INFO_PAGES[target.path]
            elif target.path != "/callback":
                status, message = 404, "Page not found."
            else:
                query = parse_qs(target.query)
                returned_state = query.get("state", [""])[0]
                if not secrets.compare_digest(returned_state.encode(), state.encode()):
                    status, message = 400, "The authorization session did not match. Return to Terminal."
                elif "code" not in query or "error" in query:
                    result["denied"] = True
                    status, message = 400, "Oura did not grant access. Return to Terminal."
                else:
                    result["code"] = query["code"][0]
                    status, message = 200, "Authorization received. Return to Terminal for the connection result."
            body = message.encode()
            self.send_response(status)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with HTTPServer(("127.0.0.1", 8989), Callback) as server:
        server.timeout = 1
        print("Review and authorize access in your browser. If it does not open, visit this URL:", flush=True)
        print(auth_url, flush=True)
        webbrowser.open(auth_url)
        deadline = monotonic() + 300
        while not result and monotonic() < deadline:
            server.handle_request()
    if "code" not in result:
        raise SyncError("Authorization was declined or timed out. Run connect to try again.")
    return result["code"], verifier


def connect(include_profile):
    if not sys.stdin.isatty():
        raise SyncError("Run connect from an interactive Terminal so the client secret stays hidden.")
    client_id = input("Oura client ID: ").strip()
    client_secret = getpass("Oura client secret: ").strip()
    if not client_id or not client_secret:
        raise SyncError("Both client ID and client secret are required.")
    client = OuraClient(dict(client_id=client_id, client_secret=client_secret,
                             include_profile=include_profile))
    code, verifier = authorization_code(client_id, include_profile)
    client.exchange({"grant_type": "authorization_code", "code": code, "code_verifier": verifier,
                     "redirect_uri": REDIRECT_URI})
    # The profile endpoint returns the account ID even without profile scopes.
    profile = request_json(COLLECTION_URL + "personal_info", "account verification",
                           token=client.credentials["access_token"])
    account_id = profile.get("id")
    if not account_id:
        raise SyncError("Oura did not return an account ID.")
    previous = ROOT / "credentials.json"
    if previous.exists() and json.loads(previous.read_text())["account_id"] != account_id:
        raise SyncError("This database is already paired with a different Oura account.")
    client.credentials["account_id"] = account_id
    client.save()
    print("Oura connected. Run sync to download your history.")


SCHEMA = """
CREATE TABLE IF NOT EXISTS records (
    collection TEXT NOT NULL,
    record_id TEXT NOT NULL,
    day TEXT,
    score INTEGER,
    payload TEXT NOT NULL,
    PRIMARY KEY (collection, record_id)
);
CREATE INDEX IF NOT EXISTS records_by_day ON records (collection, day);
CREATE TABLE IF NOT EXISTS sync_progress (
    collection TEXT PRIMARY KEY,
    through_day TEXT NOT NULL
);
CREATE VIEW IF NOT EXISTS daily_scores AS
SELECT day,
       MAX(CASE WHEN collection = 'daily_sleep' THEN score END) AS sleep_score,
       MAX(CASE WHEN collection = 'daily_activity' THEN score END) AS activity_score,
       MAX(CASE WHEN collection = 'daily_readiness' THEN score END) AS readiness_score
FROM records
WHERE collection IN ('daily_sleep', 'daily_activity', 'daily_readiness')
GROUP BY day;
"""


def save_records(db, collection, records):
    for record in records:
        day = record.get("day") or record.get("start_day")
        record_id = record.get("id")
        if collection in SCORE_COLLECTIONS:
            record_id = day
        if collection in TIME_SERIES:
            stamp = record.get("timestamp_unix") or record.get("timestamp")
            record_id = f"{stamp}/{record.get('source', '')}" if stamp is not None else None
            day = (record.get("timestamp") or "")[:10] or None
        if record_id is None:
            raise SyncError(f"Oura returned a {collection} record without an identifier.")
        db.execute("""
            INSERT INTO records (collection, record_id, day, score, payload) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (collection, record_id) DO UPDATE SET
                day = excluded.day, score = excluded.score, payload = excluded.payload
        """, (collection, record_id, day, record.get("score"), json.dumps(record)))


def pull_pages(client, db, collection, params):
    params = dict(params)
    seen_tokens = set()
    count = 0
    with db:
        while True:
            page = client.get(collection, params)
            records = page.get("data")
            if not isinstance(records, list):
                raise SyncError(f"Oura returned an unexpected {collection} response.")
            save_records(db, collection, records)
            count += len(records)
            next_token = page.get("next_token")
            if not next_token:
                return count
            if next_token in seen_tokens:
                raise SyncError(f"Oura repeated a pagination token for {collection}.")
            seen_tokens.add(next_token)
            params["next_token"] = next_token


def sync_collection(client, db, collection, since, today):
    if collection == "personal_info":
        with db:
            save_records(db, collection, [client.get(collection)])
        return 1
    if collection == "ring_configuration":
        return pull_pages(client, db, collection, {})
    progress = db.execute("SELECT through_day FROM sync_progress WHERE collection = ?", (collection,)).fetchone()
    start = since or (date.fromisoformat(progress[0]) - timedelta(days=7) if progress else today - timedelta(days=119))
    count = 0
    while start <= today:
        end = min(today + timedelta(days=1), start + timedelta(days=28))
        if collection in TIME_SERIES:
            params = {name: datetime.combine(day, time.min).astimezone().isoformat()
                      for name, day in [("start_datetime", start), ("end_datetime", end)]}
        else:
            params = {"start_date": start.isoformat(), "end_date": end.isoformat()}
        count += pull_pages(client, db, collection, params)
        with db:
            db.execute("""
                INSERT INTO sync_progress (collection, through_day) VALUES (?, ?)
                ON CONFLICT (collection) DO UPDATE SET through_day = MAX(through_day, excluded.through_day)
            """, (collection, (end - timedelta(days=1)).isoformat()))
        start = end
    return count


def sync(since):
    credentials = ROOT / "credentials.json"
    if not credentials.is_file():
        raise SyncError("Connect your Oura account first with the connect command.")
    today = date.today()
    if since and since > today:
        raise SyncError("The backfill start date is in the future.")
    client = OuraClient(json.loads(credentials.read_text()))
    collections = COLLECTIONS + (("personal_info",) if client.credentials["include_profile"] else ())
    failed = False
    with sqlite3.connect(ROOT / "oura.sqlite3") as db:
        db.executescript(SCHEMA)
        for collection in collections:
            try:
                count = sync_collection(client, db, collection, since, today)
                print(f"{collection}: {count} records received", flush=True)
            except ApiError as error:
                if error.status == 403 and collection not in SCORE_COLLECTIONS:
                    print(f"{collection}: access unavailable for this account or authorization", file=sys.stderr)
                    continue
                if error.status == 403:
                    raise SyncError(f"{error} Check the Daily permission and your Oura membership.") from None
                if error.status in (401, 429):
                    raise
                print(error, file=sys.stderr)
                failed = True
    if failed:
        raise SyncError("Some collections did not finish. The next run will retry those dates.")


def launch_agent(remove=False):
    if sys.platform != "darwin":
        raise SyncError("The automatic schedule uses macOS launchd.")
    directory = Path.home() / "Library" / "LaunchAgents"
    plist = directory / f"{LABEL}.plist"
    domain = f"gui/{os.getuid()}"
    service = f"{domain}/{LABEL}"
    launchctl = "/bin/launchctl"
    loaded = subprocess.run([launchctl, "print", service], capture_output=True).returncode == 0
    if remove:
        if loaded:
            subprocess.run([launchctl, "bootout", service], check=True)
        plist.unlink(missing_ok=True)
        print("Daily schedule removed.")
        return
    if not (ROOT / "credentials.json").is_file():
        raise SyncError("Connect your Oura account before installing the schedule.")
    script = ROOT / "oura_sync.py"
    write_private(script, Path(__file__).read_bytes())
    directory.mkdir(parents=True, exist_ok=True)
    write_private(plist, plistlib.dumps({
        "Label": LABEL,
        "ProgramArguments": [sys.executable, str(script), "sync"],
        "RunAtLoad": True,
        "StartCalendarInterval": {"Hour": 12, "Minute": 0},
        "StandardOutPath": str(ROOT / "sync.log"),
        "StandardErrorPath": str(ROOT / "sync-errors.log"),
        "Umask": 0o077,
    }))
    if not loaded:
        subprocess.run([launchctl, "bootstrap", domain, str(plist)], check=True)
    subprocess.run([launchctl, "print", service], stdout=subprocess.DEVNULL, check=True)
    print("Daily Oura sync is registered for noon in your Mac's time zone.")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    auth = commands.add_parser("connect", help="authorize your Oura account")
    auth.add_argument("--include-profile", action="store_true", help="also request profile and email data")
    run = commands.add_parser("sync", help="pull new or revised data into SQLite")
    run.add_argument("--since", type=date.fromisoformat, metavar="YYYY-MM-DD", help="backfill from an earlier date")
    commands.add_parser("install", help="register the daily macOS schedule")
    commands.add_parser("uninstall", help="remove the macOS schedule")
    args = parser.parse_args()
    try:
        if args.command == "connect":
            with exclusive_sync():
                connect(args.include_profile)
        elif args.command == "sync":
            with exclusive_sync():
                sync(args.since)
        else:
            launch_agent(remove=args.command == "uninstall")
    except (SyncError, OSError, sqlite3.Error, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
