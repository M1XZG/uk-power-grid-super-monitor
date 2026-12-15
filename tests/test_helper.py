import json
import threading
import unittest
from datetime import datetime, timezone
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from unittest.mock import call, patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

import build
import serve


class HelperTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def request(self, path, headers=None, method="GET"):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.request(method, path, headers=headers or {})
        response = conn.getresponse()
        result = response.status, response.read()
        conn.close()
        return result

    def test_only_dashboard_is_served(self):
        self.assertEqual(self.request("/")[0], 200)
        self.assertEqual(self.request("/", {"Sec-Fetch-Site": "cross-site"})[0], 200)
        for path in ("/serve.py", "/.git/config", "/../README.md", "/src/app.js"):
            self.assertEqual(self.request(path)[0], 404)

    @patch("serve.fetch_feed", return_value=b'{"data":[]}')
    def test_fixed_feeds_and_bounded_queries(self, fetch):
        self.assertEqual(self.request("/api/fuel?days=1")[0], 200)
        fetch.assert_called_once_with("fuel", 1, None)
        for path in ("/api/gas?url=https://example.com", "/api/history?days=999",
                     "/api/history?days=1&days=7", "/api/history?days=x",
                     "/api/reserve?date=2026-06-02", "/api/imbalance?date=",
                     "/api/imbalance?date=2000-01-01", "/api/imbalance?date=2026-02-30"):
            self.assertEqual(self.request(path)[0], 400)
        self.assertEqual(self.request("/api/https://example.com")[0], 404)
        self.assertEqual(self.request("/api/gas", method="POST")[0], 405)

    def test_settlement_date_allows_the_uk_calendar_day_during_bst(self):
        now = datetime(2026, 3, 29, 23, 15, tzinfo=timezone.utc)
        yesterday = serve.upstream_url("imbalance", now=now, settlement_day="2026-03-29")
        today = serve.upstream_url("imbalance", now=now, settlement_day="2026-03-30")
        self.assertTrue(yesterday.endswith("/system-prices/2026-03-29?format=json"))
        self.assertTrue(today.endswith("/system-prices/2026-03-30?format=json"))
        for day in ("2026-03-31", "20260330", "2026-03-30/../gas"):
            with self.assertRaises(ValueError):
                serve.upstream_url("imbalance", now=now, settlement_day=day)

    @patch("serve.fetch_bytes")
    def test_register_route_aggregates_unique_current_records(self, fetch):
        asset = "https://assets.publishing.service.gov.uk/media/0123456789abcdef01234567/register.csv"
        published = "2026-06-01T12:00:00Z"
        metadata = {"public_updated_at": published,
                    "details": {"attachments": [{"content_type": "text/csv", "url": asset}]}}
        data = (
            "Ref ID,Record Last Updated (dd/mm/yyyy),Country,Technology Type,"
            "Development Status (short),Installed Capacity (MWelec),Project name\r\n"
            "1,30/04/2026,Northern Ireland,Battery,Operational,90,Revised site\r\n"
            "2,01/05/2026,Northern Ireland,Battery,Operational,8,Test caf\u00e9\r\n"
            "2,01/05/2026,Northern Ireland,Battery,Operational,8,Test caf\u00e9\r\n"
            "1,01/05/2026,Northern Ireland,Battery,Abandoned,90,Revised site\r\n"
            "3,01/05/2026,Northern Ireland,Battery,Operational, ,Missing capacity\r\n"
            "4,01/05/2026,Northern Ireland,Battery,Under Construction,0,Explicit zero\r\n"
            "5,01/05/2026,Northern Ireland,Wind Offshore,Under Construction,,No reported capacity\r\n"
            "6,01/05/2026,Northern Ireland,Battery,Operational,12,Conflicting record\r\n"
            "6,01/05/2026,Northern Ireland,Battery,Operational,13,Conflicting record\r\n"
        ).encode("cp1252")
        fetch.side_effect = [json.dumps(metadata).encode(), data]
        with patch.dict(serve.CACHE, clear=True):
            status, body = self.request("/api/repd")
            self.assertEqual(status, 200)
            self.assertEqual(self.request("/api/repd"), (status, body))
        fetch.assert_has_calls([call(serve.REPD_METADATA), call(asset, "text/csv")])
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(json.loads(body), {"published": published, "groups": [
            {"country": "Northern Ireland", "technology": "Battery", "stage": "Operational",
             "projects": 2, "missing": 1, "mw": 8},
            {"country": "Northern Ireland", "technology": "Battery", "stage": "Under Construction",
             "projects": 1, "missing": 0, "mw": 0},
            {"country": "Northern Ireland", "technology": "Wind Offshore", "stage": "Under Construction",
             "projects": 1, "missing": 1, "mw": None},
        ]})

    @patch("serve.fetch_bytes")
    def test_register_only_downloads_fixed_host_csv_assets(self, fetch):
        for url in ("http://assets.publishing.service.gov.uk/media/0123456789abcdef01234567/register.csv",
                    "https://assets.publishing.service.gov.uk.example.com/media/0123456789abcdef01234567/register.csv",
                    "https://assets.publishing.service.gov.uk/media/0123456789abcdef01234567/register.csv?url=other"):
            with self.assertRaises(ValueError):
                serve.repd_summary({"details": {"attachments": [{"content_type": "text/csv", "url": url}]}})
        fetch.assert_not_called()

    @patch("serve.fetch_feed")
    def test_cross_origin_and_rebinding_are_rejected(self, fetch):
        self.assertEqual(self.request("/api/gas", {"Host": "attacker.example"})[0], 403)
        self.assertEqual(self.request("/api/gas", {"Origin": "https://example.com"})[0], 403)
        self.assertEqual(self.request("/api/gas", {"Origin": "null"})[0], 403)
        self.assertEqual(self.request("/api/gas", {"Sec-Fetch-Site": "cross-site"})[0], 403)
        fetch.assert_not_called()

    @patch("serve.fetch_feed", side_effect=ValueError("not JSON"))
    def test_provider_errors_are_isolated(self, fetch):
        status, body = self.request("/api/gas")
        self.assertEqual(status, 502)
        self.assertIn("unavailable", json.loads(body)["error"])

    def test_window_queries_are_bounded_and_aggregate_long_ranges(self):
        now = datetime(2026, 3, 29, 1, tzinfo=timezone.utc)
        short = serve.history_sql(1, now=now)
        long = serve.history_sql(365, now=now)
        self.assertIn("2026-03-28T01:00:00", short)
        self.assertIn("LIMIT 1500", short)
        self.assertIn('AVG("WIND_EMB")', long)
        self.assertIn("GROUP BY", long)
        self.assertNotIn("AVG", short)
        with self.assertRaises(ValueError):
            serve.history_sql(-1)
        with self.assertRaises(KeyError):
            serve.upstream_url("https://example.com")

    def test_redirects_are_not_followed(self):
        with self.assertRaises(HTTPError):
            serve.NoRedirect().redirect_request(
                type("Request", (), {"full_url": "https://allowed.example"})(),
                None, 302, "redirect", {}, "http://127.0.0.1/private")

    def test_build_is_reproducible_and_has_no_runtime_dependencies(self):
        output = build.build()
        self.assertEqual(output, (build.ROOT / "index.html").read_text(encoding="utf-8"))
        self.assertNotIn("/* APP */", output)
        self.assertNotIn('<script src=', output)
        self.assertIn('name="color-scheme"', output)


if __name__ == "__main__":
    unittest.main()
