# Lantern: a breath-piloted night flight

Lantern is a hands-free desktop game built on the **Presage SmartSpectra SDK**.
You guide a glowing paper lantern through a night sky using only your breathing,
read live from an ordinary webcam:

- **Breathe in** and the lantern rises. **Breathe out** and it drifts down.
- A dotted path shows where to fly. Its waves are a slow breathing rhythm that
  starts near your own natural pace and gradually stretches to a calm 6 (or 5 or 8)
  breaths per minute. Following the path collects stars.
- Your **pulse** feeds a "calm" meter. As you settle below your own starting pulse,
  aurora lights appear in the sky and your score multiplier goes up.
- **Close your eyes for one second** to press "continue" or "fly". No keyboard or mouse
  is needed, so people with limited hand movement can play.

![Gameplay](docs/game.png)

## SmartSpectra signals used

| Signal (SDK field) | What it does in Lantern |
| --- | --- |
| Chest and belly breathing waveforms (`breathing.upperTrace`, `breathing.lowerTrace`) | Steer the lantern in real time; calibration picks the clearer one |
| Breathing rate (`breathing.rate`) | Sets the starting pace; shown on the results screen |
| Pulse rate (`cardio.pulseRate`) | Drives the calm meter, aurora and score multiplier, and the start-vs-end pulse summary |
| HRV (`cardio.hrv`) | Requested as part of the cardio bundle (not shown) |
| Blinking (`face.blinking`) | A long blink (eyes closed for about 0.7 s) is the hands-free "button" |
| Validation status | Live framing and lighting coaching, and automatic pause when the signal drops |

## Run it

Requirements: Node.js 20 or later, a webcam, and a free Presage API key from
<https://physiology.presagetech.com/>. Supported systems are Windows x64, macOS on Apple Silicon,
and Linux x64/arm64.

```bash
npm install
npm start
```

Paste your API key on the first screen. You can tick "remember" to keep it on this computer.
You can instead copy `.env.example` to `.env` and put the key there.

**No key or no camera?** Click **Try demo mode**. It uses simulated signals and shows a
"DEMO MODE" badge the whole time. Hold <kbd>Space</kbd> or the mouse button to breathe in,
release it to breathe out, and press <kbd>Enter</kbd> in place of the eyes-closed gesture.

### Tips for a good live signal

- Sit 60–90 cm from the camera so your **face, shoulders and chest** are in view.
- Put light in front of you, not behind you.
- Keep your body still and let your breathing move your chest. The on-screen hint tells you what to fix.

### Controls

| Action | Hands-free | Keyboard |
| --- | --- | --- |
| Continue / Fly / Fly again | Close your eyes for about 1 s | <kbd>Enter</kbd> |
| Mute | | <kbd>M</kbd> |
| Camera preview | | <kbd>C</kbd> |
| Save signal log for troubleshooting | | <kbd>D</kbd> |
| End session | | <kbd>Esc</kbd> |

## How it works

```
webcam → SmartSpectra SDK (on device) → metrics events
   ├─ upper/lowerTrace ─► BreathTracker ─► lantern height (-1 … +1)
   ├─ pulseRate  ─► personal baseline ─► calm meter / aurora / multiplier
   ├─ blinking   ─► long-blink detector ─► "continue" gesture
   └─ validation ─► coaching text, auto-pause
```

- **`src/signals.js`** handles both sources. `LiveSource` wraps the SDK's Electron renderer API,
  and `DemoSource` simulates signals from the keyboard. If the API key isn't allowed to use face
  metrics, Lantern restarts without them and falls back to keyboard or mouse "continue".
- **`src/breath.js`** turns the raw waveform into a steering value. The trace has arbitrary units,
  slow drift and an unknown sign that depends on camera angle. A short guided calibration
  (in, out, in, out) learns the sign and the smallest real breath. A rolling 10th–90th
  percentile window then removes drift, so the lantern uses your full breathing range
  without amplifying noise.
- **`src/game.js`** is a canvas game. The guide path's period eases from your natural pace to the
  target pace over the first 60% of the flight. Stars sit on the path, and the calm meter
  combines how closely you follow it (65%) with how far your pulse has settled below your
  starting pulse (35%).
- **`src/audio.js`** is a Web Audio pad that opens up as you breathe in, plus pentatonic chimes
  when you collect stars.
- **`main.js`** uses the SDK's main-process IPC bridge. It gives the camera only to the app's own
  local page (video only, no microphone) and blocks navigation and pop-ups.

## Camera consent and data handling

- **Consent first:** the camera does not turn on until you tick the consent box and press
  "Start with camera". <kbd>Esc</kbd> ends the session and the camera turns off.
- **Processing:** the SmartSpectra SDK processes video on this computer. Lantern only receives
  the metric values (breathing waveform, rates, pulse, blink state, validation codes).
- **Storage:** Lantern stores **no video, images or measurements** unless you press <kbd>D</kbd>, which asks
  where to save a file of signal numbers (breathing waveform, frame rate, signal status; never video). Session results stay in memory
  and are gone when you play again or close the app. The only thing that can be saved is your API
  key, and only if you tick "Remember key". It's kept in the app's local storage on your computer.
- **Sharing:** Lantern has no accounts, no analytics and no network calls of its own. The SDK
  contacts Presage to validate your API key and track credits.
- **Retention and deletion:** there is nothing to retain. To remove a remembered key, untick
  "Remember key" and start a session, or delete the app's data folder.
- **SDK telemetry:** **off by default** (`enableTelemetry: false`). The SDK's telemetry sends
  session summaries and device-readiness diagnostics, and never raw video or vitals values. You can
  opt in with the checkbox on the first screen. See Presage's
  [Telemetry and Privacy docs](https://github.com/Presage-Security/SmartSpectra/blob/main/docs/telemetry-and-privacy.md).
- **AI services:** none.
- **Not medical:** Lantern is a relaxation game. It makes no diagnosis or treatment claims, and
  pulse is only compared with your own starting value, never with a "normal" range.

## Troubleshooting

| Message | Fix |
| --- | --- |
| "Your API key was rejected" | Check the key at physiology.presagetech.com |
| "Credits are used up" | Redeem the challenge promo code, or use demo mode |
| "Centre your whole face in the circle, then sit back until your shoulders fill the lower outline" | The breathing signal needs your chest in frame |
| Lantern barely moves | Recalibrate, and breathe a little deeper during calibration |
| Want SDK logs | `LANTERN_DEVTOOLS=1 npm start` opens DevTools |

## Build an installer

```bash
npm run dist:win    # or dist:mac / dist:linux
```

## License

MIT for Lantern's own code. The SmartSpectra SDK is licensed separately by Presage Technologies.
