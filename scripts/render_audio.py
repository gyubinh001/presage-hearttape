"""Render a HEARTTAPE session JSON to a WAV file with headless Chromium (OfflineAudioContext).

Usage: python3 scripts/render_audio.py <session.json> <out.wav> [duration_sec]
The audio graph is the same public/audio.js module the live app plays through.
"""
import base64
import json
import sys
import threading
import http.server
import socketserver
from functools import partial
from pathlib import Path

from playwright.sync_api import sync_playwright


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def main():
    session_path, out_wav = sys.argv[1], sys.argv[2]
    dur = float(sys.argv[3]) if len(sys.argv) > 3 else None
    root = Path(__file__).resolve().parent.parent
    session = json.loads(Path(session_path).read_text())

    handler = partial(Quiet, directory=str(root / 'public'))
    httpd = socketserver.TCPServer(('127.0.0.1', 0), handler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        page.goto(f'http://127.0.0.1:{port}/render.html')
        page.wait_for_function('window.hearttapeReady === true')
        result = page.evaluate(
            '(s) => window.hearttapeRender(s)', {**session, 'summary': {**session.get('summary', {})}}
        ) if dur is None else page.evaluate(
            '([s, d]) => window.hearttapeRender({ ...s, summary: { ...s.summary, durationSec: d } })', [session, dur]
        )
        browser.close()
    httpd.shutdown()

    wav = base64.b64decode(result['audioB64'])
    Path(out_wav).write_bytes(wav)
    print(json.dumps({k: v for k, v in result.items() if k != 'audioB64'}, indent=2))
    print('wrote', out_wav, len(wav), 'bytes')


if __name__ == '__main__':
    main()
