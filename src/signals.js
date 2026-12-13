// signals.js — one small event interface for the game, with two sources:
//
//   LiveSource  — the real Presage SmartSpectra SDK (camera, on-device).
//   DemoSource  — simulated signals driven by the keyboard, clearly
//                 labelled in the UI, for trying the game without a key.
//
// Events emitted (via .on(name, fn)):
//   'breath'   (rawValue, tSec, part)    breathing waveform sample, part 'chest' | 'belly'
//   'latency'  (seconds)                 age of the newest breathing sample on arrival
//   'pulse'    (bpm, stable, confidence) pulse-rate estimate
//   'rate'     (breathsPerMin, stable)   breathing-rate estimate
//   'hrv'      (rmssdMs, stable)
//   'eyesClosed' ()                      deliberate long blink (~0.7 s)
//   'quality'  ({ ok, code, message })   framing / lighting guidance
//   'status'   (text)                    lifecycle text
//   'stream'   (MediaStream)             camera preview
//   'error'    ({ message, fatal })

'use strict';

const LONG_BLINK_MS = 700;

class Emitter {
    constructor() { this.handlers = {}; }
    on(name, fn) { (this.handlers[name] ||= []).push(fn); return this; }
    emit(name, ...args) { for (const fn of this.handlers[name] || []) fn(...args); }
}

function tsToSec(ts) {
    if (ts == null) return NaN;
    if (typeof ts === 'number') return ts / 1e6;
    if (typeof ts === 'bigint') return Number(ts) / 1e6;
    if (typeof ts.toNumber === 'function') return ts.toNumber() / 1e6;
    return Number(ts) / 1e6;
}

// Friendly, actionable wording for SmartSpectra validation codes.
const QUALITY_MESSAGES = {
    kOk: 'Signal looks good',
    kNoFaceFound: 'I can\'t see you — face the camera',
    kMultipleFacesFound: 'Only one person in view, please',
    kFaceNotCentered: 'Move to the centre of the frame',
    kFaceSizeOutOfRange: 'Adjust your distance from the camera',
    kTooDark: 'It\'s too dark — add some light in front of you',
    kTooBright: 'Too bright — avoid light right behind or on the camera',
    kChestNotVisible: 'Sit back a little so your shoulders and chest are visible',
    kCameraTuning: 'Camera is adjusting — hold still',
    kFrameRateTooLow: 'Camera is slowing down — add more light on your face and plug in the charger',
    kExcessiveMotion: 'Try to keep your body still',
    kFaceTooClose: 'Move back a little',
    kFaceTooFar: 'Move a little closer',
    kFaceTooHigh: 'Lower the camera or sit up straighter',
    kFaceTooLow: 'Raise the camera to face height',
    kFaceNotForward: 'Look towards the screen',
};

// ---------------------------------------------------------------------------
class LiveSource extends Emitter {
    constructor({ apiKey, telemetry, deviceId, boost }) {
        super();
        this.kind = 'live';
        this.apiKey = apiKey;
        this.telemetry = !!telemetry;
        this.deviceId = deviceId || '';
        this.boost = !!boost;
        this.sdk = null;
        this.faceEnabled = true;
        this.eyesClosedSince = null;
        this.eyesClosedFired = false;
    }

    async start() {
        const R = require('@smartspectra/node-sdk/renderer');
        this.R = R;
        const { decodeMetrics } = require('@smartspectra/node-sdk/messages');
        this.decodeMetrics = decodeMetrics;
        this.validationNames = Object.fromEntries(Object.entries(R.ValidationCode).map(([k, v]) => [v, k]));
        try {
            await this._startWith(true);
        } catch (err) {
            // Face metrics may not be on every plan. The game only uses them
            // for the hands-free "close your eyes to start" gesture, so fall
            // back to breathing + pulse rather than failing.
            if (err && err.code === R.SmartSpectraErrorCode.kMetricNotAuthorized) {
                this.emit('status', 'Face metrics not available on this key — keyboard/mouse start enabled');
                await this._teardown();
                await this._startWith(false);
            } else {
                throw err;
            }
        }
    }

    async _startWith(withFace) {
        const R = this.R;
        this.faceEnabled = withFace;
        const requestedMetrics = [...R.breathingMetrics, ...R.cardioMetrics];
        if (withFace) requestedMetrics.push(...R.faceMetrics);
        this.sdk = new R.SmartSpectraSDK({
            apiKey: this.apiKey,
            requestedMetrics,
            enableAccumulatedOutput: false,
            enableTelemetry: this.telemetry,
        });
        const statusNames = Object.fromEntries(Object.entries(R.ProcessingStatus).map(([k, v]) => [v, k.replace(/^k/, '')]));
        this.sdk.on('processingStatus', (s) => this.emit('status', statusNames[s] || `Status ${s}`));
        this.sdk.on('validationStatus', (code) => {
            const name = this.validationNames[code] || 'kUnknown';
            this.emit('quality', {
                ok: code === R.ValidationCode.kOk,
                tuning: code === R.ValidationCode.kCameraTuning,
                code: name,
                message: QUALITY_MESSAGES[name] || name,
            });
        });
        this.sdk.on('metrics', (buf) => {
            let m;
            try { m = this.decodeMetrics(buf); } catch { return; }
            if (!m || m instanceof Uint8Array) return;
            this._handleMetrics(m);
        });
        this.sdk.on('error', (code, message, retryable) => {
            const names = Object.fromEntries(Object.entries(R.SmartSpectraErrorCode).map(([k, v]) => [v, k]));
            if (code === R.SmartSpectraErrorCode.kMetricNotAuthorized && this.faceEnabled) {
                this._fallbackWithoutFace();
                return;
            }
            this.emit('error', { code, name: names[code], message, fatal: !retryable });
        });
        // We open the camera ourselves at 640x480 instead of the SDK default
        // 1280x720: many laptop webcams can only deliver 720p at 10-15 fps
        // (uncompressed USB bandwidth), but manage a steady 30 fps at 480p,
        // and the SDK needs a sustained ~25+ fps.
        if (!this.stream) {
            const video = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } };
            if (this.deviceId) {
                video.deviceId = { exact: this.deviceId };
                // Virtual cameras (DroidCam, phone links) send one fixed size;
                // asking for another gives a blank green picture. Take theirs.
                delete video.width;
                delete video.height;
            } else {
                video.facingMode = 'user';
            }
            try {
                this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
            } catch (err) {
                if (!this.deviceId) throw err;
                // The saved camera is gone or busy (e.g. a virtual camera with
                // no app behind it). Forget it and use the default camera.
                this.deviceId = '';
                try { localStorage.removeItem('lantern.camera'); } catch { /* ignore */ }
                delete video.deviceId;
                video.facingMode = 'user';
                this.emit('status', 'Saved camera unavailable, switched to the default camera');
                this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
            }
            await this._speedUpCamera();
        }
        this.sdk.useMediaStream(this.stream);
        this.emit('stream', this.stream);
        await this.sdk.start();
    }

    _handleMetrics(m) {
        const chest = m.breathing?.upperTrace || [];
        for (const s of chest) this.emit('breath', s.value, tsToSec(s.timestamp), 'chest');
        for (const s of m.breathing?.lowerTrace || []) this.emit('breath', s.value, tsToSec(s.timestamp), 'belly');
        // SDK timestamps are wall-clock, so this is the real processing delay.
        if (chest.length) this.emit('latency', Date.now() / 1000 - tsToSec(chest[chest.length - 1].timestamp));
        const rate = m.breathing?.rate?.at?.(-1);
        if (rate) this.emit('rate', rate.value, !!rate.stable);
        const pr = m.cardio?.pulseRate?.at?.(-1);
        if (pr) this.emit('pulse', pr.value, !!pr.stable, pr.confidence ?? 0);
        const hrv = m.cardio?.hrv?.at?.(-1);
        if (hrv && hrv.rmssd > 0) this.emit('hrv', hrv.rmssd, !!hrv.stable);
        for (const b of m.face?.blinking || []) this._blink(!!b.detected, tsToSec(b.timestamp));
    }

    // A normal blink lasts ~0.1–0.3 s. Holding the eyes closed for 0.7 s is
    // a deliberate, hands-free "button press".
    _blink(closed, tSec) {
        if (closed) {
            if (this.eyesClosedSince == null) { this.eyesClosedSince = tSec; this.eyesClosedFired = false; }
            if (!this.eyesClosedFired && (tSec - this.eyesClosedSince) * 1000 >= LONG_BLINK_MS) {
                this.eyesClosedFired = true;
                this.emit('eyesClosed');
            }
        } else {
            this.eyesClosedSince = null;
        }
    }

    // Webcams in dim light lengthen their exposure and drop to ~15 fps.
    // We always ask for 30 fps; with "boost" on we also cap exposure at
    // ~30 ms (picture gets darker, but frames keep coming at full speed).
    async _speedUpCamera() {
        const track = this.stream && this.stream.getVideoTracks()[0];
        if (!track || typeof track.getCapabilities !== 'function') return;
        const caps = track.getCapabilities() || {};
        this.cameraInfo = { label: track.label, maxFps: caps.frameRate && caps.frameRate.max };
        try {
            if (caps.frameRate && caps.frameRate.max >= 30) await track.applyConstraints({ frameRate: { ideal: 30, min: 24 } });
        } catch { /* camera refused a fixed rate; keep ideal */ }
        // Webcams remember these settings between sessions, so set them in both
        // modes; otherwise turning boost off leaves the picture too bright.
        const level = (range, f) => range.min + (range.max - range.min) * f;
        const adv = {};
        if (!this.boost) {
            if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes('continuous')) adv.exposureMode = 'continuous';
        } else if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes('manual') && caps.exposureTime) {
            adv.exposureMode = 'manual';
            // exposureTime is in 100-microsecond units: 300 = 30 ms.
            adv.exposureTime = Math.max(caps.exposureTime.min, Math.min(caps.exposureTime.max, 300));
        }
        if (caps.exposureCompensation) adv.exposureCompensation = level(caps.exposureCompensation, this.boost ? 0.75 : 0.5);
        if (caps.brightness) adv.brightness = level(caps.brightness, this.boost ? 0.55 : 0.45);
        if (Object.keys(adv).length) {
            try { await track.applyConstraints({ advanced: [adv] }); this.cameraInfo.boosted = this.boost; } catch { /* unsupported */ }
        }
    }

    // Turn the exposure cap on while running (used when the camera is slow).
    async enableBoost() {
        this.boost = true;
        await this._speedUpCamera();
        return !!(this.cameraInfo && this.cameraInfo.boosted);
    }

    async _fallbackWithoutFace() {
        if (this._fallingBack) return;
        this._fallingBack = true;
        this.emit('status', 'Face metrics not available on this key — keyboard/mouse start enabled');
        await this._teardown();
        try { await this._startWith(false); } catch (err) {
            this.emit('error', { code: err.code, message: err.message, fatal: true });
        }
        this._fallingBack = false;
    }

    async _teardown() {
        if (!this.sdk) return;
        try { await this.sdk.stop(); } catch { /* not running */ }
        try { this.sdk.destroy(); } catch { /* already gone */ }
        this.sdk = null;
    }

    async stop() {
        await this._teardown();
        if (this.stream) {
            for (const t of this.stream.getTracks()) { try { t.stop(); } catch { /* stopped */ } }
            this.stream = null;
        }
    }
}

// ---------------------------------------------------------------------------
// DemoSource: hold Space / ↑ (or the mouse button) to breathe in, release to
// breathe out. Pulse drifts gently down when you breathe slowly. Enter acts
// as the "eyes closed" gesture. Every screen shows a DEMO badge.
class DemoSource extends Emitter {
    constructor() {
        super();
        this.kind = 'demo';
        this.faceEnabled = true;
        this.inhaling = false;
        this.level = 0;          // simulated chest position, -1..1
        this.pulse = 78;
        this.timer = null;
        this.lastSwitch = performance.now();
        this.cycleLens = [];
    }

    async start() {
        const down = (e) => {
            if (e.code === 'Space' || e.code === 'ArrowUp') { this._setInhale(true); e.preventDefault(); }
            if (e.code === 'Enter') this.emit('eyesClosed');
        };
        const up = (e) => {
            if (e.code === 'Space' || e.code === 'ArrowUp') { this._setInhale(false); e.preventDefault(); }
        };
        const mdown = () => this._setInhale(true);
        const mup = () => this._setInhale(false);
        window.addEventListener('keydown', down);
        window.addEventListener('keyup', up);
        window.addEventListener('mousedown', mdown);
        window.addEventListener('mouseup', mup);
        this._unbind = () => {
            window.removeEventListener('keydown', down);
            window.removeEventListener('keyup', up);
            window.removeEventListener('mousedown', mdown);
            window.removeEventListener('mouseup', mup);
        };
        this.emit('status', 'Running (demo)');
        this.emit('quality', { ok: true, code: 'kOk', message: 'Demo mode — simulated signals' });
        let tick = 0;
        this.timer = setInterval(() => {
            tick++;
            const t = performance.now() / 1000;
            // Chest moves towards full in/out with a breath-like time constant.
            const target = this.inhaling ? 1 : -1;
            // Steady airflow: the chest moves at a roughly constant rate while
            // you breathe in or out, then eases to a stop near full/empty.
            const room = Math.abs(target - this.level);
            this.level += Math.sign(target - this.level) * Math.min(room, 0.033 / 2.2 * (0.35 + 0.65 * Math.min(1, room / 0.4)) * 2);
            const noise = (Math.random() - 0.5) * 0.04;
            this.emit('breath', this.level * 3 + noise + 10, t); // arbitrary units + offset, like the SDK
            if (tick % 30 === 0) {
                const avgCycle = this.cycleLens.length
                    ? this.cycleLens.reduce((a, b) => a + b, 0) / this.cycleLens.length : 5;
                const br = Math.max(3, Math.min(30, 60 / avgCycle));
                // Slow breathing nudges the simulated pulse down, fast breathing up.
                const targetPulse = 62 + (br - 6) * 1.6;
                this.pulse += (targetPulse - this.pulse) * 0.08 + (Math.random() - 0.5) * 0.6;
                this.emit('pulse', this.pulse, true, 90);
                this.emit('rate', br, true);
            }
        }, 33);
    }

    _setInhale(on) {
        if (on === this.inhaling) return;
        const now = performance.now();
        if (on) {
            const cycle = (now - this.lastSwitch) / 1000;
            if (this.lastInhaleStart) {
                this.cycleLens.push((now - this.lastInhaleStart) / 1000);
                if (this.cycleLens.length > 4) this.cycleLens.shift();
            }
            this.lastInhaleStart = now;
            void cycle;
        }
        this.lastSwitch = now;
        this.inhaling = on;
    }

    async stop() {
        clearInterval(this.timer);
        if (this._unbind) this._unbind();
    }
}

module.exports = { LiveSource, DemoSource, QUALITY_MESSAGES };
