#!/usr/bin/env python3
"""Serve the dashboard and a fixed set of public data feeds on loopback only."""

import argparse
import csv
import io
import json
import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parent
RESOURCE = "f93d1835-75bc-43e5-84ad-12472b180a98"
ELEXON = "https://data.elexon.co.uk/bmrs/api/v1/"
NESO_SQL = "https://api.neso.energy/api/3/action/datastore_search_sql?"
RENEWABLE_FORECAST = "db6c038f-98af-4570-ab60-24d71ebd0ae5"
RESERVE_OUTLOOK = "0eede912-8820-4c66-a58a-f7436d36b95f"
REPD_METADATA = ("https://www.gov.uk/api/content/government/publications/"
                 "renewable-energy-planning-database-quarterly-extract")
REPD_ASSET = re.compile(r"https://assets\.publishing\.service\.gov\.uk/media/[0-9a-f]{24}/[\w.-]+\.csv", re.ASCII)
REPD_TECHNOLOGIES = ("Solar Photovoltaics", "Wind Onshore", "Wind Offshore", "Battery")
REPD_COUNTRIES = ("England", "Scotland", "Wales", "Northern Ireland")
REPD_STAGES = ("Operational", "Under Construction", "Awaiting Construction")
MAX_BYTES = 12_000_000
CACHE = {}
LOCK = threading.Lock()
UPSTREAM_LIMIT = threading.BoundedSemaphore(4)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise HTTPError(req.full_url, code, "Upstream redirects are not followed", headers, fp)


def history_sql(days, embedded=False, now=None):
    if embedded:
        return f'SELECT * FROM "{RESOURCE}" ORDER BY "DATETIME" DESC LIMIT 1'
    if days not in (1, 7, 30, 365):
        raise ValueError("Unsupported history window")
    now = now or datetime.now(timezone.utc)
    start = (now - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%S")
    fields = ("GAS", "WIND", "WIND_EMB", "SOLAR", "GENERATION", "NUCLEAR",
              "HYDRO", "BIOMASS", "COAL", "IMPORTS", "STORAGE", "OTHER", "CARBON_INTENSITY")
    if days > 7:
        columns = 'date_trunc(\'day\', "DATETIME") AS "DATETIME", ' + ", ".join(
            f'AVG("{field}") AS "{field}"' for field in fields)
        group = 'GROUP BY date_trunc(\'day\', "DATETIME") '
    else:
        columns = '"DATETIME", ' + ", ".join(f'"{field}"' for field in fields)
        group = ""
    return (f'SELECT {columns} FROM "{RESOURCE}" WHERE "DATETIME" >= \'{start}\' '
            f'{group}ORDER BY "DATETIME" ASC LIMIT 1500')


def upstream_url(feed, days=1, now=None, settlement_day=None):
    now = now or datetime.now(timezone.utc)
    iso = lambda value: value.isoformat().replace("+00:00", "Z")
    query = {"from": iso(now - timedelta(hours=24)), "to": iso(now), "format": "json"}
    paths = {
        "fuel": "datasets/FUELINST", "frequency": "system/frequency",
        "demand": "demand/outturn/stream", "demandForecast": "forecast/demand/day-ahead/latest",
        "price": "balancing/pricing/market-index",
    }
    if feed in paths:
        if feed == "frequency":
            query["from"] = iso(now - timedelta(hours=2))
        if feed == "demandForecast":
            query["from"], query["to"] = iso(now), iso(now + timedelta(hours=36))
        return ELEXON + paths[feed] + "?" + urlencode(query)
    carbon = "https://api.carbonintensity.org.uk/"
    if feed in ("intensity", "regions"):
        return carbon + ("regional" if feed == "regions" else "intensity")
    if feed == "carbonForecast":
        return carbon + "intensity/" + now.strftime("%Y-%m-%dT%H:%MZ") + "/fw24h"
    if feed in ("history", "embedded"):
        return NESO_SQL + urlencode(
            {"sql": history_sql(days, embedded=feed == "embedded", now=now)})
    if feed == "renewableForecast":
        return NESO_SQL + urlencode({"sql": (
            'SELECT "DATE_GMT", "TIME_GMT", "EMBEDDED_WIND_FORECAST", "EMBEDDED_SOLAR_FORECAST" '
            f'FROM "{RENEWABLE_FORECAST}" ORDER BY "DATE_GMT", "TIME_GMT" LIMIT 48')})
    if feed == "reserve":
        return NESO_SQL + urlencode({"sql": (
            'SELECT "Publish Date", "Date", "Peak Demand Forecast", "OPMR total", "National Surplus" '
            f'FROM "{RESERVE_OUTLOOK}" ORDER BY "Publish Date" DESC, "Date" ASC LIMIT 48')})
    if feed == "imbalance":
        day = date.fromisoformat(settlement_day) if settlement_day is not None else now.date()
        if abs((day - now.date()).days) > 1 or (settlement_day is not None and day.isoformat() != settlement_day):
            raise ValueError("Settlement date must be a recent ISO date")
        return ELEXON + f"balancing/settlement/system-prices/{day.isoformat()}?format=json"
    if feed == "repd":
        return REPD_METADATA
    if feed == "gas":
        return "https://data.nationalgas.com/api/latest-gas-flows"
    if feed == "solar":
        return "https://api0.solar.sheffield.ac.uk/pvlive/api/v4/gsp/0"
    raise KeyError("Unknown feed")


def fetch_bytes(url, accept="application/json"):
    request = Request(url, headers={
        "User-Agent": "Mozilla/5.0 (compatible; UKPowerGridSuperMonitor/0.1; public-data-client)",
        "Accept": accept,
    })
    with UPSTREAM_LIMIT:
        with build_opener(NoRedirect).open(request, timeout=30) as response:
            content = response.read(MAX_BYTES + 1)
    if len(content) > MAX_BYTES:
        raise ValueError("Upstream response exceeded size limit")
    return content


def repd_summary(metadata):
    details = metadata.get("details", {}) if isinstance(metadata, dict) else {}
    attachments = details.get("attachments", []) if isinstance(details, dict) else []
    if not isinstance(attachments, list):
        raise ValueError("Unexpected GOV.UK attachment list")
    csv_urls = [a["url"] for a in attachments if isinstance(a, dict) and a.get("content_type") == "text/csv"
                and isinstance(a.get("url"), str) and REPD_ASSET.fullmatch(a["url"])]
    if len(csv_urls) != 1:
        raise ValueError("Expected one GOV.UK CSV attachment")
    published = metadata.get("public_updated_at")
    if not isinstance(published, str) or datetime.fromisoformat(published.replace("Z", "+00:00")).tzinfo is None:
        raise ValueError("Missing publication timestamp")
    raw = fetch_bytes(csv_urls[0], "text/csv")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252")
    csv_rows = csv.DictReader(io.StringIO(text, newline=""))
    columns = ("Ref ID", "Record Last Updated (dd/mm/yyyy)", "Country", "Technology Type",
               "Development Status (short)", "Installed Capacity (MWelec)")
    if not set(columns).issubset(csv_rows.fieldnames or []):
        raise ValueError("Unexpected renewable planning register columns")
    projects = {}
    for row in csv_rows:
        ref, updated, country, technology, stage, capacity = ((row[key] or "").strip() for key in columns)
        if not ref:
            continue
        try:
            revision = datetime.strptime(updated, "%d/%m/%Y").date()
        except ValueError:
            revision = date.min
        try:
            mw = float(capacity)
            if not math.isfinite(mw) or mw < 0:
                mw = None
        except ValueError:
            mw = None
        value = (country, technology, stage, mw)
        previous = projects.get(ref)
        if previous is None or revision > previous[0]:
            projects[ref] = (revision, value)
        elif revision == previous[0] and value != previous[1]:
            projects[ref] = (revision, None)
    groups = {}
    for _, value in projects.values():
        if value is None:
            continue
        country, technology, stage, mw = value
        if country not in REPD_COUNTRIES or technology not in REPD_TECHNOLOGIES or stage not in REPD_STAGES:
            continue
        group = groups.setdefault((country, technology, stage), {"projects": 0, "missing": 0, "mw": None})
        group["projects"] += 1
        if mw is None:
            group["missing"] += 1
        else:
            group["mw"] = (group["mw"] or 0) + mw
    if not groups:
        raise ValueError("No matching records in the renewable planning register")
    return {"published": published, "groups": [
        {"country": country, "technology": technology, "stage": stage, **group}
        for (country, technology, stage), group in sorted(groups.items())
    ]}


def fetch_feed(feed, days, settlement_day=None):
    url = upstream_url(feed, days, settlement_day=settlement_day)
    # Cache by logical feed/window, not a URL containing a changing timestamp.
    key = (feed, days if feed == "history" else url if feed == "imbalance" else 1)
    with LOCK:
        now = time.monotonic()
        for entry, (expires, _) in list(CACHE.items()):
            if expires <= now:
                del CACHE[entry]
        cached = CACHE.get(key)
        if cached:
            return cached[1]
    content = fetch_bytes(url)
    parsed = json.loads(content)
    if not isinstance(parsed, (dict, list)):
        raise ValueError("Upstream response is not a JSON object or array")
    if feed == "repd":
        content = json.dumps(repd_summary(parsed)).encode()
    with LOCK:
        CACHE[key] = (time.monotonic() + (86400 if feed == "repd" else 120), content)
    return content


class Handler(BaseHTTPRequestHandler):
    server_version = "GridMonitor/0.1"

    def log_message(self, format, *args):
        # Do not log paths, query strings or browser headers.
        print(f"Local request: {args[1] if len(args) > 1 else 'completed'}")

    def respond(self, status, content, content_type="application/json; charset=utf-8"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
                         "connect-src 'self'; img-src 'self' blob: data:; base-uri 'none'; "
                         "frame-ancestors 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(content)

    def error(self, status, text):
        self.respond(status, json.dumps({"error": text}).encode())

    def valid_client(self):
        port = self.server.server_address[1]
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if self.headers.get("Host") not in hosts:
            self.error(403, "Loopback Host header required")
            return False
        origin = self.headers.get("Origin")
        if origin is not None and origin not in {f"http://{host}" for host in hosts}:
            self.error(403, "Cross-origin requests are not allowed")
            return False
        if self.headers.get("Sec-Fetch-Site") == "cross-site" and urlsplit(self.path).path.startswith("/api/"):
            self.error(403, "Cross-site requests are not allowed")
            return False
        return True

    def do_GET(self):
        if not self.valid_client():
            return
        url = urlsplit(self.path)
        if url.path in ("/", "/index.html") and not url.query:
            try:
                self.respond(200, (ROOT / "index.html").read_bytes(), "text/html; charset=utf-8")
            except FileNotFoundError:
                self.error(500, "Run python3 build.py to generate index.html")
            return
        if not url.path.startswith("/api/"):
            self.error(404, "Not found")
            return
        feed = url.path.removeprefix("/api/")
        try:
            params = parse_qs(url.query, strict_parsing=True, keep_blank_values=True) if url.query else {}
            allowed = {"days", "date"} if feed == "imbalance" else {"days"}
            if set(params) - allowed or any(len(values) != 1 for values in params.values()):
                raise ValueError("Unexpected or repeated query parameter")
            days = int(params.get("days", ["1"])[0])
            if days not in (1, 7, 30, 365):
                raise ValueError("History window must be 1, 7, 30 or 365 days")
            settlement_day = params.get("date", [None])[0]
            upstream_url(feed, days, settlement_day=settlement_day)
        except KeyError:
            self.error(404, "Unknown feed")
            return
        except ValueError as error:
            self.error(400, str(error))
            return
        try:
            self.respond(200, fetch_feed(feed, days, settlement_day))
        except (HTTPError, URLError, TimeoutError, ValueError, OSError, csv.Error):
            self.error(502, "Public provider is unavailable or returned an unsupported response")

    def do_POST(self):
        self.error(405, "Only GET is supported")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--check-feeds", action="store_true", help="Check all fixed public upstreams and exit")
    args = parser.parse_args()
    if args.check_feeds:
        feeds = ("fuel", "frequency", "demand", "demandForecast", "price", "intensity",
                 "carbonForecast", "regions", "embedded", "history", "solar", "gas",
                 "imbalance", "renewableForecast", "reserve", "repd")

        def check(feed):
            try:
                content = fetch_feed(feed, 1)
                return f"{feed}: OK ({len(content):,} bytes)"
            except (HTTPError, URLError, TimeoutError, ValueError, OSError, csv.Error) as error:
                return f"{feed}: FAILED ({type(error).__name__})"

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(check, feeds))
        print("\n".join(results))
        raise SystemExit(any("FAILED" in result for result in results))
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        print(f"Open http://127.0.0.1:{args.port}/ (Ctrl+C to stop)", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
