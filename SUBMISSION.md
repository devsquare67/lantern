---
title: Lantern — fly a paper lantern with nothing but your breath
published: false
tags: devchallenge, presagechallenge, gamedev, accessibility
---

*This is a submission for the [Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/devteam/join-the-presage-smartspectra-sdk-challenge-round-two-3000-in-prizes-across-10-winners-196j). Category: Best Game or Interactive Experience.*

## What I Built

**Lantern** is a hands-free desktop game you play by breathing. You guide a glowing paper lantern
through a night sky:

- **Breathe in** and it rises. **Breathe out** and it drifts down. The SmartSpectra chest-breathing
  waveform, read live from an ordinary webcam, steers the lantern.
- A dotted path of stars shows where to fly. Its waves begin near **your own** breathing pace
  and gradually stretch to a slow 6 breaths per minute. To get a high score you have to breathe
  more slowly and evenly, so the game doubles as a breathing exercise.
- Your **pulse** powers a calm meter. When it settles below your own starting value, aurora lights
  appear in the sky and your score multiplier goes up.
- **Close your eyes for one second** to continue or start a flight. You never need a keyboard or
  mouse, so the game is playable for people with limited hand movement.

At the end you see your breath plotted against the guide path, along with your pulse at the start and end.

<!-- Add 2–3 screenshots: docs/game.png, docs/calibration.png, docs/results.png -->

## Demo

<!-- Embed your YouTube/Loom demo video here: {% embed https://youtu.be/XXXX %} -->

## Code

<!-- {% github YOUR_GITHUB_USERNAME/lantern %} -->

Setup is `npm install && npm start`, then paste your Presage API key. There's also a clearly
labelled demo mode that uses simulated signals, so you can try the game without a camera.

## How It Responds to Human Signals

| SmartSpectra signal | In the game |
| --- | --- |
| `breathing.upperTrace` (chest waveform) | Real-time altitude of the lantern |
| `breathing.rate` | Sets the starting pace of the path; shown on the results screen |
| `cardio.pulseRate` | Calm meter, aurora, score multiplier, start-vs-end pulse |
| `face.blinking` | Eyes closed for about 0.7 s acts as the hands-free "button" |
| Validation status | Live coaching ("sit back so your chest is visible") and automatic pause |

The hardest part was making a raw waveform feel like a joystick. The trace has arbitrary units,
drifts slowly, and its sign depends on the camera angle. Lantern handles this in three steps:

1. **A 20-second guided calibration** (in, out, in, out, following an animated ring) learns the sign
   and the size of a deliberate breath for this person, camera and lighting.
2. **A rolling 10th–90th percentile window** removes drift and rescales continuously, so the lantern
   uses your full breathing range.
3. **A noise floor** set from the calibration stops tiny movements from being amplified into big swings.

The path is deliberately slow and visible ahead of the lantern, so players anticipate it naturally and
the SDK's small processing delay never feels like lag. If your face or chest leaves the frame, the game
pauses and tells you what to fix. Nothing is scored while the signal is unreliable.

## How I Built It

- **Electron** with the official `@smartspectra/node-sdk`, using Presage's recommended three-process
  setup: `bindSmartSpectraIpc` in the main process, the SDK preload bridge with `contextIsolation`
  and `sandbox`, and the renderer `SmartSpectraSDK` requesting the breathing, cardio and face bundles.
- If an API key isn't authorized for face metrics, the app restarts the session with breathing and
  cardio only and switches the gesture to Enter or a click.
- A **Canvas 2D** game with no game engine: parallax mountains, a twinkling sky, aurora, particles.
- **Web Audio**: an ambient pad whose filter opens as you breathe in, and pentatonic chimes for stars.

## Camera Consent and Data Handling

- **Consent:** the camera only starts after the player reads a plain-language notice, ticks a consent
  box and presses "Start with camera". <kbd>Esc</kbd> ends the session immediately.
- **Storage:** no video, images or measurements are saved. Results exist only in memory for the
  current session. The API key is stored locally only if the player chooses "Remember key".
- **Sharing:** Lantern itself makes no network calls. It has no accounts, no analytics and no uploads.
  The SDK contacts Presage to validate the API key.
- **Retention and deletion:** nothing is retained. Results are cleared on the next flight or when
  the app closes.
- **SDK telemetry:** turned **off** by default (`enableTelemetry: false`). Players can opt in. Presage's
  telemetry never includes raw video or vitals values.
- **AI services:** none are used.
- **Not medical:** Lantern is a relaxation game. Pulse is only compared with the player's own starting
  value. It makes no diagnosis or treatment claims and does no covert monitoring.

## What's Next

- A two-player "sync" mode where two lanterns fly together and score more when both players breathe in rhythm.
- An Android build using SmartSpectra's Android SDK.
