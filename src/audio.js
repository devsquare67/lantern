// audio.js — a soft ambient pad that "breathes" with the lantern, plus
// pentatonic chimes for collected stars. Pure Web Audio, no assets.

'use strict';

const PENTA = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21];

class SoundScape {
    constructor() {
        this.ctx = null;
        this.muted = false;
    }

    init() {
        if (this.ctx) return;
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        const ctx = new AC();
        this.ctx = ctx;
        this.master = ctx.createGain();
        this.master.gain.value = 0.0;
        this.master.connect(ctx.destination);

        this.filter = ctx.createBiquadFilter();
        this.filter.type = 'lowpass';
        this.filter.frequency.value = 400;
        this.filter.Q.value = 0.7;
        this.filter.connect(this.master);

        this.pad = [];
        for (const [freq, det] of [[110, -6], [164.81, 4], [220, 7]]) {
            const o = ctx.createOscillator();
            o.type = 'sawtooth';
            o.frequency.value = freq;
            o.detune.value = det;
            const g = ctx.createGain();
            g.gain.value = 0.05;
            o.connect(g).connect(this.filter);
            o.start();
            this.pad.push(o);
        }
        this.chimeBus = ctx.createGain();
        this.chimeBus.gain.value = 0.22;
        this.chimeBus.connect(ctx.destination);
    }

    setActive(on) {
        if (!this.ctx) return;
        const t = this.ctx.currentTime;
        this.master.gain.cancelScheduledValues(t);
        this.master.gain.linearRampToValueAtTime(on && !this.muted ? 0.5 : 0, t + 1.2);
    }

    // b in [-1, 1]: the pad opens up as you breathe in.
    setBreath(b) {
        if (!this.ctx) return;
        const f = 260 + (Math.max(-1, Math.min(1, b)) + 1) * 520;
        this.filter.frequency.setTargetAtTime(f, this.ctx.currentTime, 0.25);
    }

    chime(height01, streak = 0) {
        if (!this.ctx || this.muted) return;
        const ctx = this.ctx;
        const idx = Math.max(0, Math.min(PENTA.length - 1, Math.round(height01 * (PENTA.length - 1))));
        const freq = 523.25 * Math.pow(2, PENTA[idx] / 12);
        const t = ctx.currentTime;
        const o = ctx.createOscillator();
        o.type = 'triangle';
        o.frequency.value = freq;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.35 + Math.min(streak, 10) * 0.02, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
        o.connect(g).connect(this.chimeBus);
        o.start(t);
        o.stop(t + 1.2);
    }

    toggleMute() {
        this.muted = !this.muted;
        this.setActive(!this.muted);
        return this.muted;
    }
}

module.exports = { SoundScape };
