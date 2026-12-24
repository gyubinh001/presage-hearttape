"""Record the HEARTTAPE demo video.

  1. starts the real server in video mode (real SmartSpectra SDK + real clip)
  2. drives headless Chromium with Playwright (record_video) through one 60 s take
  3. renders the take to WAV with the same public/audio.js graph (headless OfflineAudioContext)
  4. builds title / proof / outro cards and muxes everything into demo/hearttape-demo.mp4

Usage: python3 scripts/record_demo.py
Env:  PRESAGE_API_KEY_SHELL (the SmartSpectra API key), plus the Vulkan ICD env used on this box.
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REC_DIR = ROOT / 'out' / 'rec_demo'
CARDS_DIR = ROOT / 'demo' / 'cards'
SCREENS = ROOT / 'demo' / 'screens'
NODE_BIN = '/workspace/.tools/node-v22.24.0-linux-x64/bin'
VULKAN_DIR = '/workspace/.tools/vulkan/root/usr/lib/x86_64-linux-gnu'
VULKAN_ICD = '/workspace/.tools/vulkan/root/usr/share/vulkan/icd.d/lvp_icd.json'
PWLIB_DIR = '/workspace/.tools/pwlibs/root/usr/lib/x86_64-linux-gnu'

TITLE_DUR = 6.0
PROOF_DUR = 9.5
OUTRO_DUR = 9.0
LEAD_S = 1.2  # seconds of "STANDBY" shown before the take starts


def sh(cmd, **kw):
    print('$', ' '.join(str(c) for c in cmd)[:200])
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if r.returncode != 0:
        print(r.stdout[-800:]); print(r.stderr[-800:])
        raise SystemExit(f'command failed: {cmd[0]}')
    return r


def build_proof_data(session):
    pk = session['packets']
    pulses = [p for p in pk if 'p' in p]
    hrvs = [p for p in pk if 'h' in p]
    first_p = pulses[0]
    trough = min(pulses, key=lambda p: p['p'])
    last_p = pulses[-1]
    lines = [
        '$ node src/server.mjs --video clip_ash_60_120.mp4',
        'HEARTTAPE — http://127.0.0.1:5173 · telemetry off',
        '',
        f" t={first_p['t']:5.1f}s  pulse {first_p['p']:.1f} bpm  (conf {first_p.get('pc', 0)}, stable)  breath {session['summary']['breath']['first']:.1f} /min",
        f" t={trough['t']:5.1f}s  pulse {trough['p']:.1f} bpm  (conf {trough.get('pc', 0)}, stable)",
        f" t={hrvs[0]['t']:5.1f}s  hrv rmssd {hrvs[0]['h']:.1f} ms  meanNN {hrvs[0].get('hn', 0)} ms",
        f" t={max(hrvs, key=lambda p: p['h'])['t']:5.1f}s  hrv rmssd {max(p['h'] for p in hrvs):.1f} ms",
        f" t={last_p['t']:5.1f}s  pulse {last_p['p']:.1f} bpm · breath {session['summary']['breath']['last']:.1f} /min · landmarks 478 pts",
        '',
        f" validation 0 \"ok\" × {session['summary']['validationOk']} / {session['summary'].get('frames', 0) + 2} frames",
        f" TAKE READY — {session['summary']['frames']:,} packets · pulse {session['summary']['pulse']['n']} · breath {session['summary']['breath']['n']} · hrv {session['summary']['hrv']['n']} · landmarks {session['summary']['landmarksSec']} s",
    ]
    foot = (f"clip_ash_60_120.mp4 · 60 s · {session['summary']['frames']:,} packets · validation ok {session['summary']['validationOk']} · "
            f"pulse {session['summary']['pulse']['n']} samples · breathing {session['summary']['breath']['n']} · HRV {session['summary']['hrv']['n']} · landmarks {session['summary']['landmarksSec']} s")
    return {'term': '\n'.join(lines), 'foot': foot}


def main():
    api_key = os.environ.get('PRESAGE_API_KEY_SHELL') or os.environ.get('SMARTSPECTRA_API_KEY')
    if not api_key:
        raise SystemExit('PRESAGE_API_KEY_SHELL / SMARTSPECTRA_API_KEY not set')
    for d in (REC_DIR, CARDS_DIR, SCREENS):
        d.mkdir(parents=True, exist_ok=True)
    for f in REC_DIR.glob('*'):
        f.unlink()

    # --- server -------------------------------------------------------------
    srv_env = dict(os.environ)
    srv_env['PATH'] = NODE_BIN + ':' + srv_env.get('PATH', '')
    srv_env['SMARTSPECTRA_API_KEY'] = api_key
    srv_env['VK_ICD_FILENAMES'] = VULKAN_ICD
    srv_env['VK_DRIVER_FILES'] = VULKAN_ICD
    srv_env['LD_LIBRARY_PATH'] = VULKAN_DIR
    log = open(ROOT / 'out' / 'server_demo.log', 'w')
    proc = subprocess.Popen([f'{NODE_BIN}/node', 'src/server.mjs', '--port', '5173', '--video', 'data/clip_ash_60_120.mp4'],
                            cwd=str(ROOT), env=srv_env, stdout=log, stderr=subprocess.STDOUT)
    time.sleep(2.5)

    # --- recording ----------------------------------------------------------
    os.environ['LD_LIBRARY_PATH'] = PWLIB_DIR
    from playwright.sync_api import sync_playwright
    tl = {}
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'])
            ctx = browser.new_context(viewport={'width': 1280, 'height': 720},
                                      record_video_dir=str(REC_DIR), record_video_size={'width': 1280, 'height': 720})
            page = ctx.new_page()
            logs = []
            page.on('console', lambda m: logs.append(f'[{m.type}] {m.text}'))
            page.on('pageerror', lambda e: logs.append(f'[pageerror] {e}'))
            t_page_created = time.time()
            page.goto('http://127.0.0.1:5173/?auto=1')
            page.evaluate('window.__pageEpoch = Date.now()')
            page.wait_for_function("document.getElementById('hint').textContent.includes('Recording')", timeout=20000)
            page.wait_for_function("document.getElementById('clock').textContent >= '0:30'", timeout=60000)
            page.screenshot(path=str(SCREENS / 'during-30s.png'))
            page.wait_for_function("document.getElementById('hint').textContent.includes('TAKE READY')", timeout=90000)
            tl['take_end_epoch'] = page.evaluate('Date.now()')
            tl['take_start_epoch'] = page.evaluate('window.__hearttape.takeStartEpoch')
            page.wait_for_function('window.__hearttapeWavReady === true', timeout=40000)
            tl['wav_ready_epoch'] = page.evaluate('Date.now()')
            time.sleep(1.2)
            page.screenshot(path=str(SCREENS / 'final.png'))
            logs_final = list(logs[-20:])
            ctx.close()
            browser.close()
    finally:
        proc.terminate()
        try: proc.wait(timeout=5)
        except Exception: proc.kill()

    rec_files = sorted(REC_DIR.glob('*.webm'), key=lambda f: f.stat().st_mtime)
    if not rec_files:
        raise SystemExit('no recording produced')
    webm = rec_files[-1]
    print('recording:', webm, 'logs:', logs_final[-5:])

    take_files = sorted((ROOT / 'out').glob('take-*.json'), key=lambda f: f.stat().st_mtime)
    take_path = take_files[-1]
    take = json.loads(take_path.read_text())
    shutil.copy(take_path, ROOT / 'sessions' / 'demo-take.session.json')
    print('take:', take_path.name, take['summary'])

    # --- render take audio (same audio.js graph as the live page) -----------
    wav_path = ROOT / 'demo' / 'hearttape-take.wav'
    sh([sys.executable, 'scripts/render_audio.py', str(ROOT / 'sessions' / 'demo-take.session.json'), str(wav_path)], cwd=str(ROOT))
    os.environ['LD_LIBRARY_PATH'] = PWLIB_DIR

    # --- cards ----------------------------------------------------------------
    from playwright.sync_api import sync_playwright as sp2
    proof = build_proof_data(take)
    cards_html = (ROOT / 'demo' / 'cards.html').as_uri()
    with sp2() as p:
        b = p.chromium.launch(headless=True)
        for name in ('title', 'proof', 'outro'):
            pg = b.new_page(viewport={'width': 1280, 'height': 720})
            pg.goto(f'{cards_html}?card={name}')
            if name == 'proof':
                pg.evaluate('(d) => window.fillProof(d)', proof)
            pg.wait_for_timeout(300)
            pg.screenshot(path=str(CARDS_DIR / f'{name}.png'))
            pg.close()
        b.close()

    # --- assemble ---------------------------------------------------------------
    take_offset = tl['take_start_epoch'] / 1000.0 - t_page_created   # seconds into the webm where the take starts
    end_in_video = tl['wav_ready_epoch'] / 1000.0 - t_page_created + 2.0
    app_start = max(0.0, take_offset - LEAD_S)
    app_dur = end_in_video - app_start
    lead = take_offset - app_start
    print(f'take_offset={take_offset:.2f}s app_start={app_start:.2f}s app_dur={app_dur:.2f}s lead={lead:.2f}s')

    def enc_video(src_args, out, dur=None):
        cmd = ['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error'] + src_args
        if dur: cmd += ['-t', f'{dur:.2f}']
        cmd += ['-an', '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', str(out)]
        sh(cmd)

    enc_video(['-ss', f'{app_start:.2f}', '-i', str(webm)], REC_DIR / 'app_seg.mp4', app_dur)
    for name, d in (('title', TITLE_DUR), ('proof', PROOF_DUR), ('outro', OUTRO_DUR)):
        sh(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-loop', '1', '-framerate', '30', '-t', f'{d}', '-i', str(CARDS_DIR / f'{name}.png'),
            '-an', '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', str(REC_DIR / f'card_{name}.mp4')])

    lst = REC_DIR / 'list.txt'
    lst.write_text('\n'.join(f"file '{REC_DIR / n}'" for n in ['card_title.mp4', 'card_proof.mp4', 'app_seg.mp4', 'card_outro.mp4']))
    silent = REC_DIR / 'silent.mp4'
    sh(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', str(lst),
        '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', str(silent)])
    total = TITLE_DUR + PROOF_DUR + app_dur + OUTRO_DUR
    delay_ms = int(round((TITLE_DUR + PROOF_DUR + lead) * 1000))
    out = ROOT / 'demo' / 'hearttape-demo.mp4'
    sh(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-i', str(silent), '-i', str(wav_path),
        '-filter_complex', f'[1:a]adelay={delay_ms}|{delay_ms},apad=whole_dur={total:.2f}[a]',
        '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', f'{total:.2f}', str(out)])
    print('demo video:', out, out.stat().st_size, 'bytes', 'total', round(total, 1), 's')


if __name__ == '__main__':
    main()
