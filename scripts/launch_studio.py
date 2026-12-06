"""Local HTTP launcher for 雲巔畫坊 (AI Painting Studio) Web App / PWA."""

import argparse
import base64
import functools
import http.server
import json
import os
import socketserver
import sys
import webbrowser

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(BASE_DIR, "web")
SECRETS_PATH = os.path.join(BASE_DIR, "secrets.local.json")


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def build_unlock_url(port):
    base_url = f"http://127.0.0.1:{port}/index.html"
    if not os.path.exists(SECRETS_PATH):
        return base_url
    with open(SECRETS_PATH, "r", encoding="utf-8") as f:
        s = json.load(f)
    cfg = {
        "gasUrl": s.get("webAppUrl", ""),
        "token": s.get("token", ""),
    }
    raw = json.dumps(cfg, ensure_ascii=False).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    return f"{base_url}#cfg={b64}"


def main():
    parser = argparse.ArgumentParser(description="Launch local 雲巔畫坊 Web App")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--no-open", action="store_true")
    parser.add_argument("--print-url", action="store_true")
    args = parser.parse_args()

    url = build_unlock_url(args.port)
    if args.print_url:
        print(url)
        return

    handler = functools.partial(QuietHandler, directory=WEB_DIR)
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("127.0.0.1", args.port), handler) as httpd:
        print(f"Serving 雲巔畫坊 at http://127.0.0.1:{args.port}/")
        if not args.no_open:
            webbrowser.open(url)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
