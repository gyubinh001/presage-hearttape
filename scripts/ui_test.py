"""Quick UI smoke test against a running HEARTTAPE server (screenshots at a few moments)."""
import sys, time
from playwright.sync_api import sync_playwright

url = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:5173/?auto=1'
out = sys.argv[2] if len(sys.argv) > 2 else 'out/ui'
shots = [6, 14, 30, 48]

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'])
    page = b.new_page(viewport={'width': 1280, 'height': 720})
    logs = []
    page.on('console', lambda m: logs.append(f'[{m.type}] {m.text}'))
    page.on('pageerror', lambda e: logs.append(f'[pageerror] {e}'))
    page.goto(url)
    t0 = time.time()
    for s in shots:
        while time.time() - t0 < s:
            time.sleep(0.5)
        page.screenshot(path=f'{out}_{s}s.png')
        print('shot', s, 'phase=', page.evaluate('window.__S ? window.__S.phase : null'))
    # wait for take to stop
    for _ in range(120):
        time.sleep(1)
        done = page.evaluate("document.getElementById('hint').textContent.includes('TAKE READY')")
        if done:
            break
    time.sleep(2)
    page.screenshot(path=f'{out}_final.png')
    ready = page.evaluate('window.__hearttapeWavReady === true')
    print('wav ready:', ready)
    print('hint:', page.evaluate("document.getElementById('hint').textContent"))
    print('clock:', page.evaluate("document.getElementById('clock').textContent"))
    print('readouts:', page.evaluate("[vPulse.textContent, vBreath.textContent, vHrv.textContent, vMood.textContent]"))
    print('\n'.join(logs[-30:]))
    b.close()
