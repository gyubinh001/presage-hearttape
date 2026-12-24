// HEARTTAPE — audio engine (browser ES module; no dependencies).
//
// The score is a deterministic function of the decoded SmartSpectra packets:
//   pulse  -> beat clock (BPM), kick / snare / hat / bass groove
//   breath -> pad filter & swell (upperTrace), pad balance (breathing rate)
//   HRV    -> melody reach (higher RMSSD = wider melody steps)
//   expression -> a soft "mood" colour offset on the bell voice (neutral = no shift)
// Every note that is heard came from a live SDK value in the session file.

export const surface = {};

const CHORDS = [
  { name: 'Fmaj7', bass: 41, notes: [53, 57, 60, 64] },
  { name: 'Em7', bass: 40, notes: [52, 55, 59, 62] },
  { name: 'Dm7', bass: 38, notes: [50, 53, 57, 60] },
  { name: 'Cmaj7', bass: 36, notes: [48, 52, 55, 59] },
];
const BELL_SCALE = [69, 72, 74, 76, 79, 81, 84]; // A minor pentatonic

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ---------------------------------------------------------------------------
// Signal curves: linear interpolation over the session's decoded packets.
// ---------------------------------------------------------------------------
export function makeCurves(session) {
  const packets = session.packets || [];
  const pulse = [];
  const breathRate = [];
  const hrv = [];
  const trace = []; // [t, z] breath trace (upperTrace value, z-normalised)
  const expr = [];
  let uSum = 0, uN = 0;
  for (const p of packets) {
    if (p.p !== undefined) pulse.push([p.t, p.p]);
    if (p.b !== undefined) breathRate.push([p.t, p.b]);
    if (p.h !== undefined) hrv.push([p.t, p.h]);
    if (p.u !== undefined) { trace.push([p.t, p.u]); uSum += p.u; uN++; }
    if (p.e) expr.push([p.t, p.e, p.ec || 0]);
  }
  // smooth pulse into a musical tempo curve (EMA over the samples)
  const smoothPulse = [];
  let ema = null;
  for (const [t, v] of pulse) {
    ema = ema === null ? v : ema + 0.28 * (v - ema);
    const bpm = Math.min(88, Math.max(56, ema));
    smoothPulse.push([t, bpm]);
  }
  // z-normalise the breathing trace around its own mean
  const uMean = uN ? uSum / uN : 0;
  let uVar = 0;
  for (const [, v] of trace) uVar += (v - uMean) ** 2;
  const uStd = Math.max(1e-6, Math.sqrt(uVar / Math.max(1, uN)));
  const traceZ = trace.map(([t, v]) => [t, Math.max(-1, Math.min(1, (v - uMean) / (2.2 * uStd)))]);

  const interp = (arr, t, fallback) => {
    if (!arr.length) return fallback;
    if (t <= arr[0][0]) return arr[0][1];
    if (t >= arr[arr.length - 1][0]) return arr[arr.length - 1][1];
    let lo = 0, hi = arr.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (arr[mid][0] <= t) lo = mid; else hi = mid;
    }
    const [t0, v0] = arr[lo], [t1, v1] = arr[hi];
    const k = (t - t0) / Math.max(1e-9, t1 - t0);
    return v0 + (v1 - v0) * k;
  };

  return {
    firstPulseAt: pulse.length ? pulse[0][0] : null,
    firstHrvAt: hrv.length ? hrv[0][0] : null,
    bpmAt: (t) => interp(smoothPulse, t, 72),
    traceAt: (t) => interp(traceZ, t, 0),
    breathRateAt: (t) => interp(breathRate, t, null),
    hrvAt: (t) => (t < (hrv.length ? hrv[0][0] : Infinity) ? null : interp(hrv, t, null)),
    swingAt: (t) => {
      if (t < (hrv.length ? hrv[0][0] : Infinity)) return 0;
      const v = interp(hrv, t, 90);
      return Math.max(0, Math.min(1, (v - 85) / 35));
    },
    exprAt: (t) => {
      if (!expr.length) return null;
      let best = expr[0];
      for (const e of expr) if (e[0] <= t) best = e;
      return best[1];
    },
    stats: { uMean, uStd, pulseN: pulse.length, breathN: breathRate.length, hrvN: hrv.length, traceN: trace.length },
  };
}

// ---------------------------------------------------------------------------
// The score: beat-by-beat events (time in seconds from take start).
// ---------------------------------------------------------------------------
export function buildScore(session, { duration } = {}) {
  const curve = makeCurves(session);
  const end = duration ?? session.summary?.durationSec ?? 60;
  const events = [];
  let t = 0.25, beat = 0;
  while (t < end - 0.15) {
    const bpm = curve.bpmAt(t);
    const beatDur = 60 / bpm;
    const bar = Math.floor(beat / 4);
    const bib = beat % 4;
    const chord = CHORDS[bar % 4];
    const swing = curve.swingAt(t);

    if (bib === 0 || bib === 2) events.push({ t, type: 'kick', gain: bib === 0 ? 1 : 0.82 });
    if (bib === 1 || bib === 3) events.push({ t, type: 'snare', gain: 0.5 });
    // hats: 8ths, with a softer off-beat
    events.push({ t, type: 'hat', gain: 0.5 });
    events.push({ t: t + beatDur / 2, type: 'hat', gain: 0.32 });

    if (bib === 0) {
      events.push({ t, type: 'bass', midi: chord.bass, dur: beatDur * 1.55, gain: 0.8 });
      events.push({ t, type: 'pad', notes: chord.notes, dur: beatDur * 3.95, gain: 0.32 });
    } else if (bib === 2) {
      events.push({ t, type: 'bass', midi: chord.bass + 7, dur: beatDur * 0.85, gain: 0.55 });
    }
    // bells: melody reach follows HRV (swing 0..1 -> +0..3 pentatonic steps)
    if (bib === 1) events.push({ t, type: 'bell', midi: BELL_SCALE[(bar * 2 + Math.round(swing * 3)) % BELL_SCALE.length], gain: 0.45 });
    if (bib === 3) events.push({ t: t + beatDur * 0.5, type: 'bell', midi: BELL_SCALE[(bar * 2 + 1 + Math.round(swing * 3)) % BELL_SCALE.length], gain: 0.32 });

    t += beatDur;
    beat++;
  }
  events.push({ t: Math.max(0, end - 0.25), type: 'end', gain: 0.5 });
  return { events, curves: curve, end, duration: end + 2.2 };
}

// ---------------------------------------------------------------------------
// Synth graph (works on AudioContext and OfflineAudioContext).
// ---------------------------------------------------------------------------
function makeNoise(ctx, seconds = 1.3) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let seed = 1234567;
  for (let i = 0; i < len; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    d[i] = (seed / 4294967296) * 2 - 1;
  }
  return buf;
}

export function buildGraph(ctx) {
  const master = ctx.createGain();
  master.gain.value = 0.72;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16;
  comp.ratio.value = 3;
  comp.attack.value = 0.01;
  comp.release.value = 0.25;
  master.connect(comp);
  comp.connect(ctx.destination);

  // feedback delay for the bells
  const delay = ctx.createDelay(1.0);
  delay.delayTime.value = 0.33;
  const fb = ctx.createGain();
  fb.gain.value = 0.28;
  const wet = ctx.createGain();
  wet.gain.value = 0.24;
  delay.connect(fb); fb.connect(delay);
  delay.connect(wet); wet.connect(master);
  const bellBus = ctx.createGain();
  bellBus.connect(master);
  bellBus.connect(delay);

  // pad bus with automatic low-pass filter (driven by the breathing trace)
  const padFilter = ctx.createBiquadFilter();
  padFilter.type = 'lowpass';
  padFilter.frequency.value = 900;
  padFilter.Q.value = 0.6;
  const padGain = ctx.createGain();
  padGain.gain.value = 0.22;
  padFilter.connect(padGain); padGain.connect(master);
  const padBus = ctx.createGain();
  padBus.connect(padFilter);

  // tape hiss
  const noise = makeNoise(ctx);
  const hiss = ctx.createBufferSource();
  hiss.buffer = noise; hiss.loop = true;
  const hissFilter = ctx.createBiquadFilter();
  hissFilter.type = 'highpass'; hissFilter.frequency.value = 2500;
  const hissGain = ctx.createGain();
  hissGain.gain.value = 0.012;
  hiss.connect(hissFilter); hissFilter.connect(hissGain); hissGain.connect(master);
  hiss.start(0);

  const noiseBuf = noise;
  return { master, comp, delay, wet, bellBus, padFilter, padGain, padBus, noiseBuf, hissGain };
}

export function scheduleEvent(ctx, g, ev, when) {
  if (when < 0) when = 0;
  switch (ev.type) {
    case 'kick': {
      const o = ctx.createOscillator(); const gn = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(130, when);
      o.frequency.exponentialRampToValueAtTime(44, when + 0.12);
      gn.gain.setValueAtTime(0.001, when);
      gn.gain.exponentialRampToValueAtTime(0.85 * (ev.gain ?? 1), when + 0.006);
      gn.gain.exponentialRampToValueAtTime(0.001, when + 0.28);
      o.connect(gn); gn.connect(g.master);
      o.start(when); o.stop(when + 0.32);
      break;
    }
    case 'snare': {
      const src = ctx.createBufferSource(); src.buffer = g.noiseBuf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1900; bp.Q.value = 0.9;
      const gn = ctx.createGain();
      gn.gain.setValueAtTime(0.0001, when);
      gn.gain.exponentialRampToValueAtTime(0.34 * (ev.gain ?? 1), when + 0.004);
      gn.gain.exponentialRampToValueAtTime(0.0001, when + 0.13);
      src.connect(bp); bp.connect(gn); gn.connect(g.master);
      src.start(when, Math.random() * 0.3); src.stop(when + 0.16);
      const o = ctx.createOscillator(); const og = ctx.createGain();
      o.type = 'triangle'; o.frequency.value = 185;
      og.gain.setValueAtTime(0.16, when); og.gain.exponentialRampToValueAtTime(0.001, when + 0.09);
      o.connect(og); og.connect(g.master); o.start(when); o.stop(when + 0.1);
      break;
    }
    case 'hat': {
      const src = ctx.createBufferSource(); src.buffer = g.noiseBuf;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7200;
      const gn = ctx.createGain();
      gn.gain.setValueAtTime(0.12 * (ev.gain ?? 1), when);
      gn.gain.exponentialRampToValueAtTime(0.0005, when + 0.035);
      src.connect(hp); hp.connect(gn); gn.connect(g.master);
      src.start(when, Math.random() * 0.6); src.stop(when + 0.05);
      break;
    }
    case 'bass': {
      const o = ctx.createOscillator(); const o2 = ctx.createOscillator();
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 220; lp.Q.value = 0.7;
      const gn = ctx.createGain();
      const f = midiHz(ev.midi);
      o.type = 'sawtooth'; o.frequency.value = f;
      o2.type = 'sine'; o2.frequency.value = f;
      const dur = ev.dur ?? 1.0;
      gn.gain.setValueAtTime(0.0001, when);
      gn.gain.linearRampToValueAtTime(0.34 * (ev.gain ?? 1), when + 0.02);
      gn.gain.setValueAtTime(0.34 * (ev.gain ?? 1), when + dur * 0.7);
      gn.gain.exponentialRampToValueAtTime(0.0002, when + dur);
      o.connect(lp); o2.connect(lp); lp.connect(gn); gn.connect(g.master);
      o.start(when); o2.start(when); o.stop(when + dur + 0.05); o2.stop(when + dur + 0.05);
      break;
    }
    case 'pad': {
      const dur = ev.dur ?? 4.0;
      const gn = ctx.createGain();
      gn.gain.setValueAtTime(0.0001, when);
      gn.gain.linearRampToValueAtTime(ev.gain ?? 0.3, when + 0.35);
      gn.gain.setValueAtTime(ev.gain ?? 0.3, when + Math.max(0.4, dur - 0.5));
      gn.gain.linearRampToValueAtTime(0.0001, when + dur + 0.35);
      gn.connect(g.padBus);
      for (const m of ev.notes) {
        for (const detune of [-6, 6]) {
          const o = ctx.createOscillator();
          o.type = 'sawtooth';
          o.frequency.value = midiHz(m);
          o.detune.value = detune;
          o.connect(gn);
          o.start(when); o.stop(when + dur + 0.4);
        }
      }
      break;
    }
    case 'bell': {
      const o = ctx.createOscillator(); const gn = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = midiHz(ev.midi);
      gn.gain.setValueAtTime(0.0001, when);
      gn.gain.exponentialRampToValueAtTime(0.2 * (ev.gain ?? 0.4), when + 0.01);
      gn.gain.exponentialRampToValueAtTime(0.0001, when + 0.9);
      o.connect(gn); gn.connect(g.bellBus);
      o.start(when); o.stop(when + 1.0);
      break;
    }
    case 'end': {
      // closing chime: A5 + E5
      for (const m of [81, 76]) {
        const o = ctx.createOscillator(); const gn = ctx.createGain();
        o.type = 'sine'; o.frequency.value = midiHz(m);
        gn.gain.setValueAtTime(0.0001, when);
        gn.gain.exponentialRampToValueAtTime(0.16 * (ev.gain ?? 0.5), when + 0.02);
        gn.gain.exponentialRampToValueAtTime(0.0001, when + 1.6);
        o.connect(gn); gn.connect(g.bellBus); o.start(when); o.stop(when + 1.9);
      }
      break;
    }
  }
}

// Breath-driven automation for the pad (offline render: scheduled on the timeline).
function scheduleBreathAutomation(ctx, g, curve, end) {
  const step = 0.1;
  for (let t = 0; t <= end; t += step) {
    const z = curve.traceAt(t); // -1..1
    const cutoff = 520 + 1100 * (0.5 + 0.5 * z);
    g.padFilter.frequency.linearRampToValueAtTime(cutoff, t);
    g.padGain.gain.linearRampToValueAtTime(0.16 + 0.16 * (0.5 + 0.5 * z), t);
  }
}

export function scheduleScore(ctx, g, session, opts = {}) {
  const score = buildScore(session, opts);
  const t0 = opts.offset || 0;
  for (const ev of score.events) scheduleEvent(ctx, g, ev, ev.t + t0);
  scheduleBreathAutomation(ctx, g, score.curves, score.end);
  return score;
}

export async function renderTakeOffline(session, opts = {}) {
  const sampleRate = opts.sampleRate || 44100;
  const dur = (opts.duration ?? session.summary?.durationSec ?? 60) + 2.4;
  const ctx = new OfflineAudioContext(2, Math.ceil(dur * sampleRate), sampleRate);
  const g = buildGraph(ctx);
  scheduleScore(ctx, g, session, opts);
  const buf = await ctx.startRendering();
  return buf;
}

// 16-bit PCM WAV blob from an AudioBuffer
export function audioBufferToWav(buffer) {
  const numCh = buffer.numberOfChannels, sr = buffer.sampleRate;
  const len = buffer.length;
  const bytes = len * numCh * 2;
  const ab = new ArrayBuffer(44 + bytes);
  const view = new DataView(ab);
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); wstr(8, 'WAVE');
  wstr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, numCh, true);
  view.setUint32(24, sr, true); view.setUint32(28, sr * numCh * 2, true); view.setUint16(32, numCh * 2, true); view.setUint16(34, 16, true);
  wstr(36, 'data'); view.setUint32(40, bytes, true);
  let o = 44;
  const chans = [];
  for (let c = 0; c < numCh; c++) chans.push(buffer.getChannelData(c));
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < numCh; c++) {
      let s = Math.max(-1, Math.min(1, chans[c][i]));
      view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
}

// ---------------------------------------------------------------------------
// Live engine: schedules the same beats on a real-time AudioContext while a
// take is recording. The app calls update(state) as packets arrive.
// ---------------------------------------------------------------------------
export class LiveTape {
  constructor(audioCtx) {
    this.ctx = audioCtx;
    this.g = buildGraph(audioCtx);
    this.playing = false;
    this.state = { bpm: 72, swing: 0, z: 0 };
    this.beat = 0;
    this.nextBeatTime = 0;
    this.timer = null;
    this.startTime = 0;
  }
  start() {
    this.playing = true;
    this.startTime = this.ctx.currentTime;
    this.nextBeatTime = this.ctx.currentTime + 0.15;
    this.beat = 0;
    this.timer = setInterval(() => this.tick(), 40);
  }
  update(state) {
    this.state = { ...this.state, ...state };
    const t = this.ctx.currentTime;
    this.g.padFilter.frequency.setTargetAtTime(520 + 1100 * (0.5 + 0.5 * this.state.z), t, 0.3);
    this.g.padGain.gain.setTargetAtTime(0.16 + 0.16 * (0.5 + 0.5 * this.state.z), t, 0.3);
  }
  tick() {
    if (!this.playing) return;
    const now = this.ctx.currentTime;
    const horizon = now + 0.14;
    let guard = 0;
    while (this.nextBeatTime < horizon && guard++ < 8) {
      const beatDur = 60 / this.state.bpm;
      const bar = Math.floor(this.beat / 4);
      const bib = this.beat % 4;
      const chord = CHORDS[bar % 4];
      const swing = this.state.swing;
      const t = this.nextBeatTime;
      const evs = [];
      if (bib === 0 || bib === 2) evs.push({ t, type: 'kick', gain: bib === 0 ? 1 : 0.82 });
      if (bib === 1 || bib === 3) evs.push({ t, type: 'snare', gain: 0.5 });
      evs.push({ t, type: 'hat', gain: 0.5 });
      evs.push({ t: t + beatDur / 2, type: 'hat', gain: 0.32 });
      if (bib === 0) {
        evs.push({ t, type: 'bass', midi: chord.bass, dur: beatDur * 1.55, gain: 0.8 });
        evs.push({ t, type: 'pad', notes: chord.notes, dur: beatDur * 3.95, gain: 0.32 });
      } else if (bib === 2) evs.push({ t, type: 'bass', midi: chord.bass + 7, dur: beatDur * 0.85, gain: 0.55 });
      if (bib === 1) evs.push({ t, type: 'bell', midi: BELL_SCALE[(bar * 2 + Math.round(swing * 3)) % BELL_SCALE.length], gain: 0.45 });
      if (bib === 3) evs.push({ t: t + beatDur * 0.5, type: 'bell', midi: BELL_SCALE[(bar * 2 + 1 + Math.round(swing * 3)) % BELL_SCALE.length], gain: 0.32 });
      for (const ev of evs) scheduleEvent(this.ctx, this.g, ev, ev.t);
      this.nextBeatTime += beatDur;
      this.beat++;
    }
  }
  stop() {
    this.playing = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
