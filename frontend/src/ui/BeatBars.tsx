// BeatBars: a decorative audio-spectrum picture. Many thin bars mirrored around a centre line, a few
// clusters that spike and fade, a red -> orange -> yellow glow, and faint star specks.
// It is canvas 2D drawn imperatively with requestAnimationFrame. There is no React state for frames.
// The parent drives it through the ref: pulse() to kick it, setFloor() to set the resting level.
// The loop stops when the tab is hidden, when unmounted, and when nothing is moving (floor 0, energy ~0).
// With prefers-reduced-motion it draws one calm frame and never animates.
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { BEAT_COLOURS } from './theme';
import './beatBars.css';

export interface BeatBarsHandle {
  /** Add energy (0..1, capped at 1) and start a number of random spike clusters. */
  pulse(amount: number, spikes?: number): void;
  /** The level energy settles to (0..1). 0 lets the loop stop; above 0 keeps a quiet shimmer. */
  setFloor(level: number): void;
}

export interface BeatBarsProps {
  className?: string;
  /** Starting resting level. Default 0 (the loop sleeps until the first pulse). */
  floor?: number;
  /** How fast energy falls back to the floor, per second. Default 2.2. */
  decay?: number;
  /** Scales the maximum bar height (default 1). */
  heightScale?: number;
  /** 0..1. Calms the bars near the horizontal centre (energy, noise and spikes). Default 0. */
  centreCalm?: number;
}

const MAX_DPR = 2;
/** Frame gap while only the quiet shimmer is moving (about 30 fps). */
const IDLE_FRAME_MS = 32;
const STAR_COUNT = 42;

/** Small seeded random numbers, so the stars and bar phases look the same every time. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** '#rrggbb' to 'rgba(r, g, b, a)'. Used only at setup time. */
function withAlpha(hex: string, alpha: number): string {
  const v = parseInt(hex.slice(1), 16);
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${alpha})`;
}

interface Star {
  x: number;
  y: number;
  size: number;
  alpha: number;
}

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const BeatBars = forwardRef<BeatBarsHandle, BeatBarsProps>(function BeatBars(
  { className, floor = 0, decay = 2.2, heightScale = 1, centreCalm = 0 },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const apiRef = useRef<BeatBarsHandle | null>(null);
  const initial = useRef({ floor, decay, heightScale: clamp(heightScale, 0.05, 1), centreCalm: clamp(centreCalm, 0, 1) });

  useImperativeHandle(
    ref,
    () => ({
      pulse: (amount, spikes) => apiRef.current?.pulse(amount, spikes),
      setFloor: (level) => apiRef.current?.setFloor(level),
    }),
    [],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d') ?? null;
    if (!canvas || !ctx) return;

    const still = reducedMotion();
    let floorLevel = clamp(initial.current.floor, 0, 1);
    const decayRate = initial.current.decay;
    let energy = floorLevel;
    let handle: number | null = null;
    let lastTime: number | null = null;
    let lastDraw = 0;
    let clock = 0;

    // Per-bar data, rebuilt when the width changes.
    let n = 0;
    let w = 0;
    let h = 0;
    let cur = new Float32Array(0);
    let spikes = new Float32Array(0);
    let calmFactor = new Float32Array(0); // per bar: 1 at the sides, dips toward the centre with centreCalm
    let maxH = 0;
    let phase: Float32Array = new Float32Array(0); // 4 numbers per bar: phase 1, phase 2, speed 1, speed 2
    let stars: Star[] = [];
    let gradUp: CanvasGradient | null = null;
    let gradDown: CanvasGradient | null = null;
    let gradTint: CanvasGradient | null = null; // horizontal: warm at the sides, light then whitish in the middle

    function addSpike(centre: number, width: number, amp: number): void {
      const reach = Math.ceil(width * 3);
      for (let j = Math.max(0, Math.floor(centre) - reach); j <= Math.min(n - 1, Math.ceil(centre) + reach); j++) {
        const g = Math.exp(-(((j - centre) / width) ** 2));
        spikes[j] = Math.max(spikes[j] ?? 0, amp * g);
      }
    }
    const randomSpike = () => addSpike(Math.random() * n, 1.5 + Math.random() * 3.5, 0.55 + Math.random() * 0.45);

    function setup(): void {
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      w = canvas!.clientWidth || 300;
      h = canvas!.clientHeight || 150;
      canvas!.width = Math.max(1, Math.round(w * dpr));
      canvas!.height = Math.max(1, Math.round(h * dpr));
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = clamp(Math.round(w / 6), 60, 200);
      if (count !== n) {
        n = count;
        const rand = seeded(1234);
        cur = new Float32Array(n);
        spikes = new Float32Array(n);
        phase = new Float32Array(n * 4);
        for (let i = 0; i < n; i++) {
          phase[i * 4] = rand() * 6.28;
          phase[i * 4 + 1] = rand() * 6.28;
          phase[i * 4 + 2] = 1.2 + rand() * 2.4;
          phase[i * 4 + 3] = 0.5 + rand() * 1.5;
        }
      }
      calmFactor = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x01 = n > 1 ? i / (n - 1) : 0.5;
        calmFactor[i] = 1 - initial.current.centreCalm * Math.exp(-(((x01 - 0.5) / 0.18) ** 2));
      }
      const rand = seeded(99);
      stars = Array.from({ length: STAR_COUNT }, () => ({
        x: rand() * w,
        y: rand() * h,
        size: rand() < 0.15 ? 2 : 1,
        alpha: 0.12 + rand() * 0.28,
      }));
      const cy = h / 2;
      maxH = h * 0.46 * initial.current.heightScale;
      const stops = [
        [0, BEAT_COLOURS.red],
        [0.35, BEAT_COLOURS.accent],
        [0.7, BEAT_COLOURS.orange],
        [1, BEAT_COLOURS.yellow],
      ] as const;
      gradUp = ctx!.createLinearGradient(0, cy, 0, cy - maxH);
      gradDown = ctx!.createLinearGradient(0, cy, 0, cy + maxH);
      for (const [at, colour] of stops) {
        gradUp.addColorStop(at, colour);
        gradDown.addColorStop(at, colour);
      }
      gradTint = ctx!.createLinearGradient(0, 0, w, 0);
      const tint = [
        [0, withAlpha(BEAT_COLOURS.light, 0)],
        [0.25, withAlpha(BEAT_COLOURS.light, 0.3)],
        [0.5, withAlpha(BEAT_COLOURS.white, 0.92)],
        [0.75, withAlpha(BEAT_COLOURS.light, 0.3)],
        [1, withAlpha(BEAT_COLOURS.light, 0)],
      ] as const;
      for (const [at, colour] of tint) gradTint.addColorStop(at, colour);
    }

    /** Move the bars toward their targets. dt is in seconds. */
    function step(dt: number, time: number): void {
      const fall = Math.exp(-dt * 3.5);
      const rise = 1 - Math.exp(-dt * 18);
      const settle = 1 - Math.exp(-dt * 7);
      energy += (floorLevel - energy) * (1 - Math.exp(-dt * decayRate));
      for (let i = 0; i < n; i++) {
        const x01 = n > 1 ? i / (n - 1) : 0.5;
        const env = 0.3 + 0.7 * Math.exp(-(((x01 - 0.5) / 0.38) ** 2));
        const noise =
          0.5 +
          0.5 *
            Math.sin(time * (phase[i * 4 + 2] ?? 1) + (phase[i * 4] ?? 0)) *
            Math.sin(time * (phase[i * 4 + 3] ?? 1) + (phase[i * 4 + 1] ?? 0));
        const spike = (spikes[i] ?? 0) * fall;
        spikes[i] = spike;
        const target = Math.min(1, env * (0.04 * Math.min(1, energy * 20) + 0.7 * energy) * (0.25 + 0.75 * noise) + spike) * (calmFactor[i] ?? 1);
        const now = cur[i] ?? 0;
        cur[i] = now + (target - now) * (target > now ? rise : settle);
      }
    }

    function draw(): void {
      const c = ctx!;
      c.clearRect(0, 0, w, h);
      const cy = h / 2;
      const slot = w / n;
      const barW = Math.max(1, slot * 0.55);

      c.globalCompositeOperation = 'source-over';
      c.fillStyle = BEAT_COLOURS.star;
      for (const s of stars) {
        c.globalAlpha = s.alpha;
        c.fillRect(s.x, s.y, s.size, s.size);
      }
      c.fillStyle = BEAT_COLOURS.red;
      c.globalAlpha = 0.45;
      c.fillRect(0, cy - 0.5, w, 1);

      // Glow pass: wide, faint bars added on top of each other. Core pass: the crisp bars.
      for (const pass of [0, 1] as const) {
        const glow = pass === 0;
        c.globalCompositeOperation = glow ? 'lighter' : 'source-over';
        c.globalAlpha = glow ? 0.16 : 0.95;
        const width = glow ? barW * 3 : barW;
        for (const up of [true, false]) {
          c.fillStyle = (up ? gradUp : gradDown) ?? BEAT_COLOURS.accent;
          c.beginPath();
          for (let i = 0; i < n; i++) {
            const bh = Math.max(1, (cur[i] ?? 0) * maxH) + (glow ? 2 : 0);
            const x = i * slot + (slot - width) / 2;
            c.rect(x, up ? cy - bh : cy, width, bh);
          }
          c.fill();
        }
      }
      // Colour shift: tint what is already drawn (source-atop) toward light orange / white in the middle.
      if (gradTint) {
        c.globalCompositeOperation = 'source-atop';
        c.globalAlpha = 1;
        c.fillStyle = gradTint;
        c.fillRect(0, 0, w, h);
      }
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
    }

    const spikeLeft = () => spikes.some((v) => v > 0.01);
    const settling = () => cur.some((v) => v > 0.02);
    /** Does the picture still need new frames? */
    const busy = () => floorLevel > 0.001 || energy > 0.01 || spikeLeft() || settling();
    const calm = () => energy - floorLevel < 0.02 && !spikeLeft();

    function frame(now: number): void {
      handle = null;
      if (document.visibilityState === 'hidden') return;
      if (calm() && lastDraw && now - lastDraw < IDLE_FRAME_MS) {
        handle = requestAnimationFrame(frame);
        return;
      }
      const dt = lastTime === null ? 1 / 60 : clamp((now - lastTime) / 1000, 0, 0.05);
      lastTime = now;
      lastDraw = now;
      clock += dt;
      step(dt, clock);
      draw();
      if (busy()) handle = requestAnimationFrame(frame);
      else lastTime = null;
    }

    function wake(): void {
      if (still || handle !== null || document.visibilityState === 'hidden') return;
      handle = requestAnimationFrame(frame);
    }

    function sleep(): void {
      if (handle !== null) cancelAnimationFrame(handle);
      handle = null;
      lastTime = null;
    }

    function drawStill(): void {
      energy = 0.22;
      spikes.fill(0);
      addSpike(n * 0.3, 2.5, 0.6);
      addSpike(n * 0.62, 3, 0.8);
      addSpike(n * 0.82, 2, 0.45);
      step(1, 1.5); // a long step, so the bars land on their targets in one go
      draw();
    }

    setup();
    if (still) drawStill();
    else if (busy()) wake();
    else draw(); // nothing is moving yet: one frame of stars and the centre line

    const onVisibility = () => (document.visibilityState === 'hidden' ? sleep() : busy() && wake());
    document.addEventListener('visibilitychange', onVisibility);

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null;
    function onResize(): void {
      setup();
      if (still) drawStill();
      else if (handle === null) draw();
    }
    observer?.observe(canvas);

    apiRef.current = {
      pulse(amount, count = 0) {
        if (still) return;
        energy = clamp(energy + amount, 0, 1);
        for (let k = 0; k < count; k++) randomSpike();
        wake();
      },
      setFloor(level) {
        floorLevel = clamp(level, 0, 1);
        if (!still) wake();
      },
    };

    return () => {
      apiRef.current = null;
      sleep();
      document.removeEventListener('visibilitychange', onVisibility);
      observer?.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className={className ? `beat-bars ${className}` : 'beat-bars'} aria-hidden="true" />;
});
