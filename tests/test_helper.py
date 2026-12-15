import json
import threading
import unittest
from datetime import datetime, timezone
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from unittest.mock import patch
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
        fetch.assert_called_once_with("fuel", 1)
        for path in ("/api/gas?url=https://example.com", "/api/history?days=999",
                     "/api/history?days=1&days=7", "/api/history?days=x"):
            self.assertEqual(self.request(path)[0], 400)
        self.assertEqual(self.request("/api/https://example.com")[0], 404)
        self.assertEqual(self.request("/api/gas", method="POST")[0], 405)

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
