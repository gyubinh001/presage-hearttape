---
title: "HEARTTAPE: a 60-second song your heart and lungs write"
published: false
tags: devchallenge, presagechallenge, webdev, javascript
---

*This is a submission for the [Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/challenges/presage-2026-12-09)*

## What I Built

**HEARTTAPE is a tape deck for your body.** Press **ARM THE TAPE**, sit still for sixty seconds, and walk away with a song — and a cassette sleeve — that nobody else could have made.

A take is one page and three panels:

- **01 SUBJECT** — your camera (or, in the demo, a 60 s clip), with a breathing ribbon and a beat ring drawn over it.
- **02 TAPE DECK** — two reels that spin at your measured BPM, four live readouts (PULSE / BREATH / HRV / FACE), and a scope showing your pulse curve and chest trace.
- **03 SLEEVE** — a cream J-card that draws itself from your 478 face landmarks and fills in your numbers.

The song is a 4-bar lo-fi loop (Fmaj7 – Em7 – Dm7 – Cmaj7) made from pure WebAudio nodes — no samples, no audio files:

- **your pulse is the clock.** Every beat is `60 / bpm` seconds apart. Kick on 1 & 3, snare on 2 & 4, eighth hats, bass on root and fifth. The reels spin at the same BPM.
- **your breath opens the pad.** The chest movement trace drives the pad's low-pass filter and its swell.
- **your HRV widens the melody.** RMSSD moves the bell's pentatonic steps — wider when your heart is less rigid.
- **your face draws the sleeve.** 478 landmarks, refitted once a second.

When the take ends: **TAKE READY** → `take.wav` (rendered offline with the same audio graph) and `sleeve.png`.

The signal you cannot rehearse is the one your body volunteers. Same person, same chair, one minute later — a different song.

## Demo

▶ **Demo video (1:32, 1280×720, with sound):**
[demo/hearttape-demo.mp4](https://github.com/gyubinh001/presage-hearttape/blob/main/demo/hearttape-demo.mp4)
· direct file: https://raw.githubusercontent.com/gyubinh001/presage-hearttape/main/demo/hearttape-demo.mp4

Chapters:

- **0:00** What HEARTTAPE is
- **0:06** Proof: the whole SDK integration (`src/server.mjs`) side by side with decoded values from the run
- **0:15** The app, live: a 60 s take — reels, readouts, pulse curve, chest trace, landmarks filling in, the sleeve drawing itself
- **1:16** TAKE READY → `take.wav` / `sleeve.png`
- **1:22** Run it yourself · consent & data · credits

The recording is the real page (`public/`) driven by the real SDK —
`node src/server.mjs --video data/clip_ash_60_120.mp4`, which feeds the clip's
frames through `useCustomInput()` / `sendFrame()` at 1× real time. The audio in
the video is the take rendered from that run's packets with `public/audio.js`,
the same graph the live page plays through. My build machine is a headless Linux
box with no webcam, so the "camera" in the demo is a 60 s clip (credited under
Consent and Data Handling); `npm start` is the live-camera mode.

![HEARTTAPE during a take](https://raw.githubusercontent.com/gyubinh001/presage-hearttape/main/demo/screens/during-30s.png)

**What the demo take measured** (every number decoded from SmartSpectra packets, none simulated):

| Signal | Samples | Values |
|---|---|---|
| `cardio.pulseRate` | 51 | **64.3 → 65.2 bpm** (min 57.7, max 71.2, confidence 60–99%) |
| `breathing.rate` | 36 | **21.0 → 22.0 /min** (confidence up to 91%) |
| `cardio.hrv` (RMSSD) | 13 | **75.2 → 76.0 ms**, mean NN ≈ 943 ms |
| `face.landmarks` | 60 × 478 pts | the sleeve |
| `face.expression` | 1,753 packets | NEUTRAL throughout |
| validation | 1,800 events | code 0 ("ok") on **all** of them |

1,798 metrics packets over 60 s. The take JSON is in the repo at
`sessions/demo-take.session.json`.

## Code

**https://github.com/gyubinh001/presage-hearttape** — MIT, setup instructions in the README.

```bash
git clone https://github.com/gyubinh001/presage-hearttape
cd presage-hearttape
npm install
export SMARTSPECTRA_API_KEY=...   # free key: https://physiology.presagetech.com
npm start                         # → http://127.0.0.1:5173
```

Open the page → **ARM THE TAPE** → allow the camera → sit still with your face
**and upper chest** in view for 60 s. No login, no account, no hosted server:
the page talks to the local Node process on 127.0.0.1 only.

Two Linux notes from my build machine (the README has the evidence):

- **No GPU?** The expression and pulse models want a Vulkan device; Mesa
  lavapipe is enough: `sudo apt-get install mesa-vulkan-drivers` then
  `export VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/lvp_icd.json`. Without it the
  SDK logs `Vulkan is not available` and only blink/talk packets arrive.
- **Chest in frame.** With a face-only crop I got validation code 7
  ("Place more of the chest in view") on 1,366 of 1,368 frames and no
  breathing/cardio packets at all. Face + upper chest fixed it.

An optional headless path reproduces the demo setup without a webcam
(`python3 scripts/fetch_clip.py` → `npm run start:video`); you don't need it if
you have a camera.

## How It Responds to Human Signals

Everything hangs off one local SDK session in `src/server.mjs`:

```js
const sdk = new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [...breathingMetrics, ...cardioMetrics, ...faceMetrics],
  enableTelemetry: false,
});
sdk.useCustomInput(FrameTransform.kNone);
sdk.start();
sdk.sendFrame(rgb, 640, 480, 640 * 3, PixelFormat.kRGB, tsUs);   // 30 fps capture timestamps
sdk.on('metrics', (buf, ts) => decodeMetrics(buf));              // protobuf → plain object
sdk.on('validationStatus', (code, ts, hint) => ...);
```

Frames come from the page's camera (canvas → loopback WebSocket, ~18 fps
640×480 RGB) or from the clip (ffmpeg rawvideo pipe), go into
`useCustomInput()` / `sendFrame()`, and never touch disk. Each decoded packet is
normalised to one small JSON object and streamed to the page over
Server-Sent Events, with one 478-point landmark snapshot per second. The page
never sees SDK types.

What the live signals change, in real time:

- **`cardio.pulseRate` → the beat clock.** Interval `60 / bpm` s (bpm = EMA of
  the samples, clamped 56–88). Drives kick / snare / hat placement, bass
  root/fifth, the reel spin in the deck, the beat ring on the face, the
  "TAPE SPEED nn BPM" caption and the pulse curve in the scope (48–92 bpm
  window).
- **`breathing.upperTrace` → the pad.** Z-normalised online, it sets the pad
  low-pass (≈520–1620 Hz) and pad gain on every update; also drawn as the
  ribbon across the bottom of the face video and the teal trace in the scope.
- **`breathing.rate` → readout and sleeve** (`20.5 → 22.1 /min`).
- **`cardio.hrv` (RMSSD) → melody reach.** `swing = clamp((rmssd − 85) / 35)`;
  the bell note index shifts by `round(swing × 3)` pentatonic steps, so a
  rising RMSSD opens wider intervals. Readout shows `rmssd · first → last`.
- **`face.landmarks` → the sleeve.** All 478 points refitted into the J-card
  once a second (and snapped at the end for `sleeve.png`).
- **`face.expression` → the mood** label (top expression class; NEUTRAL in the
  demo).
- **`validationStatus` → the plain-language hint** under the camera ("Face +
  chest locked — hold still", "Place more of the chest in view", …), so you
  know why the sound is waiting.

One detail I liked: the SDK infers frame rate from the timestamps you pass to
`sendFrame()` (not wall clock), so the same code path replays fast or at 1× —
my probe script (`scripts/probe.mjs`) and the app share the exact session shape.

## Prize Categories

**Best Game or Interactive Experience** — the primary category: a live toy
where human signals change what happens on screen and in your ears (beat grid,
pad brightness, melody, sleeve, reels).

**Best Accessibility or Wellbeing Use** — also noted here: a take is a tiny
one-button daily pause (no menus, no numbers to chase), and the consent and
data design below is part of the product, not a footnote. (A submission can be
noted for both; it can win only once.)

## Consent and Data Handling

- **Camera consent.** The camera never starts on page load. The page calls
  `getUserMedia()` only after you press **ARM THE TAPE**, so the browser/OS
  camera prompt is the consent gate, and the live preview shows what is being
  processed. Closing the tab or pressing STOP ends the take. In the demo
  video's video mode no camera is opened at all — the source is a local clip
  file.
- **Where frames go.** Frames are read in the page (canvas, 640×480 RGB), sent
  over a **loopback** WebSocket to the Node process on 127.0.0.1, and pushed
  straight into the SmartSpectra SDK with `useCustomInput()` / `sendFrame()`.
  They are not written to disk and not uploaded anywhere. There is no server on
  the internet; nothing leaves this machine except the SDK's own API calls.
- **What is stored, where, and for how long.** While recording, only
  normalised numbers live in the browser page's memory. When a take ends, the
  **local** server writes `out/take-<timestamp>.json` (decoded values + one
  landmark snapshot per second — no images) on your own disk. `take.wav` and
  `sleeve.png` are generated in your browser and only written to your Downloads
  when you press the buttons. Nothing is sent to me or to any third party;
  there are no accounts, no cookies, no analytics. No automatic retention:
  delete `./out` and the downloaded files and it is all gone.
- **SDK network use and telemetry.** The SDK authenticates your Presage API key
  and fetches model bundles on first use — that traffic comes from the SDK and
  carries no video frames or measured vitals. SDK telemetry is **on by
  default**; HEARTTAPE constructs the SDK with `enableTelemetry: false`, so no
  measurement-session summaries or device-readiness reports are sent. (Presage's
  "SDK Telemetry & Privacy" page describes what telemetry would contain if
  enabled: SDK build, platform / OS / device, session shape, performance stats,
  validation-state counts, timestamps; readiness reports also include free-text
  diagnostics. No raw frames or vital values.)
- **Optional AI services.** None. No LLM, no insights endpoint, no cloud
  transcription, no external audio or storage.
- **Claims / limits.** General wellness toy only: not a medical device, no
  diagnosis, treatment, or medical decision-making, no emotion-detection claims
  (the expression is shown as the SDK's own label), not a lie detector, not a
  security check. Presage's metrics are for general wellness and informational
  purposes; I don't use or present them for anything else.
- **Demo footage and the people in it.** The 60 s demo clip is
  `subject_002 / trial_002` (60–120 s window) from the public **rPPG Dataset**
  upload on Kaggle (`ashfakyeafi/rppg-dataset`, 2022). Kaggle's licence field
  for that upload reads "Unknown", so I use a single 60 s window only for this
  non-commercial demo, credit the dataset here and in the README, and do **not**
  redistribute the original file in the repo — `scripts/fetch_clip.py` pulls it
  from the dataset owner's page. The person in the clip is visible because the
  face is the signal source; no identity is claimed or inferred. If the dataset
  owner or a judge would rather not see it, run the app with your own camera —
  it is the same code path.
- **Contact.** Issues on the GitHub repo.

## Agent Session

Not included — the code, the recorded session JSON (`sessions/demo-take.session.json`)
and the probe logs show the SDK integration end to end.

---
---

<!-- ─────────────── 아래는 게시 전 메모 (포스트에 포함하지 마세요) ─────────────── -->

**게시 전 체크 (규빈님용)**

1. `dev.to/new`에 위 front-matter 포함 본문을 붙여넣기. 태그: `devchallenge`, `presagechallenge` (+ 선택 `webdev`, `javascript` — DEV 최대 4개).
2. 커버 이미지(선택): `demo/screens/during-30s.png` 또는 `demo/screens/final.png` 업로드.
3. 데모 영상: GitHub 링크 그대로 가능. (선택) YouTube에 올리면 더 보기 편함 — `demo/hearttape-demo.mp4` (1:32, 6.7MB).
4. 발행 후 DEV 글에 좋아요(리액션)가 동점자 결정에 쓰임.
5. 공개 저장소: https://github.com/gyubinh001/presage-hearttape
6. 마감: 2026-12-28 16:59 KST (12/27 23:59 PT).
