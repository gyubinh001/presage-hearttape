// probe.mjs — feed a video file through SmartSpectra via useCustomInput/sendFrame
// and record every SDK event. Used to learn which live signals this clip yields.
//
// Usage: node scripts/probe.mjs <video.mp4> <timestamps.txt> <out.jsonl> [speed]
//   timestamps.txt: 3-line UBFC ground truth (line 3 = capture times, seconds) or one per line
import {
  SmartSpectraSDK, PixelFormat, FrameTransform, decodeMetrics,
  breathingMetrics, cardioMetrics, faceMetrics,
} from '@smartspectra/node-sdk';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const [video, tsFile, outFile, speedArg] = process.argv.slice(2);
const speed = speedArg ? Number(speedArg) : 1;
const W = 640, H = 480, FRAME_BYTES = W * H * 3;

const raw = fs.readFileSync(tsFile, 'utf8').trim().split('\n');
const rawTs = raw.length === 3
  ? raw[2].trim().split(/\s+/).map(Number)
  : raw.map(Number);
// Sanitise: the UBFC timestamps contain one duplicate; keep them strictly increasing.
const tsSec = rawTs.slice();
const diffs = tsSec.slice(1).map((v, i) => v - tsSec[i]).filter((d) => d > 0).sort((a, b) => a - b);
const medDt = diffs[Math.floor(diffs.length / 2)];
for (let i = 1; i < tsSec.length; i++) if (tsSec[i] <= tsSec[i - 1]) tsSec[i] = tsSec[i - 1] + medDt;
console.log('timestamps:', tsSec.length, 'frames;', tsSec[0], '→', tsSec[tsSec.length - 1], 's');

const apiKey = process.env.PRESAGE_API_KEY_SHELL || process.env.PRESAGE_API_KEY || '';
if (!apiKey) { console.error('no api key'); process.exit(1); }

const out = fs.createWriteStream(outFile);
const log = (o) => out.write(JSON.stringify(o) + '\n');

const sdk = new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [...breathingMetrics, ...cardioMetrics, ...faceMetrics],
  enableTelemetry: false,
  logLevel: Number(process.env.PROBE_LOGLEVEL ?? 2),
});

let metricCount = 0;
const validationCounts = {};

sdk.on('processingStatus', (st) => { console.log('[status]', st); log({ t: Date.now(), type: 'status', st }); });
sdk.on('validationStatus', (code, ts, hint) => {
  validationCounts[code] = (validationCounts[code] || 0) + 1;
  log({ t: Date.now(), type: 'validation', code, ts: Number(ts), hint });
});
sdk.on('error', (code, msg, retry) => { console.log('[error]', code, msg, retry); log({ t: Date.now(), type: 'error', code, msg, retry }); });
sdk.on('metrics', (buf, ts) => {
  metricCount++;
  let m;
  try { m = decodeMetrics(buf); } catch (e) { log({ type: 'decode_error', err: String(e) }); return; }
  const j = m.toJSON ? m.toJSON() : m;
  if (metricCount <= 2) console.log('[metrics sample]', JSON.stringify(j).slice(0, 1500));
  log({ t: Date.now(), type: 'metrics', ts: Number(ts), m: j });
});

async function* frameIter(stream) {
  let buf = Buffer.alloc(0);
  for await (const chunk of stream) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= FRAME_BYTES) {
      yield buf.subarray(0, FRAME_BYTES);
      buf = buf.subarray(FRAME_BYTES);
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ff = spawn('ffmpeg', ['-v', 'error', '-i', video, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });

async function main() {
  sdk.useCustomInput(FrameTransform.kNone);
  sdk.start();
  console.log('SDK started; streaming', video, 'speed', speed);
  const t0 = Date.now();
  let i = 0;
  for await (const frame of frameIter(ff.stdout)) {
    if (i >= tsSec.length) break;
    if (speed > 0) {
      const wait = t0 + (tsSec[i] * 1000) / speed - Date.now();
      if (wait > 0) await sleep(wait);
    }
    sdk.sendFrame(Buffer.from(frame), W, H, W * 3, PixelFormat.kRGB, Math.round(tsSec[i] * 1e6));
    i++;
  }
  console.log('frames sent', i);
  await sleep(5000);
  try { await sdk.stopAsync(); } catch (e) { console.log('stopAsync err', e.message); }
  try { await sdk.destroy(); } catch (e) {}
  console.log('DONE metricCount=', metricCount, 'validationCounts=', JSON.stringify(validationCounts));
  log({ type: 'summary', metricCount, validationCounts, frames: i });
  out.end();
  await sleep(300);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
