// HEARTTAPE local server.
//
//   node src/server.mjs [--port 5173] [--video path/to/clip.mp4] [--out out]
//
// The SmartSpectra SDK and API key live only in this local process. The browser
// page talks to it over 127.0.0.1 (SSE for signals, WebSocket for camera frames).
// Camera frames are pushed straight into the SDK via useCustomInput()/sendFrame();
// nothing is written to disk unless the take is saved, and nothing is uploaded.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { WebSocketServer } from 'ws';
import {
  SmartSpectraSDK, PixelFormat, FrameTransform, decodeMetrics,
  breathingMetrics, cardioMetrics, faceMetrics,
} from '@smartspectra/node-sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const SESSIONS = path.join(ROOT, 'sessions');

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const PORT = Number(arg('--port', '5173'));
const VIDEO = arg('--video', '');
const OUT = path.resolve(ROOT, arg('--out', 'out'));
const TAKE_SECONDS = Number(arg('--take-seconds', '60'));
fs.mkdirSync(OUT, { recursive: true });

const API_KEY = process.env.SMARTSPECTRA_API_KEY || process.env.PRESAGE_API_KEY_SHELL || '';
if (!API_KEY) {
  console.error('Missing SMARTSPECTRA_API_KEY (get a free key at https://physiology.presagetech.com).');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Session state
// ---------------------------------------------------------------------------
const state = {
  running: false,
  mode: null,           // 'camera' | 'video'
  takeId: null,
  startedAt: 0,
  firstTsUs: null,
  lastTsUs: null,
  packets: [],
  landmarks: [],
  lastLmSec: -1,
  valCounts: {},
  valHint: null,
  videoDone: false,
  stopRequested: false,
};

let sdk = null;
const sseClients = new Set();

function broadcast(obj) {
  const line = `data: ${JSON.stringify(obj)}\n\n`;
  for (const res of sseClients) {
    try { res.write(line); } catch { /* client gone */ }
  }
}

function topExpr(scores) {
  if (!scores || !scores.length) return null;
  let best = scores[0];
  for (const s of scores) if ((s.confidence || 0) > (best.confidence || 0)) best = s;
  return { type: best.type, confidence: Math.round((best.confidence || 0) * 10) / 10 };
}

function onMetrics(buf, tsBig) {
  const ts = Number(tsBig);
  if (state.firstTsUs === null) state.firstTsUs = ts;
  state.lastTsUs = ts;
  const t = Math.round(((ts - state.firstTsUs) / 1e6) * 1000) / 1000;
  let m;
  try { m = decodeMetrics(buf); } catch { return; }
  const mj = m.toJSON ? m.toJSON() : m;
  const c = mj.cardio || {};
  const b = mj.breathing || {};
  const f = mj.face || {};
  const p = c.pulseRate && c.pulseRate.length ? c.pulseRate[c.pulseRate.length - 1] : null;
  const br = b.rate && b.rate.length ? b.rate[b.rate.length - 1] : null;
  const h = c.hrv && c.hrv.length ? c.hrv[c.hrv.length - 1] : null;
  const up = b.upperTrace && b.upperTrace.length ? b.upperTrace[b.upperTrace.length - 1] : null;
  const lo = b.lowerTrace && b.lowerTrace.length ? b.lowerTrace[b.lowerTrace.length - 1] : null;
  const ex = f.expression && f.expression.length ? topExpr(f.expression[f.expression.length - 1].scores) : null;

  const pkt = { t };
  if (p) { pkt.p = Math.round(p.value * 10) / 10; pkt.pc = Math.round(p.confidence || 0); if (p.stable) pkt.ps = 1; }
  if (br) { pkt.b = Math.round(br.value * 10) / 10; pkt.bc = Math.round(br.confidence || 0); if (br.stable) pkt.bs = 1; }
  if (h) { pkt.h = Math.round(h.rmssd * 10) / 10; pkt.hn = Math.round(h.meanNn || 0); pkt.hs = h.stable ? 1 : 0; }
  if (up && typeof up.value === 'number') pkt.u = Math.round(up.value * 1000) / 1000;
  if (lo && typeof lo.value === 'number') pkt.l = Math.round(lo.value * 1000) / 1000;
  if (ex) { pkt.e = ex.type; pkt.ec = ex.confidence; }

  // landmarks: keep and forward one snapshot per second (478 points)
  const lm = f.landmarks && f.landmarks.length ? f.landmarks[f.landmarks.length - 1] : null;
  if (lm && lm.value && lm.value.length && Math.floor(t) > state.lastLmSec) {
    state.lastLmSec = Math.floor(t);
    const pts = lm.value.map((q) => [Math.round(q.x), Math.round(q.y)]);
    state.landmarks.push({ t, pts });
    pkt.lm = pts;
  }
  state.packets.push(pkt);
  broadcast({ type: 'packet', pkt });
}

// ---------------------------------------------------------------------------
// SDK session lifecycle
// ---------------------------------------------------------------------------
function startSession(mode) {
  if (state.running) return { ok: false, error: 'already running' };
  Object.assign(state, {
    running: true, mode, takeId: `take-${Date.now()}`, startedAt: Date.now(),
    firstTsUs: null, lastTsUs: null, packets: [], landmarks: [], lastLmSec: -1,
    valCounts: {}, valHint: null, videoDone: false, stopRequested: false,
  });
  sdk = new SmartSpectraSDK({
    apiKey: API_KEY,
    requestedMetrics: [...breathingMetrics, ...cardioMetrics, ...faceMetrics],
    enableTelemetry: false, // opt out of SDK telemetry (see README: Consent & Data Handling)
    logLevel: 2,
  });
  sdk.on('processingStatus', (status) => broadcast({ type: 'status', status }));
  sdk.on('validationStatus', (code, ts, hint) => {
    state.valCounts[code] = (state.valCounts[code] || 0) + 1;
    if (hint !== state.valHint) state.valHint = hint;
    broadcast({ type: 'validation', code, hint, t: state.firstTsUs === null ? 0 : Math.round((Number(ts) - state.firstTsUs) / 1e4) / 100 });
  });
  sdk.on('metrics', onMetrics);
  sdk.on('error', (code, message, retryable) => {
    console.error('[sdk error]', code, message, retryable);
    broadcast({ type: 'sdk_error', code, message });
  });
  sdk.useCustomInput(FrameTransform.kNone);
  sdk.start();
  broadcast({ type: 'session', state: 'started', mode, takeId: state.takeId, takeSeconds: TAKE_SECONDS });
  if (mode === 'video') {
    if (!VIDEO) { finishSession('error'); return { ok: false, error: 'no --video configured' }; }
    feedVideo(VIDEO).catch((e) => { console.error('video feed error', e); finishSession('error'); });
  }
  return { ok: true };
}

async function* frameIter(stream, frameBytes) {
  let buf = Buffer.alloc(0);
  for await (const chunk of stream) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= frameBytes) {
      yield buf.subarray(0, frameBytes);
      buf = buf.subarray(frameBytes);
    }
  }
}

function probeFps(file) {
  try {
    const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' });
    const [a, b2] = (r.stdout || '').trim().split('/').map(Number);
    if (a && b2) return a / b2;
  } catch { /* ignore */ }
  return 30;
}

async function feedVideo(file) {
  // The demo clip is 640x480 H.264 (see README § Demo footage). Decode to raw RGB24
  // and push frames into the SDK with evenly spaced capture timestamps.
  const W = 640, H = 480, FRAME_BYTES = W * H * 3;
  const fps = probeFps(file);
  const ff = spawn('ffmpeg', ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const t0 = Date.now();
  let i = 0;
  for await (const frame of frameIter(ff.stdout, FRAME_BYTES)) {
    if (!state.running || state.stopRequested) break;
    const target = t0 + (i * 1000) / fps;
    const wait = target - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const tsUs = Math.round((i * 1e6) / fps);
    try { sdk.sendFrame(Buffer.from(frame), W, H, W * 3, PixelFormat.kRGB, tsUs); } catch (e) {
      console.error('sendFrame failed at', i, e.message);
      break;
    }
    i++;
  }
  try { ff.kill(); } catch { /* ignore */ }
  state.videoDone = true;
  broadcast({ type: 'video_end', frames: i });
  // Let the tail of the pipeline flush before stopping the session.
  setTimeout(() => { if (state.running) finishSession('video_end'); }, 1200);
}

async function finishSession(why) {
  if (!state.running) return;
  state.running = false;
  state.stopRequested = true;
  try { await sdk.stopAsync(); } catch (e) { console.warn('stopAsync:', e.message); }
  try { await sdk.destroy(); } catch { /* ignore */ }
  sdk = null;

  const packets = state.packets;
  const pulses = packets.filter((p) => p.p !== undefined);
  const breaths = packets.filter((p) => p.b !== undefined);
  const hrvs = packets.filter((p) => p.h !== undefined);
  const summary = {
    frames: packets.length,
    durationSec: packets.length ? packets[packets.length - 1].t : 0,
    validationOk: state.valCounts[0] || 0,
    pulse: pulses.length ? { first: pulses[0].p, last: pulses[pulses.length - 1].p, min: Math.min(...pulses.map((p) => p.p)), max: Math.max(...pulses.map((p) => p.p)), n: pulses.length } : null,
    breath: breaths.length ? { first: breaths[0].b, last: breaths[breaths.length - 1].b, n: breaths.length } : null,
    hrv: hrvs.length ? { first: hrvs[0].h, max: Math.max(...hrvs.map((h) => h.h)), last: hrvs[hrvs.length - 1].h, n: hrvs.length } : null,
    landmarksSec: state.landmarks.length,
  };
  const take = {
    meta: {
      app: 'HEARTTAPE', generatedAt: new Date().toISOString(), mode: state.mode,
      source: state.mode === 'video' ? path.basename(VIDEO) : 'live camera (frames processed locally)',
      sdk: '@smartspectra/node-sdk 3.5.0', telemetry: false, why,
    },
    summary, landmarks: state.landmarks, packets,
  };
  const file = path.join(OUT, `${state.takeId}.json`);
  try { fs.writeFileSync(file, JSON.stringify(take)); } catch (e) { console.warn('save take failed', e.message); }
  broadcast({ type: 'session', state: 'stopped', why, takeId: state.takeId, summary, url: `/takes/${state.takeId}.json` });
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4',
  '.md': 'text/markdown; charset=utf-8',
};

function sendFile(res, file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

function sendVideo(req, res, file) {
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('no video'); return; }
  const size = fs.statSync(file).size;
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? Number(m[1]) : 0;
    const end = m && m[2] ? Number(m[2]) : size - 1;
    res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(file).pipe(res);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = decodeURIComponent(url.pathname);

  if (p === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ type: 'hello', video: Boolean(VIDEO), videoName: VIDEO ? path.basename(VIDEO) : null, takeSeconds: TAKE_SECONDS, running: state.running })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }
  if (p === '/api/start' && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    let mode = 'camera';
    try { mode = JSON.parse(body || '{}').mode || (VIDEO ? 'video' : 'camera'); } catch { /* ignore */ }
    if (mode === 'video' && !VIDEO) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'no video configured' })); return; }
    const r = startSession(mode);
    res.writeHead(r.ok ? 200 : 409, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r));
    return;
  }
  if (p === '/api/stop' && req.method === 'POST') {
    await finishSession('user');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (p === '/video') { if (!VIDEO) { res.writeHead(404); res.end(); return; } return sendVideo(req, res, VIDEO); }
  if (p.startsWith('/sessions/')) return sendFile(res, path.join(SESSIONS, path.basename(p)));
  if (p.startsWith('/takes/')) return sendFile(res, path.join(OUT, path.basename(p)));
  if (p === '/') return sendFile(res, path.join(PUBLIC, 'index.html'));
  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  return sendFile(res, path.join(PUBLIC, path.basename(p)));
});

// ---------------------------------------------------------------------------
// WebSocket: camera frames from the page (RGB24 + float64 timestamp ms)
// ---------------------------------------------------------------------------
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => {
  ws.on('message', (data) => {
    if (!state.running || state.mode !== 'camera' || !sdk) return;
    if (data.length < 9) return;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const tsMs = view.getFloat64(0, true);
    const rgb = data.subarray(8);
    // 640x480 RGB24 (the page resizes its canvas to this size)
    if (rgb.length !== 640 * 480 * 3) return;
    const tsUs = Math.round(tsMs * 1000);
    if (state.lastTsUs !== null && tsUs <= state.lastTsUs) return; // keep timestamps strictly increasing
    try { sdk.sendFrame(Buffer.from(rgb), 640, 480, 640 * 3, PixelFormat.kRGB, tsUs); } catch (e) {
      broadcast({ type: 'sdk_error', code: 0, message: e.message });
    }
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`HEARTTAPE — http://127.0.0.1:${PORT}`);
  console.log(`mode: ${VIDEO ? `video (${VIDEO})` : 'camera'} · take ${TAKE_SECONDS}s · telemetry off · output ${OUT}`);
  if (VIDEO) console.log(`video endpoint: /video · sessions: /sessions`);
});

process.on('SIGINT', async () => {
  try { await finishSession('signal'); } catch { /* ignore */ }
  process.exit(0);
});
