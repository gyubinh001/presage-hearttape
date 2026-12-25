# HEARTTAPE

**A 60-second song your heart and lungs write.**

Press one button, sit still for a minute, and walk away with a lo-fi take whose
beat clock is your pulse, whose pad opens with your breath, whose melody reach
moves with your HRV — and whose cassette sleeve is drawn from your face's 478
landmarks.

Built for the **Presage SmartSpectra SDK Challenge: Round Two**
(`#presagechallenge`) with `@smartspectra/node-sdk` 3.5.0. One entry, solo.

**Submission post:** https://dev.to/gyubinh001/hearttape-a-60-second-song-your-heart-and-lungs-write-53d8

![HEARTTAPE during a take](demo/screens/during-30s.png)

> Generation-only wellness toy. Not a medical device — no diagnosis, treatment,
> or medical decision-making claims.

---

## Try it

```bash
git clone https://github.com/gyubinh001/presage-hearttape
cd presage-hearttape
npm install                      # pulls @smartspectra/node-sdk (+ native runtime) and ws

export SMARTSPECTRA_API_KEY=...  # free key: https://physiology.presagetech.com
npm start                        # → http://127.0.0.1:5173
```

Open `http://127.0.0.1:5173`, press **ARM THE TAPE**, allow the camera, and sit
still with your face **and upper chest** in view for 60 seconds. At the end you
can download `take.wav` (the song) and `sleeve.png` (the cover, drawn from your
landmarks).

There is **no login**, no account, and no hosted service: the page talks to the
local Node process on `127.0.0.1` only.

**Requirements**

- Node.js 20+ (tested with Node 22.24) and a webcam for live mode.
- A camera image with **face + upper chest** in frame. A face-only crop is not
  enough for the SDK's breathing/cardio pipeline (we measured that: validation
  code 7 "Place more of the chest in view" on 1,366 of 1,368 frames, and only
  blink/talk packets were emitted).
- **Linux without a GPU:** the expression and pulse models need Vulkan. Mesa's
  lavapipe (CPU Vulkan) is enough:

  ```bash
  sudo apt-get install -y mesa-vulkan-drivers
  export VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/lvp_icd.json
  ```

  Without it the SDK logs `Vulkan is not available: vkCreateInstance failed`
  and only blink/talk packets arrive.

**No webcam? (how the demo video was recorded)** — the same app also runs the
SDK headlessly over a video file:

```bash
python3 scripts/fetch_clip.py        # rebuilds data/clip_ash_60_120.mp4 from the public rPPG dataset (Kaggle creds + ffmpeg)
npm run start:video                  # → http://127.0.0.1:5173 (video mode: 60 s clip, 1x real time, TAKES 1 credit)
```

The session used in the demo video is saved at
`sessions/demo-take.session.json` (decoded SDK packets only — no video).
`demo/hearttape-take.wav` was rendered from it with the same `public/audio.js`
graph the live page uses, via `scripts/render_audio.py` (headless Chromium
`OfflineAudioContext`).

---

## How it works

```
Browser (public/app.js)                         Local Node process (src/server.mjs)
─────────────────────────                       ───────────────────────────────────
  camera → 640×480 RGB24 frames ──WebSocket──►  sdk.useCustomInput(); sdk.start()
  (or a local video clip → ffmpeg RGB24 pipe)   sdk.sendFrame(rgb, w, h, w*3, kRGB, tsUs)
                                                 sdk.on('metrics', (buf, ts) => decodeMetrics(buf))
  page UI  ◄──────────── SSE (JSON) ─────────   → one small normalized packet per frame
    · tape deck (reels = BPM)                    validationStatus / errors → SSE
    · pulse · breath · HRV · expression
    · scope (pulse curve, chest trace)
    · sleeve (478 landmarks, 1 snapshot/s)
    · WebAudio synth (public/audio.js)  ──► speakers
    · take.wav (OfflineAudioContext)  ──► Download
```

Requested metrics: `...breathingMetrics, ...cardioMetrics, ...faceMetrics`
(chest breathing + abdomen breathing + breathing rate; pulse rate + arterial
pressure trace + HRV; landmarks + blinking + talking + expressions).
`enableTelemetry: false`.

### What each live signal does

| Live Presage signal | SDK field | In the take |
|---|---|---|
| Pulse | `cardio.pulseRate` (value, confidence, stable) | **beat clock** — every beat is `60 / bpm` s apart. Kick on 1 & 3, snare on 2 & 4, 8th hats, bass root/fifth. Reels spin at the same BPM; the UI shows `first → last` and confidence. |
| Breathing | `breathing.upperTrace` (chest trace) | **pad** — the chest movement trace (z-normalised online) drives the pad low-pass (≈520–1620 Hz) and pad swell. Also drawn as the ribbon under the face and as the bottom trace in the scope. |
| Breathing rate | `breathing.rate` | readout (`20.5 → 22.1 /min`, confidence) |
| HRV | `cardio.hrv` (RMSSD, mean NN, …) | **melody reach** — `swing = clamp((rmssd − 85) / 35)`; the bell's pentatonic index shifts by `round(swing × 3)` steps, so a higher RMSSD opens wider melodic leaps. Readout shows `rmssd · first → last`. |
| Expression | `face.expression` scores | **mood** label on the readout and sleeve (top class; `neutral` in the demo) |
| Face landmarks | `face.landmarks` (478 points) | **the sleeve** — a stipple portrait of all 478 points, refitted once a second, that becomes the `sleeve.png` |

The score is deterministic: `buildScore(session)` in `public/audio.js` walks a
beat grid whose step is `60 / bpm(t)` (bpm = EMA-smoothed pulse samples, clamped
56–88), a 4-bar loop of **Fmaj7 – Em7 – Dm7 – Cmaj7**, and fires pure WebAudio
nodes (no samples, no audio files). While recording, the page runs the same
rules live through a look-ahead scheduler (`LiveTape`). When you press
`take.wav`, the recorded packets are rendered offline with the identical graph
(`OfflineAudioContext`, 44.1 kHz stereo, 16-bit WAV).

---

## The demo run, in numbers

From `sessions/demo-take.session.json` (the take shown in the demo video,
60 s of the clip, real SDK run on the build machine):

| | count | what was measured |
|---|---|---|
| packets (`metrics` events) | 1,798 | 60 s → 59.9 s of timeline |
| validation `0` ("ok") | 1,800 | face + chest locked for the whole take (codes 1…17: none) |
| pulse | 51 samples | 64.3 → 65.2 bpm · min 57.7 · max 71.2 · confidence 60–99% |
| breathing rate | 36 samples | 21.0 → 22.0 /min (confidence up to 91%) |
| HRV (RMSSD) | 13 samples | 75.2 → 76.0 ms · mean NN ≈ 943 ms |
| landmarks | 60 snapshots × 478 pts | drives the sleeve |
| expression | 1,753 packets | top class `neutral` |

(An earlier 60 s probe of the same clip, `sessions/demo-ash60.session.json`,
read 73.1 → 65.1 bpm with a trough of 58.6, 20.5 → 22.1 /min, RMSSD 87.5 →
120.4 → 106.7 ms. Same clip, different sit — that is the point of the toy.)

---

## Demo video

`demo/hearttape-demo.mp4` — 1 min 32 s, 1280×720, 30 fps, H.264/AAC.

| time | what |
|---|---|
| 0:00 | title — what HEARTTAPE is |
| 0:06 | proof: the whole SDK integration (`src/server.mjs`) + the decoded values of the take shown |
| 0:15 | the app, live: 60 s take on the clip (scrubbing through pulse, breathing, scope, sleeve) |
| 1:16 | TAKE READY → `take.wav` / `sleeve.png` |
| 1:22 | run it yourself · consent & data · credits |

The screen recording is the real page (`public/`) driven by the real SDK
(`src/server.mjs --video data/clip_ash_60_120.mp4`); the music is the take
rendered from the packets of that very run. The audio starts 1.2 s after the
app appears — that lead-in is the "STANDBY" moment before REC.

### Demo footage

- Source: public **rPPG Dataset** on Kaggle — `ashfakyeafi/rppg-dataset`,
  `subject_002 / trial_002 / video / video.MOV`, window **60–120 s**, resized to
  640×480 @ 30 fps, 60 s (`scripts/fetch_clip.py` rebuilds it).
- Kaggle's licence field for that upload reads **"Unknown"**. It is therefore
  used only as a 60 s demo clip for this non-commercial challenge entry, with
  credit, and the original file is **not redistributed** in this repo (only the
  rendered demo video shows it).
- What we tried first: UBFC-rPPG (CC-BY 4.0 paper / Kaggle mirror) — a
  face-only crop, where the SDK gated breathing/cardio (validation code 7, see
  above). Good for pulse research, not framed for a chest-visible take.
- Live mode never touches any dataset: your own camera is the source.

---

## Repository map

```
src/server.mjs        local server: static files, SSE signals, camera WebSocket,
                      SmartSpectra SDK session (useCustomInput/sendFrame), take saving
public/index.html     three-panel page: 01 subject · 02 tape deck · 03 sleeve
public/app.js         SSE client, controls, canvas drawing (deck, scope, sleeve, face fx)
public/audio.js       score + WebAudio graph (shared live & offline), WAV encoder, LiveTape
public/style.css
public/render.html    headless offline-render page (used by scripts/render_audio.py)
scripts/probe.mjs     run a video file through the SDK and log every event (jsonl)
scripts/make_session.mjs   probe jsonl → compact session JSON
scripts/render_audio.py    session JSON → take.wav (Chromium OfflineAudioContext)
scripts/record_demo.py     the full demo-video pipeline (Playwright + ffmpeg)
scripts/fetch_clip.py      rebuild the demo clip from Kaggle
sessions/demo-take.session.json   the take in the demo video (decoded packets)
sessions/demo-ash60.session.json  earlier probe of the same clip
demo/hearttape-demo.mp4   the 92 s demo video
demo/hearttape-take.wav   the take rendered from demo-take.session.json (62.4 s)
demo/screens/             screenshots (also used as the DEV cover)
demo/cards.html           title / proof / outro cards of the demo video
docs/DEVTO_DRAFT.md       DEV submission post text (published post linked below)
```

---

## Verified on this build machine

- `@smartspectra/node-sdk` **3.5.0**, Node **22.24**, Linux x64 (Debian 13,
  glibc 2.41), headless, no GPU → Mesa **lavapipe** Vulkan ICD.
- Probe A (UBFC-rPPG subject 4, 46 s, face only): validation 7 ×1,366 of 1,368 →
  only `face.blinking` / `face.talking`; no breathing, no pulse. With lavapipe
  still none. **Face + chest matters.**
- Probe B (demo clip 60 s, face + chest): 1,799 packets, validation 0 ×1,801,
  pulse/breathing/HRV/expression/landmarks all present.
- Probe B without lavapipe: `Callback failed for model_id=phasic-bp-inference,
  error=Vulkan is not available` / `expressions-inference` — **Vulkan matters.**
- Duplicate capture timestamp → `SmartSpectra received camera frames out of
  order` (code 10); the probe/server sanitise timestamps to be strictly
  increasing. Frame rate is inferred from timestamps, not wall clock.
- Full UI run (video mode, Playwright, 1280×720): REC → 60 s → TAKE READY;
  readouts `65 bpm · 22.1 /min · 75 ms · neutral`; take saved as JSON;
  `take.wav` render 62.4 s / 11.0 MB, mean −15.3 dB, peak −1.8 dB; sleeve PNG
  exported from the canvas.
- Camera mode smoke test (Chromium fake device): ARM → getUserMedia → WS frames
  → SDK running → validation hint "No face found" (fake pattern) → STOP.
- Demo video: `ffprobe` → 91.8 s, 1280×720, 30 fps, h264 + aac 44.1 kHz stereo;
  audio energy starts at 16.0 s (= title 6.0 + proof 9.5 + lead 1.2 s).

## Consent and data handling (short version)

See `docs/DEVTO_DRAFT.md` § Consent and Data Handling for the full text. In
short: the camera opens only after you press **ARM THE TAPE** (browser/OS
permission prompt); frames go over a loopback WebSocket to the local Node
process and straight into the SDK — never written to disk, never uploaded; the
SDK authenticates your API key and fetches model bundles from Presage, which
carries no frames or vitals; SDK telemetry is turned **off** (`enableTelemetry:
false`); decoded numbers stay in memory until a take ends and are saved only to
your own `./out/` by your own machine, with `take.wav`/`sleeve.png` written
only when you ask for them; no accounts, no analytics, no AI services, no
sharing.

## Licence & credits

- Code: MIT (see `LICENSE`). The SmartSpectra SDK is Presage's (see its own
  licence in `node_modules/@smartspectra/node-sdk/LICENSE`).
- Demo footage: Kaggle `ashfakyeafi/rppg-dataset` (`subject_002/trial_002`),
  public research upload, licence field "Unknown" — used for this demo with
  credit, not redistributed.
- Built with `@smartspectra/node-sdk` 3.5.0 from Presage Technologies.
