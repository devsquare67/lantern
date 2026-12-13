// app.js — screen flow and wiring between the signal source, the breath
// normaliser, the game and the sound.
//
// Flow: welcome/consent → framing check → breath calibration → flight → results

'use strict';

const { LiveSource, DemoSource } = require('./signals');
const { BreathTracker, nowSec } = require('./breath');
const { LanternGame } = require('./game');
const { SoundScape } = require('./audio');

const $ = (id) => document.getElementById(id);
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

const state = {
    screen: 'welcome',
    source: null,
    norm: new BreathTracker(),
    quality: { ok: false, message: 'Starting…' },
    goodSince: null,
    badSince: null,
    lastBreathAt: 0,
    latency: [],          // recent SDK delays in seconds
    slowSec: 0,           // seconds in a row with a slow camera
    autoBoost: true,      // off once the player unticks the boost box
    pulse: null,
    pulseSamples: [],     // { t, v } — used for a personal baseline only
    rateSamples: [],
    pace: 6,
    len: 120,
    calibrating: false,
    session: null,
};

const sound = new SoundScape();
const game = new LanternGame($('sky'), {
    onStar: (h, streak) => sound.chime(h, streak),
    onEnd: (r) => showResults(r),
});

// ---------------------------------------------------------------------------
// Screens
function show(name) {
    state.screen = name;
    for (const id of ['welcome', 'setup', 'calib', 'results']) $(`screen-${id}`).hidden = id !== name;
    const inSession = name !== 'welcome';
    $('corner-tools').hidden = !inSession;
    $('quality').hidden = !inSession || name === 'results';
}

function toast(msg, kind = 'error', ms = 6000) {
    const t = $('toast');
    t.textContent = msg;
    t.className = `toast ${kind === 'info' ? 'info' : ''}`;
    t.hidden = false;
    clearTimeout(toast._h);
    toast._h = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------------------------------------------------------------------------
// Welcome / consent
const bridgeAvailable = typeof window !== 'undefined' && !!window.__smartspectraBridge;
if (!bridgeAvailable) {
    $('btn-live').disabled = true;
    $('live-unavailable').hidden = false;
}

(function prefillKey() {
    const fromQuery = new URLSearchParams(location.search).get('key');
    let stored = null;
    try { stored = localStorage.getItem('lantern.apiKey'); } catch { /* storage unavailable */ }
    const key = fromQuery || stored || '';
    $('api-key').value = key;
    $('chk-remember').checked = !!stored;
})();

$('btn-live').addEventListener('click', async () => {
    if (!$('chk-consent').checked) {
        toast('Please read the camera and data notice and tick the box to continue.', 'info');
        $('chk-consent').focus();
        return;
    }
    const apiKey = $('api-key').value.trim();
    if (!apiKey) { toast('Paste your Presage API key first (free at physiology.presagetech.com).', 'info'); return; }
    try {
        if ($('chk-remember').checked) localStorage.setItem('lantern.apiKey', apiKey);
        else localStorage.removeItem('lantern.apiKey');
    } catch { /* ignore */ }
    sound.init();
    let deviceId = '', boost = false;
    try { deviceId = localStorage.getItem('lantern.camera') || ''; boost = localStorage.getItem('lantern.boost') === '1'; } catch { /* ignore */ }
    await beginSource(new LiveSource({ apiKey, telemetry: $('chk-telemetry').checked, deviceId, boost }));
});

$('btn-demo').addEventListener('click', async () => {
    sound.init();
    await beginSource(new DemoSource());
});

// ---------------------------------------------------------------------------
// Troubleshooting log: signal numbers only (never video), kept in memory.
// It is written to disk only if the player presses D and picks a file.
let log = [];
function record(kind, value, t) {
    log.push({ at: nowSec(), kind, value, t });
    if (log.length > 60000) log.splice(0, 10000);
}
function saveLog() {
    if (!log.length) { toast('Nothing recorded yet.', 'info'); return; }
    const url = URL.createObjectURL(new Blob([JSON.stringify(log)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lantern-signal.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------------------------------------------------------------------------
// Signal source wiring
let lastLiveOpts = null;

async function beginSource(source) {
    await endSource();
    $('btn-retry').hidden = true;
    if (source.kind === 'live') lastLiveOpts = { apiKey: source.apiKey, telemetry: source.telemetry, deviceId: source.deviceId, boost: source.boost };
    $('cam-select').parentElement.hidden = source.kind !== 'live';
    state.source = source;
    log = [];
    state.norm.reset();
    state.pulse = null;
    state.pulseSamples = [];
    state.rateSamples = [];
    state.latency = [];
    state.slowSec = 0;
    state.goodSince = null;
    state.badSince = null;
    game.demo = source.kind === 'demo';
    $('badge-demo').hidden = source.kind !== 'demo';
    $('mini-cam').hidden = true;

    source.on('breath', (v, t, part = 'chest') => {
        state.norm.push(v, t, part);
        record(part, v, t);
        if (part === 'chest') state.lastBreathAt = nowSec();
    });
    source.on('latency', (sec) => {
        if (!(sec >= 0 && sec < 5)) return;
        state.latency.push(sec);
        record('latency', sec);
        if (state.latency.length > 60) state.latency.shift();
    });
    source.on('pulse', (bpm, stable, conf) => {
        if (!(bpm > 30 && bpm < 220)) return;
        state.pulse = bpm;
        if (stable || conf >= 50) state.pulseSamples.push({ t: nowSec(), v: bpm });
        game.setPulse(bpm);
    });
    source.on('rate', (br, stable) => { if (stable && br > 2 && br < 40) state.rateSamples.push({ t: nowSec(), v: br }); });
    source.on('quality', (q) => onQuality(q));
    source.on('eyesClosed', () => onAction('eyes'));
    source.on('stream', (stream) => {
        $('preview').srcObject = stream;
        $('mini-cam').srcObject = stream;
        $('preview').play().catch(() => {});
        $('mini-cam').play().catch(() => {});
    });
    source.on('error', (e) => {
        const friendly = {
            kAuthenticationFailed: 'Your API key was rejected. Check it at physiology.presagetech.com.',
            kCreditExhausted: 'Your Presage credits are used up for now. Redeem the challenge code or try demo mode.',
            kNetworkError: 'Couldn\'t reach Presage to validate the key. Check your internet connection.',
            kInputUnavailable: 'The camera is unavailable. Close other apps using it and try again.',
            kSustainedLowFrameRate: 'The camera slowed down too much. Turn on a brighter light facing you, plug in your charger, close heavy apps, then press Try again.',
        }[e.name];
        toast(friendly || `SmartSpectra error: ${e.message}`, 'error', 12000);
        if (e.fatal && state.screen !== 'welcome') { endSource().then(() => show('welcome')); return; }
        // The SDK has stopped; offer a user-initiated restart (never automatic).
        if (state.source && state.source.kind === 'live') {
            if (game.running) { game.stop(); game.ended = true; showResults(game.results()); }
            $('btn-retry').hidden = false;
            if (state.screen !== 'setup' && state.screen !== 'results') show('setup');
        }
    });

    show('setup');
    setQualityChip({ ok: false, message: source.kind === 'demo' ? 'Demo mode' : 'Starting camera…' });
    try {
        await source.start();
    } catch (err) {
        try { localStorage.removeItem('lantern.camera'); } catch { /* ignore */ }
        const busy = err && (err.name === 'NotReadableError' || /video source/i.test(err.message || ''));
        toast(busy
            ? 'The camera is busy or unavailable. Close any other app using it (Camera app, Zoom, OBS, browser tabs), then press Start again.'
            : (err && err.message ? `Couldn't start: ${err.message}` : 'Couldn\'t start the camera.'), 'error', 12000);
        await endSource();
        show('welcome');
        return;
    }
    if (source.kind === 'live') fillCameraList(source);
    if (source.kind === 'demo') {
        $('setup-hint').textContent = 'Demo mode: no camera. Hold Space (or the mouse button) to breathe in.';
    }
    const fb = source.faceEnabled === false;
    for (const el of document.querySelectorAll('.gesture-tip')) el.hidden = fb;
}

async function endSource() {
    game.stop();
    sound.setActive(false);
    if (state.source) {
        const s = state.source;
        state.source = null;
        try { await s.stop(); } catch { /* ignore */ }
    }
    $('preview').srcObject = null;
    $('mini-cam').srcObject = null;
}

function setQualityChip(q) {
    const chip = $('quality');
    chip.className = 'chip ' + (q.ok ? 'ok' : q.tuning ? 'warn' : 'bad');
    $('quality-text').textContent = q.message;
}

function onQuality(q) {
    state.quality = q;
    record('quality', q.code);
    setQualityChip(q);
    $('setup-hint').textContent = q.message;
    const t = nowSec();
    if (q.ok) { if (state.goodSince == null) state.goodSince = t; state.badSince = null; }
    else if (!q.tuning) { state.goodSince = null; if (state.badSince == null) state.badSince = t; }
}

// ---------------------------------------------------------------------------
// Main loop for screen logic that isn't drawing (readiness, pause, breath).
function tick() {
    const t = nowSec();
    const b = state.norm.value();
    game.setBreath(b);
    game.signalDelay = median(state.latency) ?? 0;
    sound.setBreath(b);

    if (state.screen === 'setup') {
        const READY_SEC = 3;
        const good = state.goodSince != null ? t - state.goodSince : 0;
        const breathFlowing = t - state.lastBreathAt < 2;
        const frac = Math.min(1, breathFlowing ? good / READY_SEC : 0);
        $('ready-fill').style.width = `${Math.round(frac * 100)}%`;
        $('btn-setup-continue').disabled = frac < 1;
        $('ready-text').textContent = frac >= 1 ? 'Great, you\'re all set' :
            !breathFlowing && state.quality.ok ? 'Reading your breathing…' : 'Hold still for a moment…';
    }

    if (state.screen === 'calib') updateCalibVisual(b);

    if (state.screen === 'game' && state.source && state.source.kind === 'live') {
        const noBreath = t - state.lastBreathAt > 3;
        const badFor = state.badSince != null ? t - state.badSince : 0;
        // Validation codes flicker (framing, motion, frame rate) even when the
        // player is still. While breathing data keeps arriving, keep flying and
        // show a small hint; pause only if the signal stops or a problem lasts.
        const mustPause = noBreath || badFor > 6;
        const hint = state.quality.ok ? '' : state.quality.message;
        game.hint = mustPause ? '' : hint;
        if (!game.paused && mustPause) {
            game.setPaused(true, noBreath && state.quality.ok ? 'Waiting for the breathing signal…' : state.quality.message);
        } else if (game.paused && !noBreath && badFor <= 6) {
            game.setPaused(false);
        } else if (game.paused) {
            game.pauseReason = noBreath && state.quality.ok ? 'Waiting for the breathing signal…' : state.quality.message;
        }
    }
    requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---------------------------------------------------------------------------
// Hands-free action (eyes closed ~1 s) or Enter key.
function onAction(src) {
    if (state.screen === 'setup' && !$('btn-setup-continue').disabled) startCalibration();
    else if (state.screen === 'calib' && !$('calib-result').hidden) startGame();
    else if (state.screen === 'results' && src === 'eyes') startGame();
}

$('btn-setup-continue').addEventListener('click', () => startCalibration());
$('btn-retry').addEventListener('click', () => { if (lastLiveOpts) beginSource(new LiveSource(lastLiveOpts)); });

// Camera picker (e.g. a phone used as a webcam) and speed boost.
async function fillCameraList(source) {
    const sel = $('cam-select');
    let cams = [];
    try { cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); } catch { /* ignore */ }
    const activeId = source.stream && source.stream.getVideoTracks()[0]?.getSettings().deviceId;
    sel.innerHTML = '';
    cams.forEach((c, i) => {
        const o = document.createElement('option');
        o.value = c.deviceId;
        o.textContent = c.label || `Camera ${i + 1}`;
        if (c.deviceId === activeId) o.selected = true;
        sel.appendChild(o);
    });
    $('chk-boost').checked = !!source.boost;
}
function restartWithCamera() {
    if (!lastLiveOpts) return;
    const deviceId = $('cam-select').value;
    const boost = $('chk-boost').checked;
    state.autoBoost = boost;
    try { localStorage.setItem('lantern.camera', deviceId); localStorage.setItem('lantern.boost', boost ? '1' : '0'); } catch { /* ignore */ }
    beginSource(new LiveSource({ ...lastLiveOpts, deviceId, boost }));
}
$('cam-select').addEventListener('change', restartWithCamera);
$('chk-boost').addEventListener('change', restartWithCamera);

// Low light makes webcams halve their frame rate, and the SDK then locks that
// slow setting. Cap the exposure automatically instead of losing the signal.
async function watchCameraSpeed(fps) {
    const src = state.source;
    if (!src || src.kind !== 'live' || state.screen !== 'setup') return;
    state.slowSec = fps < 22 ? state.slowSec + 1 : 0;
    if (state.slowSec < 4 || src.boost || !state.autoBoost) return;
    state.slowSec = 0;
    const ok = await src.enableBoost();
    if (state.source !== src) return;
    if (lastLiveOpts) lastLiveOpts.boost = true;
    $('chk-boost').checked = true;
    if (ok) toast('Camera was slow, so Lantern sped it up. The picture may look darker.', 'info');
}

// Camera frame-rate meter on the setup screen, so a slow camera is obvious.
(function fpsMeter() {
    const v = $('preview');
    if (typeof v.requestVideoFrameCallback !== 'function') return;
    let frames = 0, since = performance.now();
    const onFrame = () => {
        frames++;
        const now = performance.now();
        if (now - since >= 1000) {
            const fps = Math.round(frames * 1000 / (now - since));
            frames = 0; since = now;
            record('fps', fps);
            watchCameraSpeed(fps);
            const el = $('fps');
            el.textContent = `camera ${fps} fps`;
            el.className = 'fps ' + (fps >= 25 ? 'good' : fps >= 20 ? 'meh' : 'low');
        }
        v.requestVideoFrameCallback(onFrame);
    };
    v.requestVideoFrameCallback(onFrame);
    v.addEventListener('loadeddata', () => { frames = 0; since = performance.now(); });
})();
for (const b of document.querySelectorAll('button.back')) b.addEventListener('click', async () => { await endSource(); show('welcome'); });

// ---------------------------------------------------------------------------
// Calibration: in 5 s, out 5 s, twice. Learns the sign and span of the
// waveform for this person, camera angle and lighting.
const PHASE_SEC = 5;
let calibTimer = null;

function startCalibration() {
    show('calib');
    $('calib-result').hidden = true;
    $('calib-title').textContent = 'Let\'s learn your breath';
    $('calib-sub').textContent = 'Follow the circle: two slow breaths in and out.';
    const ring = $('breath-ring');
    const word = $('calib-word');
    const phases = ['in', 'out', 'in', 'out'];
    const starts = [];
    state.calibrating = true;
    state.norm.beginCalibration();
    let i = -1;
    word.textContent = 'Get ready';
    ring.style.transitionDuration = '1.5s';
    ring.style.transform = 'scale(.45)';
    clearTimeout(calibTimer);
    const step = () => {
        i++;
        if (i >= phases.length) return finishCalibration(starts);
        const ph = phases[i];
        starts.push({ phase: ph, start: nowSec() });
        word.textContent = ph === 'in' ? 'Breathe in' : 'Breathe out';
        ring.style.transitionDuration = `${PHASE_SEC}s`;
        ring.style.transform = ph === 'in' ? 'scale(1)' : 'scale(.45)';
        calibTimer = setTimeout(step, PHASE_SEC * 1000);
    };
    calibTimer = setTimeout(step, 2000);
}

function updateCalibVisual(b) {
    // Before the sign is known this may move "backwards"; that's expected
    // and is exactly what calibration fixes.
    const s = 0.5 + 0.25 * Math.max(-1.2, Math.min(1.2, b));
    $('breath-you').style.transform = `scale(${s.toFixed(3)})`;
}

function finishCalibration(starts) {
    state.calibrating = false;
    const r = state.norm.finishCalibration(starts, PHASE_SEC);
    record('calibration', { ...r, starts });
    $('calib-word').textContent = r.ok ? 'Got it' : 'Hmm';
    $('calib-title').textContent = r.ok ? 'Your lantern is ready' : 'That was a faint signal';
    $('calib-msg').textContent = r.ok
        ? 'Breathe in to rise, out to sink. Pick a pace and fly.'
        : 'Try sitting so your chest is clearly visible and breathe a little deeper. You can recalibrate, or fly anyway.';
    $('calib-sub').textContent = '';
    $('calib-result').hidden = false;
}

$('btn-recal').addEventListener('click', () => startCalibration());

for (const btn of document.querySelectorAll('button.opt')) {
    btn.addEventListener('click', () => {
        const group = btn.dataset.pace ? 'pace' : 'len';
        for (const b of btn.parentElement.querySelectorAll('button.opt')) b.classList.toggle('selected', b === btn);
        if (group === 'pace') state.pace = Number(btn.dataset.pace);
        else state.len = Number(btn.dataset.len);
    });
}

// ---------------------------------------------------------------------------
// Flight
function startGame() {
    const goalPeriod = 60 / state.pace;
    const recentRates = state.rateSamples.filter((s) => nowSec() - s.t < 60).map((s) => s.v);
    const natural = median(recentRates);
    // Start near the player's own natural pace and stretch towards the goal.
    let startPeriod = natural ? 60 / natural : 5;
    startPeriod = Math.max(3.5, Math.min(goalPeriod, startPeriod));

    const base = median(state.pulseSamples.filter((s) => nowSec() - s.t < 90).map((s) => s.v));
    game.pulseBaseline = base;
    state.session = { pulseStart: base ?? state.pulse, startedAt: nowSec() };

    show('game');
    $('screen-calib').hidden = true;
    $('quality').hidden = state.source && state.source.kind === 'demo';
    game.start({ durationSec: state.len, startPeriod, goalPeriod });
    // Show the small live camera so viewers see breathing and lantern together.
    if (state.source && state.source.kind === 'live') $('mini-cam').hidden = false;
    if (game.pulseBaseline == null) {
        // Pulse can take ~15 s to settle; take the baseline from early flight.
        const wait = setInterval(() => {
            if (!game.running) return clearInterval(wait);
            const early = state.pulseSamples.filter((s) => s.t >= state.session.startedAt).map((s) => s.v);
            if (early.length >= 3) { game.pulseBaseline = median(early); state.session.pulseStart = game.pulseBaseline; clearInterval(wait); }
        }, 1000);
    }
    sound.setActive(true);
}

$('btn-play').addEventListener('click', () => startGame());

function showResults(r) {
    sound.setActive(false);
    $('mini-cam').hidden = true;
    game.hint = '';
    show('results');
    $('r-score').textContent = r.score;
    $('r-stars').textContent = `${r.collected}/${r.total}`;
    $('r-sync').textContent = `${r.syncPct}%`;
    const late = state.rateSamples.filter((s) => s.t > nowSec() - 30).map((s) => s.v);
    const measured = median(late);
    $('r-pace').textContent = measured ? measured.toFixed(1) : r.finalPace.toFixed(1);

    const endPulse = median(state.pulseSamples.filter((s) => s.t > nowSec() - 20).map((s) => s.v));
    const startPulse = state.session && state.session.pulseStart;
    if (startPulse && endPulse) {
        const d = Math.round(endPulse - startPulse);
        $('r-pulse').textContent = `Pulse: about ${Math.round(startPulse)} bpm at the start, ${Math.round(endPulse)} bpm at the end` +
            (d < -1 ? ` (settled by ${-d}).` : d > 1 ? ` (up by ${d}).` : ' (steady).');
    } else {
        $('r-pulse').textContent = 'Pulse: not enough signal this time.';
    }
    drawChart(r.timeline);
}

function drawChart(tl) {
    const c = $('r-chart');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.clientWidth, h = c.clientHeight;
    c.width = w * dpr; c.height = h * dpr;
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    if (tl.length < 2) return;
    const t0 = tl[0].t, t1 = tl[tl.length - 1].t;
    const X = (t) => 10 + (t - t0) / (t1 - t0 || 1) * (w - 20);
    const Y = (v) => h / 2 - v * (h * 0.36);
    const line = (key, color, width, map = Y) => {
        g.strokeStyle = color; g.lineWidth = width; g.beginPath();
        let started = false;
        for (const p of tl) {
            if (p[key] == null) continue;
            const x = X(p.t), y = map(p[key]);
            if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
        }
        g.stroke();
    };
    line('target', 'rgba(180,200,255,.8)', 2);
    line('breath', '#ffb85c', 2);
    const pulses = tl.map((p) => p.pulse).filter((v) => v != null);
    if (pulses.length > 2) {
        const lo = Math.min(...pulses) - 2, hi = Math.max(...pulses) + 2;
        line('pulse', 'rgba(255,122,168,.8)', 1.5, (v) => h - 12 - (v - lo) / (hi - lo) * (h * 0.3));
    }
}

$('btn-again').addEventListener('click', () => startGame());
$('btn-new').addEventListener('click', () => { show('calib'); $('calib-result').hidden = false; $('calib-sub').textContent = ''; });
$('btn-home').addEventListener('click', async () => { await endSource(); show('welcome'); });

// ---------------------------------------------------------------------------
// Corner tools and keys
$('btn-mute').addEventListener('click', () => { $('btn-mute').style.opacity = sound.toggleMute() ? 0.4 : 1; });
$('btn-cam').addEventListener('click', () => toggleMiniCam());
$('btn-quit').addEventListener('click', () => quit());

function toggleMiniCam() {
    if (!state.source || state.source.kind !== 'live') return;
    $('mini-cam').hidden = !$('mini-cam').hidden;
}

async function quit() {
    if (state.screen === 'game' && game.running) {
        game.stop();
        game.ended = true;
        showResults(game.results());
        return;
    }
    await endSource();
    show('welcome');
}

window.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return;
    if (e.code === 'Enter') onAction('key');
    else if (e.code === 'KeyM') $('btn-mute').click();
    else if (e.code === 'KeyC') toggleMiniCam();
    else if (e.code === 'KeyD') saveLog();
    else if (e.code === 'Escape') quit();
});

window.addEventListener('beforeunload', () => { if (state.source) state.source.stop(); });

show('welcome');

// Buttons keep focus after a click, and Space (the demo "breathe in" key)
// would then re-press them. Drop focus after every button click.
document.addEventListener('click', (e) => {
    if (e.target && e.target.tagName === 'BUTTON') e.target.blur();
});

// Test hook for automated UI checks (only with #debug in the URL).
if (location.hash === '#debug') window.__lantern = { game, state };
