import { describe, expect, it } from 'vitest';
import { PPQ, barTicks, secondsToTicks, stepTicks, ticksToSeconds } from './ticks';
import { clamp, gridTicks, moveNote, resizeNote, snapDown, snapNearest } from './snap';

describe('ticks', () => {
  it('has the documented constants', () => {
    expect(PPQ).toBe(480);
    expect(barTicks).toBe(1920);
    expect(stepTicks).toBe(120);
  });

  it('converts at 120 BPM (one beat = 0.5 s)', () => {
    expect(ticksToSeconds(480, 120)).toBe(0.5);
    expect(secondsToTicks(0.5, 120)).toBe(480);
    expect(ticksToSeconds(barTicks, 60)).toBe(4);
  });
});

describe('snap', () => {
  it('maps grid divisions to ticks', () => {
    expect(gridTicks('1/4')).toBe(480);
    expect(gridTicks('1/8')).toBe(240);
    expect(gridTicks('1/16')).toBe(120);
  });

  it('snapDown goes to the line at or before; snapNearest rounds', () => {
    expect(snapDown(239, 120)).toBe(120);
    expect(snapDown(240, 120)).toBe(240);
    expect(snapNearest(179, 120)).toBe(120);
    expect(snapNearest(181, 120)).toBe(240);
  });

  it('clamp limits to the range', () => {
    expect(clamp(-5, 0, 127)).toBe(0);
    expect(clamp(200, 0, 127)).toBe(127);
    expect(clamp(60, 0, 127)).toBe(60);
  });

  it('moveNote snaps start and clamps start and pitch', () => {
    expect(moveNote({ startTick: 0, pitch: 60 }, 130, 2, 120)).toEqual({ startTick: 120, pitch: 58 });
    expect(moveNote({ startTick: 120, pitch: 1 }, -1000, -200, 120)).toEqual({ startTick: 0, pitch: 127 });
    expect(moveNote({ startTick: 120, pitch: 1 }, 0, 5, 120).pitch).toBe(0);
  });

  it('resizeNote gives a whole multiple of the grid, minimum one division', () => {
    expect(resizeNote({ durationTick: 120 }, 130, 120)).toEqual({ durationTick: 240 });
    expect(resizeNote({ durationTick: 240 }, -1000, 120)).toEqual({ durationTick: 120 });
  });
});
