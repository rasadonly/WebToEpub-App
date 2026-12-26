"""Tests for src/stealth.py. Run: python3 -m unittest test_stealth (no network)."""
import http.server
import os
import socket
import sys
import threading
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "src"))
import stealth  # noqa: E402

REAL_LOOKUP = socket.getaddrinfo
NAMES = {
    "public.example": ["93.184.216.34"],
    "inside.example": ["10.0.0.5"],
    "mixed.example": ["93.184.216.34", "127.0.0.1"],
}


def lookup(host, port, *args, **kwargs):
    if host in NAMES:
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip in NAMES[host]]
    if host.endswith(".example"):
        raise socket.gaierror("unknown name")
    return REAL_LOOKUP(host, port, *args, **kwargs)


class PublicUrl(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(stealth.socket, "getaddrinfo", lookup)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_refuses_internal_addresses_in_every_spelling(self):
        for url in (
            "http://127.0.0.1/", "http://127.1/", "http://2130706433/", "http://0x7f000001/", "http://0.0.0.0/",
            "http://10.1.2.3/", "http://172.16.0.1/", "http://192.168.1.1/", "http://169.254.169.254/latest",
            "http://100.64.0.1/", "http://224.0.0.1/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://[fd00::1]/",
            "http://localhost:8191/health", "http://localhost./", "http://db.internal/", "http://printer.local/",
            "http://inside.example/", "http://mixed.example/", "http://%31%32%37.0.0.1/", "http://\uff11\uff12\uff17.0.0.1/",
            "http://public.example\\@127.0.0.1/", "http://public.example@127.0.0.1/",
            "file:///etc/passwd", "ftp://public.example/", "http://", "http://public.example:x/",
        ):
            with self.subTest(url=url), self.assertRaises(stealth.AddressNotAllowed):
                stealth.public_url(url)

    def test_keeps_public_addresses_usable(self):
        for url, expected in (
            ("https://public.example", "https://public.example/"),
            ("https://PUBLIC.example:8443/a%20b/\u7ae0?q=1&r=a b#top", "https://public.example:8443/a%20b/%E7%AB%A0?q=1&r=a%20b"),
            ("http://93.184.216.34/x", "http://93.184.216.34/x"),
            ("https://unknown.example/", "https://unknown.example/"),
        ):
            with self.subTest(url=url):
                self.assertEqual(stealth.public_url(url), expected)


class Site(http.server.BaseHTTPRequestHandler):
    hits = []

    def log_message(self, *_args):
        pass

    def do_GET(self):
        Site.hits.append(self.path)
        port = self.server.server_port
        to = {
            "/hop": "/cookie", "/loop": "/loop", "/bad": f"http://localhost:{port}/secret",
            "/bad2": "/bad", "/file": "file:///etc/hostname",
        }.get(self.path)
        if self.path == "/cookie":
            to = "/end"
        body = f"page {self.headers.get('Cookie', '')}".encode()
        self.send_response(302 if to else 200)
        if to:
            self.send_header("Location", to)
        if self.path == "/cookie":
            self.send_header("Set-Cookie", "seen=1; Path=/")
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Redirects(unittest.TestCase):
    """Real engines against a local site. Only 127.0.0.1 is let through the
    check, standing in for a public site; localhost stays refused."""

    def setUp(self):
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"
        Site.hits = []
        patcher = mock.patch.object(stealth, "is_public_ip", lambda ip: True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.engines = [e for e, lib in ((stealth.try_cffi, stealth.cffi_requests), (stealth.try_cloudscraper, stealth.cloudscraper)) if lib]
        if not self.engines:
            self.skipTest("curl_cffi and cloudscraper are not installed")

    def test_follows_public_redirects_and_keeps_cookies(self):
        for engine in self.engines:
            with self.subTest(engine=engine.__name__):
                status, text, ctype = engine(f"{self.base}/hop", 10)
                self.assertEqual((status, text, ctype), (200, "page seen=1", "text/html"))

    def test_never_requests_an_internal_redirect_target(self):
        for engine in self.engines:
            for path in ("/bad", "/bad2", "/file"):
                with self.subTest(engine=engine.__name__, path=path), self.assertRaises(stealth.AddressNotAllowed):
                    engine(self.base + path, 10)
        self.assertNotIn("/secret", Site.hits)

    def test_a_refused_redirect_is_not_tried_on_other_routes(self):
        with self.assertRaises(stealth.AddressNotAllowed):
            stealth.fetch(f"{self.base}/bad", "0", 10)
        self.assertEqual(Site.hits, ["/bad"])

    def test_stops_after_too_many_redirects(self):
        for engine in self.engines:
            with self.subTest(engine=engine.__name__), self.assertRaises(Exception):
                Site.hits = []
                engine(f"{self.base}/loop", 10)
            self.assertLessEqual(len(Site.hits), stealth.MAX_REDIRECTS + 1)


if __name__ == "__main__":
    unittest.main()
