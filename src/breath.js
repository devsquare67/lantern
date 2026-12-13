// breath.js — turns SmartSpectra's raw breathing waveform into a stable
// -1 (fully out) … +1 (fully in) control value.
//
// The raw upper (chest) trace has arbitrary units, slow drift and an
// unknown sign (depending on camera angle, "inhale" may move it up or
// down). We fix all three:
//   1. a 3-sample median (drops single-frame spikes) and light smoothing,
//   2. a rolling 10th–90th percentile window to remove drift and scale,
//   3. a calibration step (guided in/out breaths) that learns the sign
//      and a minimum span so tiny noise is never amplified into big moves.

'use strict';

const WINDOW_SEC = 18;      // ~2 slow breaths of history for range tracking
const SMOOTH_SEC = 0.08;     // time constant, so 15 fps and 30 fps feel the same
const MAX_LAG_SEC = 2;      // SDK latency + reaction time allowed in calibration

const nowSec = () => performance.now() / 1000;

function percentile(sorted, p) {
    if (sorted.length === 0) return 0;
    const i = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
    return sorted[i];
}

class BreathNormalizer {
    constructor() {
        this.reset();
    }

    reset() {
        this.samples = [];      // { t, v } smoothed
        this.ema = null;
        this.recent = [];       // last raw values, for the median filter
        this.sign = 1;
        this.minSpan = 0;
        this.slope = 0;         // current drift, units per second
        this.slopeAt = -Infinity;
        this.calib = null;
        this.lastT = -Infinity;
    }

    push(value, tSec) {
        if (!Number.isFinite(value) || !Number.isFinite(tSec)) return;
        if (tSec <= this.lastT) return;          // drop duplicates / out-of-order
        const dt = tSec - this.lastT;
        this.lastT = tSec;
        this.recent.push(value);
        if (this.recent.length > 3) this.recent.shift();
        const clean = this.recent.length < 3 ? value : this.recent.slice().sort((a, b) => a - b)[1];
        this.ema = this.ema == null ? clean : this.ema + (1 - Math.exp(-dt / SMOOTH_SEC)) * (clean - this.ema);
        this.samples.push({ t: tSec, v: this.ema });
        const cutoff = tSec - WINDOW_SEC;
        while (this.samples.length && this.samples[0].t < cutoff) this.samples.shift();
        // Calibration windows are wall-clock based, so record arrival time.
        if (this.calib) this.calib.push({ t: nowSec(), v: this.ema });
    }

    get hasData() { return this.samples.length > 8; }

    // Latest value mapped to [-1, 1]; inhale is positive after calibration.
    value() {
        if (!this.hasData) return 0;
        const now = this.lastT;
        if (now - this.slopeAt >= 0.5) { this.slopeAt = now; this.slope = driftSlope(this.samples); }
        // Remove drift (leaning, sliding in the chair) relative to "now".
        const sorted = this.samples.map((s) => s.v + this.slope * (now - s.t)).sort((a, b) => a - b);
        const lo = percentile(sorted, 0.1);
        const hi = percentile(sorted, 0.9);
        const mid = (lo + hi) / 2;
        const span = Math.max(hi - lo, this.minSpan, 1e-6);
        const last = this.samples[this.samples.length - 1].v;
        const n = (2 * (last - mid)) / span;
        return Math.max(-1.25, Math.min(1.25, this.sign * n));
    }

    // --- calibration -------------------------------------------------------
    beginCalibration() { this.calib = []; }

    // Compare the recording with the breath we asked for (rising through
    // "in", falling through "out"), trying a range of delays because the SDK
    // and the player both lag the circle. The best match gives the sign; a
    // straight-line drift is fitted at the same time so it can't flip it.
    finishCalibration(phaseStarts, phaseSec) {
        const data = this.calib || [];
        this.calib = null;
        const guide = (t) => {
            for (const { phase, start } of phaseStarts) {
                if (t < start || t >= start + phaseSec) continue;
                const c = Math.cos(Math.PI * (t - start) / phaseSec);
                return phase === 'in' ? -c : c;
            }
            return null;
        };
        let best = null;
        for (let lag = 0; lag <= MAX_LAG_SEC + 1e-9; lag += 0.1) {
            const pts = [];
            for (const s of data) {
                const g = guide(s.t - lag);
                if (g != null) pts.push({ t: s.t, v: s.v, g });
            }
            if (pts.length < 20) continue;
            const r = matchGuide(pts);
            if (!best || Math.abs(r.corr) > Math.abs(best.corr)) best = { ...r, lag };
        }
        if (!best) return { ok: false, reason: 'not-enough-signal' };
        this.sign = best.corr >= 0 ? 1 : -1;
        // Calibration breaths are deep; normal ones can be a quarter of that.
        // Anything below ~20% counts as noise.
        this.minSpan = best.span * 0.2;
        const contrast = Math.abs(best.corr);
        return { ok: contrast > 0.7, contrast, sign: this.sign, lag: best.lag };
    }
}

// Correlation between signal and guide once linear drift is removed from
// both, plus the full in-to-out size of the matching movement.
function matchGuide(pts) {
    const mean = (f) => pts.reduce((a, p) => a + f(p), 0) / pts.length;
    const mt = mean((p) => p.t);
    const tt = mean((p) => (p.t - mt) ** 2) || 1e-9;
    const detrend = (key) => {
        const m = mean((p) => p[key]);
        const slope = mean((p) => (p.t - mt) * (p[key] - m)) / tt;
        return pts.map((p) => p[key] - m - slope * (p.t - mt));
    };
    const v = detrend('v');
    const g = detrend('g');
    let vv = 0, gg = 0, vg = 0;
    for (let i = 0; i < pts.length; i++) { vv += v[i] * v[i]; gg += g[i] * g[i]; vg += v[i] * g[i]; }
    if (vv < 1e-18 || gg < 1e-18) return { corr: 0, span: 0 };
    return { corr: vg / Math.sqrt(vv * gg), span: 2 * Math.abs(vg / gg) };
}

// Drift of the signal in units per second. A plain line fit mistakes half a
// breath for drift, so a breath-shaped wave is fitted together with the line
// and only the line's slope is used.
function driftSlope(samples) {
    const n = samples.length;
    if (n < 30) return 0;
    const t1 = samples[n - 1].t;
    if (t1 - samples[0].t < 10) return 0;     // too little history to tell
    const step = Math.max(1, Math.floor(n / 150));
    let best = null;
    for (let period = 3; period <= 14; period *= 1.12) {
        const w = 2 * Math.PI / period;
        const A = [0, 1, 2, 3].map(() => [0, 0, 0, 0, 0]);
        const rows = [];
        for (let i = 0; i < n; i += step) {
            const x = samples[i].t - t1;
            const row = [1, x, Math.sin(w * x), Math.cos(w * x), samples[i].v - samples[n - 1].v];
            rows.push(row);
            for (let r = 0; r < 4; r++) for (let c = 0; c < 5; c++) A[r][c] += row[r] * row[c];
        }
        const k = solve4(A);
        if (!k) continue;
        let err = 0;
        for (const r of rows) err += (r[4] - k[0] - k[1] * r[1] - k[2] * r[2] - k[3] * r[3]) ** 2;
        if (!best || err < best.err) best = { err, slope: k[1] };
    }
    return best ? best.slope : 0;
}

// Gaussian elimination on a 4x5 augmented matrix.
function solve4(A) {
    for (let i = 0; i < 4; i++) {
        let p = i;
        for (let r = i + 1; r < 4; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
        if (Math.abs(A[p][i]) < 1e-9) return null;
        [A[i], A[p]] = [A[p], A[i]];
        for (let r = 0; r < 4; r++) {
            if (r === i) continue;
            const f = A[r][i] / A[i][i];
            for (let c = i; c < 5; c++) A[r][c] -= f * A[i][c];
        }
    }
    return A.map((row, i) => row[4] / row[i]);
}

// Follows the chest and belly signals side by side. Calibration picks
// whichever matches the guided breaths better for this person and camera.
class BreathTracker {
    constructor() {
        this.parts = { chest: new BreathNormalizer(), belly: new BreathNormalizer() };
        this.active = 'chest';
    }

    reset() { this.active = 'chest'; for (const p of Object.values(this.parts)) p.reset(); }
    push(value, tSec, part = 'chest') { this.parts[part].push(value, tSec); }
    value() { return this.parts[this.active].value(); }
    beginCalibration() { for (const p of Object.values(this.parts)) p.beginCalibration(); }

    finishCalibration(phaseStarts, phaseSec) {
        const chest = this.parts.chest.finishCalibration(phaseStarts, phaseSec);
        const belly = this.parts.belly.finishCalibration(phaseStarts, phaseSec);
        // Prefer the chest unless the belly is clearly better.
        this.active = (belly.contrast || 0) > (chest.contrast || 0) + 0.05 ? 'belly' : 'chest';
        return { ...(this.active === 'belly' ? belly : chest), part: this.active };
    }
}

module.exports = { BreathNormalizer, BreathTracker, nowSec };
