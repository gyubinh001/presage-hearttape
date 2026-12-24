// make_session.mjs — turn a raw probe jsonl (SDK events) into a compact session JSON
// used by the UI replay and by the offline audio renderer.
//
// Usage: node scripts/make_session.mjs <probe.jsonl> <session.json> [--clip name] [--source text]
import fs from 'node:fs';

const [inFile, outFile, ...rest] = process.argv.slice(2);
const opt = (name, def) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : def;
};
const clipName = opt('--clip', 'clip_ash_60_120.mp4');
const sourceText = opt('--source', 'UBFC-rPPG-style public rPPG research clip (Kaggle: ashfakyeafi/rppg-dataset, subject_002/trial_002, 60–120 s)');

function topExpr(scores) {
  if (!scores || !scores.length) return null;
  let best = scores[0];
  for (const s of scores) if ((s.confidence || 0) > (best.confidence || 0)) best = s;
  return { type: best.type, confidence: Math.round((best.confidence || 0) * 10) / 10 };
}

const packets = [];
const landmarks = [];
let lastLmSecond = -1;
let validationCounts = {};
let t0 = null;
let tEnd = 0;

for (const line of fs.readFileSync(inFile, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  let r;
  try { r = JSON.parse(line); } catch { continue; }
  if (r.type === 'validation') {
    validationCounts[r.code] = (validationCounts[r.code] || 0) + 1;
    continue;
  }
  if (r.type !== 'metrics') continue;
  const t = r.ts / 1e6;
  if (t0 === null) t0 = t;
  tEnd = Math.max(tEnd, t);
  const m = r.m || {};
  const c = m.cardio || {};
  const b = m.breathing || {};
  const f = m.face || {};
  const p = c.pulseRate && c.pulseRate.length ? c.pulseRate[c.pulseRate.length - 1] : null;
  const br = b.rate && b.rate.length ? b.rate[b.rate.length - 1] : null;
  const h = c.hrv && c.hrv.length ? c.hrv[c.hrv.length - 1] : null;
  const up = b.upperTrace && b.upperTrace.length ? b.upperTrace[b.upperTrace.length - 1] : null;
  const lo = b.lowerTrace && b.lowerTrace.length ? b.lowerTrace[b.lowerTrace.length - 1] : null;
  const ex = f.expression && f.expression.length ? topExpr(f.expression[f.expression.length - 1].scores) : null;
  const pkt = { t: Math.round(t * 1000) / 1000 };
  if (p) { pkt.p = Math.round(p.value * 10) / 10; pkt.pc = Math.round(p.confidence || 0); if (p.stable) pkt.ps = 1; }
  if (br) { pkt.b = Math.round(br.value * 10) / 10; pkt.bc = Math.round(br.confidence || 0); if (br.stable) pkt.bs = 1; }
  if (h) { pkt.h = Math.round(h.rmssd * 10) / 10; pkt.hn = Math.round(h.meanNn || 0); pkt.hs = h.stable ? 1 : 0; }
  if (up && typeof up.value === 'number') pkt.u = Math.round(up.value * 1000) / 1000;
  if (lo && typeof lo.value === 'number') pkt.l = Math.round(lo.value * 1000) / 1000;
  if (ex) { pkt.e = ex.type; pkt.ec = ex.confidence; }
  // landmarks: keep one snapshot per second (478 [x,y] points)
  const lm = f.landmarks && f.landmarks.length ? f.landmarks[f.landmarks.length - 1] : null;
  if (lm && lm.value && lm.value.length && Math.floor(t) > lastLmSecond) {
    lastLmSecond = Math.floor(t);
    landmarks.push({ t: Math.round(t * 1000) / 1000, pts: lm.value.map((q) => [Math.round(q.x), Math.round(q.y)]) });
  }
  packets.push(pkt);
}

const pulses = packets.filter((p) => p.p !== undefined);
const breaths = packets.filter((p) => p.b !== undefined);
const hrvs = packets.filter((p) => p.h !== undefined);

const summary = {
  frames: packets.length,
  durationSec: Math.round(tEnd * 1000) / 1000,
  validationOk: validationCounts[0] || 0,
  pulse: pulses.length ? { first: pulses[0].p, last: pulses[pulses.length - 1].p, min: Math.min(...pulses.map((p) => p.p)), max: Math.max(...pulses.map((p) => p.p)), n: pulses.length } : null,
  breath: breaths.length ? { first: breaths[0].b, last: breaths[breaths.length - 1].b, n: breaths.length } : null,
  hrv: hrvs.length ? { first: hrvs[0].h, max: Math.max(...hrvs.map((h) => h.h)), last: hrvs[hrvs.length - 1].h, n: hrvs.length } : null,
  landmarksSec: landmarks.length,
};

const session = {
  meta: {
    app: 'HEARTTAPE',
    generatedAt: new Date().toISOString(),
    clip: clipName,
    source: sourceText,
    sdk: '@smartspectra/node-sdk 3.5.0',
    metrics: ['breathingMetrics', 'cardioMetrics', 'faceMetrics'],
    note: 'Every number in this file is a decoded SmartSpectra SDK metrics packet; none are simulated.',
  },
  summary,
  landmarks,
  packets,
};
fs.writeFileSync(outFile, JSON.stringify(session));
console.log(JSON.stringify(summary, null, 2));
console.log('wrote', outFile, (fs.statSync(outFile).size / 1e6).toFixed(2), 'MB');
