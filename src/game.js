// game.js — Lantern: guide a paper lantern through the night sky with your
// breath. The guide path is a slow sine wave whose period stretches from
// your natural breathing pace towards a calm target pace (default 6
// breaths/min). Stars sit on the path; following it collects them.

'use strict';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

const WARMUP_SEC = 4;          // flat path at the start so players can settle
const STAR_EVERY_SEC = 0.55;
const HIT_TOLERANCE = 0.36;    // in normalised breath units (-1..1)

class LanternGame {
    constructor(canvas, opts = {}) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.onStar = opts.onStar || (() => {});
        this.onEnd = opts.onEnd || (() => {});
        this.running = false;
        this.paused = false;
        this.pauseReason = '';
        this.breath = 0;
        this.signalDelay = 0;   // seconds from chest movement to breath value
        this.pulse = null;
        this.pulseBaseline = null;
        this.demo = false;
        this.particles = [];
        this.floaters = [];
        this.calm = 0.3;
        this.lanternV = 0;
        this._resize = () => this.resize();
        window.addEventListener('resize', this._resize);
        this.resize();
        this._seedScenery();
        this.lanternY = this.mid;
        this.idleT = 0;
        this._raf = requestAnimationFrame((t) => this._frame(t));
    }

    resize() {
        const dpr = 1; // keep GPU/CPU free for camera processing
        const w = this.canvas.clientWidth || window.innerWidth;
        const h = this.canvas.clientHeight || window.innerHeight;
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.W = w; this.H = h;
        this.lanternX = w * 0.28;
        this.speed = w * 0.11;               // px per second of game time
        this.mid = h * 0.52;
        this.amp = h * 0.28;
        this._buildSky();
    }

    _seedScenery() {
        this.bgStars = Array.from({ length: 160 }, () => ({
            x: Math.random(), y: Math.random() * 0.7, r: Math.random() * 1.3 + 0.2,
            p: Math.random() * TAU, s: 0.5 + Math.random() * 1.5,
        }));
        this.ridges = [0, 1, 2].map((i) => ({
            seed: Math.random() * 1000, depth: 0.08 + i * 0.12, base: 0.70 + i * 0.09,
            height: 0.14 - i * 0.03, color: ['#1b2140', '#141832', '#0d1024'][i],
        }));
        this.fireflies = Array.from({ length: 26 }, () => ({
            x: Math.random(), y: 0.55 + Math.random() * 0.4, p: Math.random() * TAU,
        }));
    }

    _buildSky() {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(this.W));
        c.height = Math.max(1, Math.round(this.H));
        const g = c.getContext('2d');
        const grd = g.createLinearGradient(0, 0, 0, this.H);
        grd.addColorStop(0, '#060818');
        grd.addColorStop(0.55, '#141a3a');
        grd.addColorStop(1, '#2a2348');
        g.fillStyle = grd;
        g.fillRect(0, 0, this.W, this.H);
        // moon
        const mx = this.W * 0.82, my = this.H * 0.17, mr = Math.min(this.W, this.H) * 0.045;
        const halo = g.createRadialGradient(mx, my, mr * 0.5, mx, my, mr * 5);
        halo.addColorStop(0, 'rgba(255,244,214,0.25)');
        halo.addColorStop(1, 'rgba(255,244,214,0)');
        g.fillStyle = halo;
        g.fillRect(0, 0, this.W, this.H);
        g.fillStyle = '#fff4d6';
        g.beginPath(); g.arc(mx, my, mr, 0, TAU); g.fill();
        g.fillStyle = 'rgba(20,26,58,0.9)';
        g.beginPath(); g.arc(mx + mr * 0.45, my - mr * 0.2, mr * 0.92, 0, TAU); g.fill();
        this.sky = c;
    }

    // ---- session lifecycle -------------------------------------------------
    // opts: { durationSec, startPeriod, goalPeriod }
    start(opts) {
        this.cfg = Object.assign({ durationSec: 120, startPeriod: 6, goalPeriod: 10 }, opts);
        this.t = 0;                 // game time (pauses with the game)
        this.path = [];             // { t, y }
        this.genT = 0;
        this.genPhase = -Math.PI / 2;   // start at the bottom of an exhale…
        this.stars = [];
        this.nextStarT = WARMUP_SEC;
        this.particles = [];
        this.floaters = [];
        this.score = 0;
        this.streak = 0;
        this.bestStreak = 0;
        this.collected = 0;
        this.missed = 0;
        this.sync = 0.5;
        this.syncSum = 0; this.syncN = 0;
        this.calm = 0.3;
        this.lanternY = this.mid;
        this.lanternV = 0;
        this.timeline = [];
        this.lastTimelineT = -1;
        this.running = true;
        this.paused = false;
        this.ended = false;
        this._generate(this.W / this.speed + 2);
    }

    stop() { this.running = false; }

    setPaused(paused, reason = '') { this.paused = paused; this.pauseReason = reason; }

    setBreath(b) { this.breath = b; }
    setPulse(p) { this.pulse = p; }

    currentPeriod(t) {
        const { startPeriod, goalPeriod, durationSec } = this.cfg;
        const k = smooth(WARMUP_SEC, durationSec * 0.6, t);
        return lerp(startPeriod, goalPeriod, k);
    }

    _generate(untilT) {
        const dt = 1 / 30;
        while (this.genT < untilT) {
            let y;
            if (this.genT < WARMUP_SEC) {
                // Flat centre line, then ease down to "fully out" so the
                // first real movement is an easy, natural inhale.
                y = Math.sin(this.genPhase) * smooth(WARMUP_SEC - 1.5, WARMUP_SEC, this.genT);
            } else {
                this.genPhase += (TAU / this.currentPeriod(this.genT)) * dt;
                y = Math.sin(this.genPhase);
            }
            this.path.push({ t: this.genT, y });
            if (this.genT >= this.nextStarT && this.genT < this.cfg.durationSec - 1) {
                this.stars.push({ t: this.genT, y, taken: false, missed: false, tw: Math.random() * TAU });
                this.nextStarT += STAR_EVERY_SEC;
            }
            this.genT += dt;
        }
        // drop what's far behind
        const keepFrom = this.t - this.lanternX / this.speed - 1;
        while (this.path.length && this.path[0].t < keepFrom) this.path.shift();
        while (this.stars.length && this.stars[0].t < keepFrom) this.stars.shift();
    }

    targetAt(t) {
        const p = this.path;
        if (!p.length) return 0;
        let lo = 0, hi = p.length - 1;
        if (t <= p[0].t) return p[0].y;
        if (t >= p[hi].t) return p[hi].y;
        while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m].t <= t) lo = m; else hi = m; }
        const a = p[lo], b = p[hi];
        return lerp(a.y, b.y, (t - a.t) / (b.t - a.t || 1));
    }

    yToScreen(y) { return this.mid - y * this.amp; }

    // ---- per-frame ------------------------------------------------------
    _frame(now) {
        // Menus only need ~30 fps; leave headroom for camera processing.
        // 30 fps drawing everywhere: smooth enough for a slow, calm game,
        // and it halves the work competing with camera processing.
        if (this._last && now - this._last < 30) {
            this._raf = requestAnimationFrame((t) => this._frame(t));
            return;
        }
        const dt = Math.min(0.05, ((now - (this._last || now)) / 1000));
        this._last = now;
        this.idleT += dt;
        if (this.running && !this.paused && !this.ended) this._update(dt);
        else this._updateIdle(dt);
        this._draw();
        this._raf = requestAnimationFrame((t) => this._frame(t));
    }

    _updateIdle(dt) {
        // Lantern bobs with live breath even on menus so players see the link.
        const targetY = this.yToScreen(clamp(this.breath, -1.2, 1.2));
        this._spring(targetY, dt);
        this._updateParticles(dt);
    }

    _spring(targetY, dt) {
        const k = 64, d = 14;   // follows the breath ~0.2 s behind
        const a = k * (targetY - this.lanternY) - d * this.lanternV;
        this.lanternV += a * dt;
        this.lanternY += this.lanternV * dt;
        if (Math.random() < 0.5) {
            this.particles.push({
                x: this.lanternX + (Math.random() - 0.5) * 6, y: this.lanternY + 18,
                vx: -this.speed * 0.25 - Math.random() * 20, vy: 10 + Math.random() * 20,
                life: 1, r: 1 + Math.random() * 1.6, hue: 35 + Math.random() * 15,
            });
        }
    }

    _updateParticles(dt) {
        for (const p of this.particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt * 0.9; }
        this.particles = this.particles.filter((p) => p.life > 0);
        for (const f of this.floaters) { f.y -= 30 * dt; f.life -= dt; }
        this.floaters = this.floaters.filter((f) => f.life > 0);
    }

    _update(dt) {
        this.t += dt;
        this._generate(this.t + this.W / this.speed + 2);

        const b = clamp(this.breath, -1.2, 1.2);
        this._spring(this.yToScreen(b), dt);
        const lanternNorm = (this.mid - this.lanternY) / this.amp;

        const target = this.targetAt(this.t);
        const closeness = 1 - clamp(Math.abs(lanternNorm - target) / 1.0, 0, 1);
        const a = clamp(dt / 3, 0, 1);
        this.sync += (closeness - this.sync) * a;
        if (this.t > WARMUP_SEC) { this.syncSum += closeness * dt; this.syncN += dt; }

        // Calm = mostly breath sync, plus how far pulse has settled below the
        // player's own starting baseline (never compared to any "normal").
        let pulseCalm = null;
        if (this.pulse != null && this.pulseBaseline != null) {
            pulseCalm = clamp(0.5 + (this.pulseBaseline - this.pulse) / 10, 0, 1);
        }
        const calmTarget = pulseCalm == null ? this.sync : 0.65 * this.sync + 0.35 * pulseCalm;
        this.calm += (calmTarget - this.calm) * clamp(dt / 4, 0, 1);

        // stars
        for (const s of this.stars) {
            if (s.taken || s.missed) continue;
            const dtStar = s.t - this.t;
            if (Math.abs(dtStar) < 0.09 && Math.abs(lanternNorm - s.y) < HIT_TOLERANCE) {
                s.taken = true;
                this.collected++;
                this.streak++;
                this.bestStreak = Math.max(this.bestStreak, this.streak);
                const mult = this.multiplier();
                const pts = 10 * mult;
                this.score += pts;
                this.floaters.push({ x: this.lanternX + 18, y: this.yToScreen(s.y) - 16, text: `+${pts}`, life: 1 });
                for (let i = 0; i < 14; i++) {
                    const ang = Math.random() * TAU, sp = 40 + Math.random() * 90;
                    this.particles.push({
                        x: this.lanternX, y: this.yToScreen(s.y), vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp,
                        life: 0.8, r: 1.2 + Math.random() * 1.5, hue: 48 + Math.random() * 20,
                    });
                }
                this.onStar((s.y + 1) / 2, this.streak);
            } else if (dtStar < -0.09) {
                s.missed = true;
                this.missed++;
                this.streak = 0;
            }
        }
        this._updateParticles(dt);

        if (this.t - this.lastTimelineT >= 0.2) {
            this.lastTimelineT = this.t;
            this.timeline.push({ t: this.t, target, breath: lanternNorm, pulse: this.pulse });
        }

        if (this.t >= this.cfg.durationSec) {
            this.ended = true;
            this.running = false;
            this.onEnd(this.results());
        }
    }

    multiplier() {
        const streakBonus = Math.min(3, Math.floor(this.streak / 6));
        const calmBonus = this.calm > 0.75 ? 1 : 0;
        return 1 + streakBonus + calmBonus;
    }

    results() {
        return {
            score: this.score,
            collected: this.collected,
            total: this.collected + this.missed,
            bestStreak: this.bestStreak,
            syncPct: this.syncN > 0 ? Math.round((this.syncSum / this.syncN) * 100) : 0,
            finalPace: 60 / this.currentPeriod(this.t),
            timeline: this.timeline.slice(),
        };
    }

    // ---- drawing --------------------------------------------------------
    _draw() {
        const { ctx, W, H } = this;
        const tt = this.running || this.ended ? this.t : this.idleT * 0.6;
        ctx.drawImage(this.sky, 0, 0, W, H);

        // twinkling stars
        for (const s of this.bgStars) {
            const a = 0.35 + 0.35 * Math.sin(this.idleT * s.s + s.p);
            ctx.fillStyle = `rgba(255,255,255,${a})`;
            const x = ((s.x * W - tt * this.speed * 0.02) % W + W) % W;
            ctx.fillRect(x, s.y * H, s.r, s.r);
        }

        this._drawAurora(tt);

        // mountains (parallax)
        for (const r of this.ridges) {
            ctx.fillStyle = r.color;
            ctx.beginPath();
            ctx.moveTo(0, H);
            const off = tt * this.speed * r.depth;
            for (let x = 0; x <= W + 8; x += 8) {
                const u = (x + off) / W;
                const y = r.base - r.height * (0.5 + 0.3 * Math.sin(u * 5.1 + r.seed) + 0.15 * Math.sin(u * 13.7 + r.seed * 2) + 0.05 * Math.sin(u * 31 + r.seed));
                ctx.lineTo(x, y * H);
            }
            ctx.lineTo(W, H);
            ctx.closePath();
            ctx.fill();
        }

        // fireflies
        for (const f of this.fireflies) {
            const x = ((f.x * W - tt * this.speed * 0.4) % W + W) % W;
            const y = f.y * H + Math.sin(this.idleT * 1.3 + f.p) * 8;
            const a = 0.25 + 0.25 * Math.sin(this.idleT * 2 + f.p);
            ctx.fillStyle = `rgba(214,255,150,${a})`;
            ctx.beginPath(); ctx.arc(x, y, 1.6, 0, TAU); ctx.fill();
        }

        if (this.running || this.ended) {
            this._drawPath();
            this._drawStars();
        }
        this._drawParticles();
        this._drawLantern();
        this._drawFloaters();
        if (this.running) this._drawHud();
    }

    _drawAurora(tt) {
        const calm = this.running || this.ended ? this.calm : 0.35;
        const a = smooth(0.35, 0.9, calm);
        if (a <= 0.01) return;
        const { ctx, W, H } = this;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const bands = [
            { hue: 150, y: 0.22, amp: 0.05, w: 0.10 },
            { hue: 175, y: 0.30, amp: 0.04, w: 0.08 },
            { hue: 280, y: 0.18, amp: 0.03, w: 0.06 },
        ];
        for (const b of bands) {
            const grd = ctx.createLinearGradient(0, (b.y - b.w) * H, 0, (b.y + b.w) * H);
            grd.addColorStop(0, `hsla(${b.hue},90%,60%,0)`);
            grd.addColorStop(0.5, `hsla(${b.hue},90%,60%,${0.22 * a})`);
            grd.addColorStop(1, `hsla(${b.hue},90%,60%,0)`);
            ctx.fillStyle = grd;
            ctx.beginPath();
            for (let x = 0; x <= W; x += 12) {
                const y = (b.y + b.amp * Math.sin(x / W * 6 + this.idleT * 0.3 + b.hue)) * H;
                if (x === 0) ctx.moveTo(x, y - b.w * H); else ctx.lineTo(x, y - b.w * H);
            }
            for (let x = W; x >= 0; x -= 12) {
                const y = (b.y + b.amp * Math.sin(x / W * 6 + this.idleT * 0.3 + b.hue + 0.6)) * H;
                ctx.lineTo(x, y + b.w * H);
            }
            ctx.closePath();
            ctx.fill();
        }
        ctx.restore();
    }

    _drawPath() {
        const { ctx } = this;
        ctx.save();
        ctx.lineCap = 'round';
        // ahead: dotted guide
        ctx.setLineDash([2, 10]);
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(180,200,255,0.35)';
        ctx.beginPath();
        let first = true;
        for (const p of this.path) {
            const x = this.lanternX + (p.t - this.t) * this.speed;
            if (x < this.lanternX - 2) continue;
            if (x > this.W + 10) break;
            const y = this.yToScreen(p.y);
            if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();

        if (!this.running) return;
        // inhale / exhale cue just ahead of the lantern
        // The signal arrives late, so cue that much earlier: whoever follows the
        // ring gets the lantern onto the path on time. 0.3 s is our own smoothing.
        const lead = 0.3 + this.signalDelay;
        const ahead = this.targetAt(this.t + lead + 0.25) - this.targetAt(this.t + lead - 0.25);
        if (this.t > WARMUP_SEC - 1.5) {
            const label = ahead > 0.02 ? 'breathe in' : ahead < -0.02 ? 'breathe out' : 'hold gently';
            ctx.fillStyle = 'rgba(230,235,255,0.75)';
            ctx.font = '500 15px "Segoe UI", system-ui, sans-serif';
            ctx.textAlign = 'center';
            const ringX = this.lanternX + lead * this.speed;
            const ringY = this.yToScreen(this.targetAt(this.t + lead));
            ctx.fillText(label, Math.max(ringX, this.lanternX + 90), ringY - 34);
            ctx.strokeStyle = 'rgba(255,255,255,0.85)';
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(ringX, ringY, 11, 0, TAU); ctx.stroke();
        } else {
            ctx.fillStyle = 'rgba(230,235,255,0.85)';
            ctx.font = '500 18px "Segoe UI", system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('Settle in… breathe with the white ring', this.W / 2, this.H * 0.12);
        }
    }

    _drawStars() {
        const { ctx } = this;
        for (const s of this.stars) {
            if (s.taken) continue;
            const x = this.lanternX + (s.t - this.t) * this.speed;
            if (x < -20 || x > this.W + 20) continue;
            const y = this.yToScreen(s.y);
            const pulse = 1 + 0.15 * Math.sin(this.idleT * 4 + s.tw);
            const alpha = s.missed ? 0.18 : 1;
            const g = ctx.createRadialGradient(x, y, 0, x, y, 16 * pulse);
            g.addColorStop(0, `rgba(255,240,170,${0.9 * alpha})`);
            g.addColorStop(1, 'rgba(255,240,170,0)');
            ctx.fillStyle = g;
            ctx.beginPath(); ctx.arc(x, y, 16 * pulse, 0, TAU); ctx.fill();
            ctx.fillStyle = `rgba(255,250,220,${alpha})`;
            this._star(x, y, 5.5 * pulse, 2.4 * pulse);
        }
    }

    _star(x, y, R, r) {
        const { ctx } = this;
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
            const rad = i % 2 ? r : R;
            const a = -Math.PI / 2 + i * Math.PI / 5;
            ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
        }
        ctx.closePath();
        ctx.fill();
    }

    _drawParticles() {
        const { ctx } = this;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const p of this.particles) {
            ctx.fillStyle = `hsla(${p.hue},100%,65%,${clamp(p.life, 0, 1) * 0.8})`;
            ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
        }
        ctx.restore();
    }

    _drawLantern() {
        const { ctx } = this;
        const x = this.lanternX, y = this.lanternY;
        const flick = 1 + 0.06 * Math.sin(this.idleT * 17) + 0.04 * Math.sin(this.idleT * 7.3);
        const glowR = 70 * flick * (0.85 + 0.3 * this.calm);
        const g = ctx.createRadialGradient(x, y, 4, x, y, glowR);
        g.addColorStop(0, 'rgba(255,190,90,0.55)');
        g.addColorStop(1, 'rgba(255,150,60,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y, glowR, 0, TAU); ctx.fill();

        const tilt = clamp(this.lanternV / 900, -0.25, 0.25);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-tilt);
        // body
        const bw = 26, bh = 34;
        const body = ctx.createLinearGradient(-bw / 2, 0, bw / 2, 0);
        body.addColorStop(0, '#d9622b');
        body.addColorStop(0.5, '#ffc36b');
        body.addColorStop(1, '#d9622b');
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.moveTo(-bw * 0.35, -bh / 2);
        ctx.quadraticCurveTo(-bw * 0.62, 0, -bw * 0.42, bh / 2);
        ctx.lineTo(bw * 0.42, bh / 2);
        ctx.quadraticCurveTo(bw * 0.62, 0, bw * 0.35, -bh / 2);
        ctx.closePath();
        ctx.fill();
        // ribs
        ctx.strokeStyle = 'rgba(140,50,20,0.35)';
        ctx.lineWidth = 1;
        for (const k of [-0.15, 0.15]) {
            ctx.beginPath(); ctx.moveTo(k * bw, -bh / 2); ctx.quadraticCurveTo(k * bw * 1.6, 0, k * bw * 1.2, bh / 2); ctx.stroke();
        }
        // cap and base
        ctx.fillStyle = '#5a2a14';
        ctx.fillRect(-bw * 0.38, -bh / 2 - 3, bw * 0.76, 4);
        ctx.fillRect(-bw * 0.44, bh / 2 - 1, bw * 0.88, 4);
        // flame
        ctx.fillStyle = `rgba(255,255,220,${0.8 * flick})`;
        ctx.beginPath(); ctx.ellipse(0, bh / 2 - 6, 3, 5 * flick, 0, 0, TAU); ctx.fill();
        ctx.restore();
    }

    _drawFloaters() {
        const { ctx } = this;
        ctx.font = '600 16px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'left';
        for (const f of this.floaters) {
            ctx.fillStyle = `rgba(255,236,170,${clamp(f.life, 0, 1)})`;
            ctx.fillText(f.text, f.x, f.y);
        }
    }

    _drawHud() {
        const { ctx, W, H } = this;
        ctx.save();
        ctx.textAlign = 'left';
        ctx.fillStyle = 'rgba(240,242,255,0.95)';
        ctx.font = '700 28px "Segoe UI", system-ui, sans-serif';
        ctx.fillText(String(this.score), 28, 48);
        ctx.font = '500 13px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = 'rgba(200,205,235,0.8)';
        const m = this.multiplier();
        ctx.fillText(`stars ${this.collected}   streak ${this.streak}${m > 1 ? `   ×${m}` : ''}`, 30, 70);

        // time remaining
        const left = Math.max(0, Math.ceil(this.cfg.durationSec - this.t));
        ctx.textAlign = 'center';
        ctx.font = '600 18px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = 'rgba(240,242,255,0.9)';
        ctx.fillText(`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`, W / 2, 40);
        ctx.font = '500 12px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = 'rgba(200,205,235,0.75)';
        ctx.fillText(`pace ${(60 / this.currentPeriod(this.t)).toFixed(1)} breaths/min`, W / 2, 58);

        // calm meter (bottom centre)
        const mw = Math.min(320, W * 0.4), mx = (W - mw) / 2, my = H - 34;
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        this._roundRect(mx, my, mw, 8, 4); ctx.fill();
        const grd = ctx.createLinearGradient(mx, 0, mx + mw, 0);
        grd.addColorStop(0, '#6b7cff'); grd.addColorStop(1, '#5cf2c2');
        ctx.fillStyle = grd;
        this._roundRect(mx, my, Math.max(8, mw * clamp(this.calm, 0, 1)), 8, 4); ctx.fill();
        ctx.fillStyle = 'rgba(220,225,250,0.8)';
        ctx.fillText('calm', W / 2, my - 8);

        // breath gauge (left edge): your breath vs the path
        const gx = 30, gTop = this.yToScreen(1.15), gBot = this.yToScreen(-1.15);
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        this._roundRect(gx - 4, gTop, 8, gBot - gTop, 4); ctx.fill();
        ctx.fillStyle = 'rgba(180,200,255,0.8)';
        ctx.beginPath(); ctx.arc(gx, this.yToScreen(this.targetAt(this.t)), 5, 0, TAU); ctx.fill();
        ctx.fillStyle = '#ffc36b';
        ctx.beginPath(); ctx.arc(gx, this.lanternY, 4, 0, TAU); ctx.fill();

        if (this.hint && !this.paused) {
            ctx.font = '500 13px "Segoe UI", system-ui, sans-serif';
            ctx.fillStyle = 'rgba(255,209,102,0.9)';
            ctx.fillText(this.hint, W / 2, my - 30);
        }

        if (this.paused) {
            ctx.fillStyle = 'rgba(6,8,24,0.55)';
            ctx.fillRect(0, 0, W, H);
            ctx.fillStyle = '#fff';
            ctx.font = '600 24px "Segoe UI", system-ui, sans-serif';
            ctx.fillText('The lantern is waiting for you', W / 2, H / 2 - 10);
            ctx.font = '400 16px "Segoe UI", system-ui, sans-serif';
            ctx.fillStyle = 'rgba(220,225,250,0.9)';
            ctx.fillText(this.pauseReason || 'Paused', W / 2, H / 2 + 20);
        }
        ctx.restore();
    }

    _roundRect(x, y, w, h, r) {
        const { ctx } = this;
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }
}

module.exports = { LanternGame };
