// HEARTTAPE — page logic.
// Consumes SmartSpectra signals from the local Node server (SSE) and turns them
// into: a tape deck, live readouts, a breathing/pulse scope, a landmark sleeve,
// and the WebAudio "tape" (see audio.js).
import { LiveTape, renderTakeOffline, audioBufferToWav } from './audio.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const HINTS = {
  0: ['Face + chest locked — hold still.', 'ok'],
  1: ['No face found — sit in front of the camera.', 'warn'],
  2: ['More than one face in view.', 'warn'],
  3: ['Center your face in the frame.', 'warn'],
  5: ['Too dark — add light.', 'warn'],
  6: ['Too bright — reduce light.', 'warn'],
  7: ['Place more of the chest in view.', 'warn'],
  10: ['Camera is still tuning — hold still.', 'warn'],
  11: ['Frame rate is too low.', 'warn'],
  12: ['Too much motion — hold still.', 'warn'],
  13: ['Face too close — move back a little.', 'warn'],
  14: ['Face too far — move closer.', 'warn'],
  15: ['Face too high in the frame.', 'warn'],
  16: ['Face too low in the frame.', 'warn'],
  17: ['Face the camera.', 'warn'],
};

const S = {
  mode: 'camera',
  video: false,
  videoName: null,
  takeSeconds: 60,
  phase: 'idle', // idle | rec | done
  packets: [],
  landmarks: [],
  clockT: 0,
  bpm: 72,
  swing: 0,
  z: 0,
  firstP: null, firstB: null, firstH: null,
  lastP: null, lastB: null, lastH: null, lastPc: 0, lastBc: 0,
  lastExpr: null,
  seriesP: [],
  seriesT: [],
  reelAngle: 0,
  lastRaf: 0,
  live: null,
  audioCtx: null,
  ws: null,
  session: null,
  summary: null,
  camStream: null,
  traceSum: 0, traceSumSq: 0, traceN: 0,
  lastValidation: null,
};

// ---------------------------------------------------------------------------
// SSE from the local server
// ---------------------------------------------------------------------------
const es = new EventSource('/api/events');
es.onmessage = (m) => {
  let ev; try { ev = JSON.parse(m.data); } catch { return; }
  handle(ev);
};

function handle(ev) {
  switch (ev.type) {
    case 'hello': {
      S.video = !!ev.video;
      S.videoName = ev.videoName;
      S.takeSeconds = ev.takeSeconds || 60;
      S.mode = ev.video ? 'video' : 'camera';
      $('chipSource').textContent = ev.video ? `SOURCE · CLIP ${ev.videoName}` : 'SOURCE · CAMERA';
      $('chipSource').classList.add('on');
      if (ev.video) {
        $('clip').src = '/video';
        $('clip').style.display = 'block';
        $('noCam').style.display = 'none';
      }
      if (new URLSearchParams(location.search).get('auto') === '1') {
        setTimeout(() => startTake(), 700);
      }
      break;
    }
    case 'session': {
      if (ev.state === 'started') {
        S.phase = 'rec';
        S.takeStartEpoch = Date.now();
        S.packets = []; S.landmarks = []; S.clockT = 0;
        S.seriesP = []; S.seriesT = [];
        S.firstP = S.firstB = S.firstH = null;
        S.lastP = S.lastB = S.lastH = null; S.lastExpr = null;
        S.traceSum = S.traceSumSq = S.traceN = 0;
        S.bpm = 72; S.swing = 0; S.z = 0;
        $('btnRec').disabled = true;
        $('btnRec').classList.add('recording');
        $('btnRec').textContent = '● REC';
        $('btnStop').disabled = false;
        $('btnWav').classList.add('hidden');
        $('btnSleeve').classList.add('hidden');
        setHint('Recording… sit still and look at the lens.', 'ok');
        if (S.mode === 'video') {
          const clip = $('clip');
          clip.currentTime = 0;
          clip.play().catch(() => {});
        }
      } else if (ev.state === 'stopped') {
        S.phase = 'done';
        $('btnRec').disabled = false;
        $('btnRec').classList.remove('recording');
        $('btnRec').textContent = '● ARM THE TAPE';
        $('btnStop').disabled = true;
        if (S.live) { S.live.stop(); }
        S.summary = ev.summary;
        S.session = {
          meta: { app: 'HEARTTAPE', mode: S.mode, source: S.video ? S.videoName : 'live camera' },
          summary: ev.summary, landmarks: S.landmarks, packets: S.packets,
        };
        const ok = ev.summary && ev.summary.frames > 30;
        setHint(ok ? `TAKE READY — ${fmtClock(ev.summary.durationSec)} of you, in one take. Download the tape.` : 'Take was too short — arm the tape again.', ok ? 'ok' : 'warn');
        if (ok) prepDownloads();
      }
      break;
    }
    case 'packet': onPacket(ev.pkt); break;
    case 'validation': {
      S.lastValidation = ev;
      if (S.phase === 'rec') {
        const h = HINTS[ev.code] || [`validation ${ev.code}`, 'warn'];
        setHint(h[0], h[1]);
      }
      break;
    }
    case 'video_end': setHint('Clip finished — closing the take…', 'ok'); break;
    case 'sdk_error': setHint(`SDK: ${ev.message}`, 'warn'); break;
  }
}

function setHint(text, cls) {
  const el = $('hint');
  el.textContent = text;
  el.className = 'hint' + (cls ? ' ' + cls : '');
}

function onPacket(pkt) {
  S.packets.push(pkt);
  S.clockT = pkt.t;
  if (pkt.lm) S.landmarks.push({ t: pkt.t, pts: pkt.lm });

  if (pkt.p !== undefined) {
    if (S.firstP === null) S.firstP = pkt.p;
    S.lastP = pkt.p; S.lastPc = pkt.pc || 0;
    S.seriesP.push([pkt.t, pkt.p]);
    S.bpm += 0.28 * (clamp(pkt.p, 56, 88) - S.bpm);
  }
  if (pkt.b !== undefined) {
    if (S.firstB === null) S.firstB = pkt.b;
    S.lastB = pkt.b; S.lastBc = pkt.bc || 0;
  }
  if (pkt.h !== undefined) {
    if (S.firstH === null) S.firstH = pkt.h;
    S.lastH = pkt.h;
    S.swing = clamp((pkt.h - 85) / 35, 0, 1);
  }
  if (pkt.u !== undefined) {
    S.seriesT.push([pkt.t, pkt.u]);
    S.traceSum += pkt.u; S.traceSumSq += pkt.u * pkt.u; S.traceN++;
    const mean = S.traceSum / S.traceN;
    const std = Math.sqrt(Math.max(1e-9, S.traceSumSq / S.traceN - mean * mean));
    S.z = clamp((pkt.u - mean) / (2.2 * std), -1, 1);
  }
  if (pkt.e) S.lastExpr = pkt.e;

  if (S.live) S.live.update({ bpm: S.bpm, swing: S.swing, z: S.z });
  updateReadouts();

  if (S.phase === 'rec' && pkt.t >= S.takeSeconds) {
    fetch('/api/stop', { method: 'POST' }).catch(() => {});
  }
}

function fmt(v, d = 0) { return v === null || v === undefined ? '––' : Number(v).toFixed(d); }
function fmtClock(t) {
  const s = Math.max(0, Math.floor(t || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function updateReadouts() {
  $('vPulse').textContent = S.lastP === null ? '––' : fmt(S.lastP, 0);
  $('sPulse').textContent = S.lastP === null ? '' : `${S.firstP !== null ? `${fmt(S.firstP, 0)}→` : ''}${S.lastPc ? `conf ${S.lastPc}%` : ''}`;
  $('vBreath').textContent = S.lastB === null ? '––' : fmt(S.lastB, 1);
  $('sBreath').textContent = S.lastB === null ? '' : `${S.firstB !== null ? `${fmt(S.firstB, 1)}→` : ''}${S.lastBc ? `conf ${S.lastBc}%` : ''}`;
  $('vHrv').textContent = S.lastH === null ? '––' : fmt(S.lastH, 0);
  $('sHrv').textContent = S.lastH === null ? '' : `rmssd · ${S.firstH !== null ? `${fmt(S.firstH, 0)}→` : ''}`;
  $('vMood').textContent = S.lastExpr ? S.lastExpr.toLowerCase() : '––';
  $('sMood').textContent = S.lastExpr ? 'expression' : '';
  $('clock').textContent = fmtClock(S.clockT);
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
$('btnRec').addEventListener('click', () => startTake());
$('btnStop').addEventListener('click', () => {
  if (S.phase === 'rec') fetch('/api/stop', { method: 'POST' }).catch(() => {});
});
$('btnWav').addEventListener('click', (e) => { if (!$('btnWav').href) e.preventDefault(); });
$('btnSleeve').addEventListener('click', (e) => { if (!$('btnSleeve').href) e.preventDefault(); });

async function startTake() {
  if (S.phase === 'rec') return;
  S.phase = 'starting';
  try {
    if (S.mode === 'camera') {
      await ensureCamera();
    }
    if (!S.audioCtx) S.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    await S.audioCtx.resume();
    const r = await fetch('/api/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: S.mode }) });
    const j = await r.json();
    if (!j.ok) { setHint(j.error || 'Could not start.', 'warn'); S.phase = 'idle'; return; }
    if (S.live) S.live.stop();
    S.live = new LiveTape(S.audioCtx);
    S.live.start();
    if (S.mode === 'camera') startCameraFeed();
  } catch (e) {
    setHint(`Could not start: ${e.message}`, 'warn');
    S.phase = 'idle';
  }
}

async function ensureCamera() {
  if (S.camStream) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('camera API unavailable');
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false });
  S.camStream = stream;
  const cam = $('cam');
  cam.srcObject = stream;
  await cam.play();
  $('cam').style.display = 'block';
  $('noCam').style.display = 'none';
}

let camFeederOn = false;
function startCameraFeed() {
  if (camFeederOn) return;
  camFeederOn = true;
  const cam = $('cam');
  const canvas = document.createElement('canvas');
  canvas.width = 640; canvas.height = 480;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let lastSent = 0;
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  S.ws = ws;
  const tick = () => {
    if (S.phase !== 'rec' || S.mode !== 'camera') { camFeederOn = false; return; }
    const now = performance.now();
    if (ws.readyState === 1 && now - lastSent >= 55) {
      lastSent = now;
      ctx.drawImage(cam, 0, 0, 640, 480);
      const img = ctx.getImageData(0, 0, 640, 480).data;
      const buf = new ArrayBuffer(8 + 640 * 480 * 3);
      new DataView(buf).setFloat64(0, now, true);
      const out = new Uint8Array(buf, 8);
      for (let i = 0, j = 0; i < img.length; i += 4) {
        out[j++] = img[i]; out[j++] = img[i + 1]; out[j++] = img[i + 2];
      }
      ws.send(buf);
    }
    if (cam.requestVideoFrameCallback) cam.requestVideoFrameCallback(tick); else requestAnimationFrame(tick);
  };
  if (cam.requestVideoFrameCallback) cam.requestVideoFrameCallback(tick); else requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// Downloads (after a take)
// ---------------------------------------------------------------------------
async function prepDownloads() {
  try {
    const sleeveBtn = $('btnSleeve');
    sleeveBtn.classList.remove('hidden');
    sleeveBtn.onclick = (e) => {
      e.preventDefault();
      $('sleeve').toBlob((blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = 'hearttape-sleeve-001.png';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }, 'image/png');
    };
    const wavBtn = $('btnWav');
    wavBtn.classList.remove('hidden');
    wavBtn.textContent = '⬇ take.wav';
    wavBtn.onclick = (e) => {
      e.preventDefault();
      if (S.wavBlob) { triggerDownload(S.wavBlob, 'hearttape-take-001.wav'); }
    };
    // Render the take with the same WebAudio graph the live tape used.
    const buf = await renderTakeOffline(S.session);
    S.wavBlob = audioBufferToWav(buf);
    wavBtn.textContent = `⬇ take.wav (${(S.wavBlob.size / 1e6).toFixed(1)} MB)`;
    window.__hearttapeWavReady = true;
  } catch (e) {
    console.warn('wav render failed', e);
  }
}

function triggerDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
const deck = $('deck'), dctx = deck.getContext('2d');
const scope = $('scope'), sctx = scope.getContext('2d');
const sleeve = $('sleeve'), vctx = sleeve.getContext('2d');
const faceFx = $('faceFx'), fctx = faceFx.getContext('2d');

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawDeck() {
  const W = 720, H = 296;
  dctx.clearRect(0, 0, W, H);
  // cassette body
  const g = dctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#221c17'); g.addColorStop(1, '#14100d');
  rr(dctx, 14, 12, 692, 246, 24);
  dctx.fillStyle = g; dctx.fill();
  dctx.strokeStyle = '#332b24'; dctx.lineWidth = 1.5; dctx.stroke();

  // REC / status
  dctx.font = '600 12px ui-monospace, "DejaVu Sans Mono", monospace';
  dctx.textBaseline = 'middle';
  if (S.phase === 'rec') {
    const blink = 0.45 + 0.55 * Math.abs(Math.sin(S.clockT * Math.PI));
    dctx.beginPath(); dctx.arc(46, 42, 7, 0, Math.PI * 2);
    dctx.fillStyle = `rgba(229,72,77,${blink})`; dctx.fill();
    dctx.fillStyle = '#e9a0a2'; dctx.fillText('REC', 60, 42);
  } else if (S.phase === 'done') {
    dctx.beginPath(); dctx.arc(46, 42, 7, 0, Math.PI * 2); dctx.fillStyle = '#f0b25a'; dctx.fill();
    dctx.fillStyle = '#f0b25a'; dctx.fillText('TAKE READY', 60, 42);
  } else {
    dctx.beginPath(); dctx.arc(46, 42, 7, 0, Math.PI * 2); dctx.strokeStyle = '#5c5044'; dctx.stroke();
    dctx.fillStyle = '#7a6e5e'; dctx.fillText('STANDBY', 60, 42);
  }
  dctx.fillStyle = '#6f6354'; dctx.textAlign = 'right';
  dctx.fillText(`TAPE SPEED ${Math.round(S.bpm)} BPM`, W - 34, 42);
  dctx.textAlign = 'left';

  // reels
  const cy = 138, r = 62;
  for (const cx of [218, 502]) {
    dctx.beginPath(); dctx.arc(cx, cy, r + 8, 0, Math.PI * 2); dctx.fillStyle = '#0e0c0a'; dctx.fill();
    dctx.beginPath(); dctx.arc(cx, cy, r + 8, 0, Math.PI * 2); dctx.strokeStyle = '#3a3129'; dctx.lineWidth = 3; dctx.stroke();
    // tape pack
    dctx.beginPath(); dctx.arc(cx, cy, r - 4, 0, Math.PI * 2); dctx.fillStyle = '#241c15'; dctx.fill();
    dctx.beginPath(); dctx.arc(cx, cy, r - 22, 0, Math.PI * 2); dctx.strokeStyle = '#33281f'; dctx.lineWidth = 1; dctx.stroke();
    // spokes
    dctx.save(); dctx.translate(cx, cy); dctx.rotate(S.reelAngle);
    for (let i = 0; i < 6; i++) {
      dctx.rotate(Math.PI / 3);
      dctx.beginPath(); dctx.moveTo(12, 0); dctx.lineTo(r - 20, 0);
      dctx.strokeStyle = '#5a4a3a'; dctx.lineWidth = 5; dctx.lineCap = 'round'; dctx.stroke();
    }
    dctx.restore();
    dctx.beginPath(); dctx.arc(cx, cy, 11, 0, Math.PI * 2); dctx.fillStyle = '#0e0c0a'; dctx.fill();
    dctx.beginPath(); dctx.arc(cx, cy, 11, 0, Math.PI * 2); dctx.strokeStyle = '#4a3d31'; dctx.lineWidth = 2; dctx.stroke();
  }
  // centre label
  dctx.textAlign = 'center';
  dctx.fillStyle = '#c9b998'; dctx.font = '700 15px ui-monospace, "DejaVu Sans Mono", monospace';
  dctx.fillText('H E A R T T A P E', 360, 122);
  dctx.fillStyle = '#6f6354'; dctx.font = '600 10px ui-monospace, "DejaVu Sans Mono", monospace';
  dctx.fillText('SIDE A  ·  C60  ·  NR', 360, 146);
  dctx.fillStyle = '#3f362d'; dctx.fillText('▮▮▮▮▮▮', 360, 166);
  dctx.textAlign = 'left';

  // tape progress
  const prog = S.phase === 'idle' ? 0 : clamp(S.clockT / Math.max(1, S.takeSeconds), 0, 1);
  rr(dctx, 68, 224, 584, 6, 3); dctx.fillStyle = '#2a231d'; dctx.fill();
  rr(dctx, 68, 224, Math.max(6, 584 * prog), 6, 3); dctx.fillStyle = '#f0b25a'; dctx.fill();
  dctx.fillStyle = '#6f6354'; dctx.font = '600 10px ui-monospace, "DejaVu Sans Mono", monospace';
  dctx.fillText('0:00', 68, 244); dctx.textAlign = 'right'; dctx.fillText('1:00', 652, 244); dctx.textAlign = 'left';
}

function drawScope() {
  const W = 720, H = 112;
  sctx.clearRect(0, 0, W, H);
  sctx.font = '600 9.5px ui-monospace, "DejaVu Sans Mono", monospace';
  sctx.fillStyle = '#8a7a63'; sctx.fillText('PULSE · bpm', 10, 14);
  sctx.fillStyle = '#4f9c88'; sctx.fillText('BREATH · chest trace', 10, 66);
  sctx.strokeStyle = '#241e19'; sctx.lineWidth = 1;
  sctx.beginPath(); sctx.moveTo(0, 56.5); sctx.lineTo(W, 56.5); sctx.stroke();

  const x0 = 46, x1 = W - 10;
  const now = S.clockT;

  // pulse lane (window 40 s, range 50–90 bpm)
  const winP = 40;
  sctx.strokeStyle = '#f0b25a'; sctx.lineWidth = 1.8; sctx.beginPath();
  let started = false, lastPt = null;
  for (const [t, v] of S.seriesP) {
    if (t < now - winP) continue;
    const x = x0 + ((t - (now - winP)) / winP) * (x1 - x0);
    const y = 48 - ((clamp(v, 48, 92) - 48) / 44) * 34;
    if (!started) { sctx.moveTo(x, y); started = true; } else sctx.lineTo(x, y);
    lastPt = [x, y, v];
  }
  sctx.stroke();
  if (lastPt) {
    sctx.beginPath(); sctx.arc(lastPt[0], lastPt[1], 3, 0, Math.PI * 2); sctx.fillStyle = '#f0b25a'; sctx.fill();
    sctx.fillStyle = '#f0b25a'; sctx.textAlign = 'right'; sctx.fillText(`${lastPt[2].toFixed(0)}`, lastPt[0] - 6, lastPt[1] - 8); sctx.textAlign = 'left';
  }
  // labels 50 / 90
  sctx.fillStyle = '#4d4237'; sctx.font = '9px ui-monospace, monospace';
  sctx.fillText('90', 8, 16); sctx.fillText('50', 8, 48);

  // breath lane (window 12 s, ±2.2 units)
  const winB = 12;
  sctx.strokeStyle = '#58c9a9'; sctx.lineWidth = 1.8; sctx.beginPath();
  started = false;
  for (const [t, v] of S.seriesT) {
    if (t < now - winB) continue;
    const x = x0 + ((t - (now - winB)) / winB) * (x1 - x0);
    const y = 86 - clamp(v, -2.4, 2.4) * 12;
    if (!started) { sctx.moveTo(x, y); started = true; } else sctx.lineTo(x, y);
  }
  sctx.stroke();
}

function drawSleeve() {
  const W = 300, H = 440;
  vctx.clearRect(0, 0, W, H);
  // paper
  vctx.fillStyle = '#efe2c6'; rr(vctx, 1, 1, W - 2, H - 2, 8); vctx.fill();
  vctx.strokeStyle = '#cdbb99'; vctx.lineWidth = 1; vctx.stroke();
  vctx.fillStyle = '#2b2219';
  vctx.font = '700 21px ui-monospace, "DejaVu Sans Mono", monospace';
  vctx.textBaseline = 'alphabetic';
  vctx.fillText('HEARTTAPE', 18, 40);
  vctx.font = '600 9.5px ui-monospace, monospace';
  vctx.fillStyle = '#7a6a55';
  vctx.textAlign = 'right'; vctx.fillText('SIDE A', W - 18, 30); vctx.fillText('TAKE 001', W - 18, 42);
  vctx.textAlign = 'left';
  vctx.fillText('LIVE BIO-SIGNAL RECORDING · ONE TAKE', 18, 56);
  vctx.strokeStyle = '#bfa985'; vctx.beginPath(); vctx.moveTo(18, 66); vctx.lineTo(W - 18, 66); vctx.stroke();

  // face constellation (landmarks)
  const area = { x: 30, y: 78, w: 240, h: 226 };
  const lm = S.landmarks.length ? S.landmarks[S.landmarks.length - 1].pts : null;
  if (lm && lm.length) {
    let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
    for (const [x, y] of lm) { if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; }
    const s = Math.min(area.w / Math.max(1, maxx - minx), area.h / Math.max(1, maxy - miny)) * 0.92;
    const ox = area.x + (area.w - (maxx - minx) * s) / 2 - minx * s;
    const oy = area.y + (area.h - (maxy - miny) * s) / 2 - miny * s;
    // faint oval
    vctx.strokeStyle = 'rgba(120,95,60,0.18)';
    vctx.beginPath();
    vctx.ellipse(area.x + area.w / 2, area.y + area.h / 2, area.w * 0.44, area.h * 0.48, 0, 0, Math.PI * 2);
    vctx.stroke();
    vctx.fillStyle = 'rgba(50,36,22,0.88)';
    for (const [x, y] of lm) {
      vctx.beginPath(); vctx.arc(ox + x * s, oy + y * s, 1.15, 0, Math.PI * 2); vctx.fill();
    }
    vctx.fillStyle = '#8a7757'; vctx.font = '8.5px ui-monospace, monospace';
    vctx.fillText('478 face landmarks · Presage SmartSpectra', 18, 316);
  } else {
    vctx.fillStyle = '#a89370'; vctx.font = '10px ui-monospace, monospace';
    vctx.fillText('the sleeve draws itself', 18, 180);
    vctx.fillText('from your face landmarks', 18, 196);
  }

  vctx.strokeStyle = '#bfa985'; vctx.beginPath(); vctx.moveTo(18, 326); vctx.lineTo(W - 18, 326); vctx.stroke();
  vctx.fillStyle = '#2b2219'; vctx.font = '600 11px ui-monospace, "DejaVu Sans Mono", monospace';
  const pTxt = S.lastP === null ? '––' : `${S.firstP !== null ? Math.round(S.firstP) : '––'} → ${Math.round(S.lastP)} bpm`;
  const bTxt = S.lastB === null ? '––' : `${S.firstB !== null ? S.firstB.toFixed(1) : '––'} → ${S.lastB.toFixed(1)} /min`;
  const hTxt = S.lastH === null ? '––' : `${S.firstH !== null ? Math.round(S.firstH) : '––'} → ${Math.round(S.lastH)} ms`;
  vctx.fillText(`PULSE   ${pTxt}`, 18, 348);
  vctx.fillText(`BREATH  ${bTxt}`, 18, 366);
  vctx.fillText(`HRV     ${hTxt}`, 18, 384);
  vctx.fillText(`MOOD    ${(S.lastExpr || '––').toLowerCase()}`, 18, 402);
  vctx.fillStyle = '#8a7757'; vctx.font = '8.5px ui-monospace, monospace';
  vctx.fillText('general wellness toy · not a medical device', 18, 424);

  if (S.phase === 'done') {
    vctx.save();
    vctx.translate(W - 78, 300); vctx.rotate(-0.13);
    vctx.strokeStyle = '#b8433c'; vctx.lineWidth = 2.4; rr(vctx, -46, -15, 92, 30, 4); vctx.stroke();
    vctx.fillStyle = '#b8433c'; vctx.font = '700 12px ui-monospace, monospace'; vctx.textAlign = 'center'; vctx.textBaseline = 'middle';
    vctx.fillText('TAKE 001 ✓', 0, 1);
    vctx.restore();
    vctx.textAlign = 'left'; vctx.textBaseline = 'alphabetic';
  }
}

function drawFaceFx() {
  const W = 640, H = 480;
  fctx.clearRect(0, 0, W, H);
  if (S.phase === 'idle') return;
  const now = S.clockT;
  // breathing ribbon (last 6 s) along the bottom
  const winB = 6;
  fctx.strokeStyle = 'rgba(88,201,169,0.9)'; fctx.lineWidth = 2.4; fctx.beginPath();
  let started = false;
  for (const [t, v] of S.seriesT) {
    if (t < now - winB) continue;
    const x = ((t - (now - winB)) / winB) * W;
    const y = H - 26 - clamp(v, -2.4, 2.4) * 11;
    if (!started) { fctx.moveTo(x, y); started = true; } else fctx.lineTo(x, y);
  }
  fctx.stroke();

  // pulse ring (top right): one ring leaves per beat at the measured BPM
  const cx = W - 62, cy = 66;
  fctx.strokeStyle = 'rgba(240,178,90,0.9)'; fctx.lineWidth = 2.5;
  fctx.beginPath(); fctx.arc(cx, cy, 16, 0, Math.PI * 2); fctx.stroke();
  if (S.phase === 'rec') {
    const phase = (now * S.bpm / 60) % 1;
    fctx.strokeStyle = `rgba(240,178,90,${0.75 * (1 - phase)})`;
    fctx.lineWidth = 2;
    fctx.beginPath(); fctx.arc(cx, cy, 16 + phase * 16, 0, Math.PI * 2); fctx.stroke();
  }
  fctx.fillStyle = '#f0b25a'; fctx.font = '600 13px ui-monospace, "DejaVu Sans Mono", monospace';
  fctx.textAlign = 'center';
  fctx.fillText(`${Math.round(S.bpm)}`, cx, cy + 36);
  fctx.textAlign = 'left';
}

function loop(ts) {
  const dt = Math.min(0.1, (ts - (S.lastRaf || ts)) / 1000);
  S.lastRaf = ts;
  if (S.phase === 'rec') S.reelAngle += dt * (Math.PI * 2) * (S.bpm / 60) * 0.5;
  drawDeck();
  drawScope();
  drawSleeve();
  drawFaceFx();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
updateReadouts();
window.__hearttape = S;
