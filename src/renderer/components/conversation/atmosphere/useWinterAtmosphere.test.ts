import { expect, test } from 'vitest';

import {
  computeFrostTargetFromSnow,
  FROST_ONSET_RATIO,
  getWinterFrostLevel,
  isSnowMeltingKey,
  KEYSTROKE_MELT_FRACTION,
  setWinterFrostLevel,
  subscribeWinterFrostLevel,
} from './useWinterAtmosphere';

test('frost stays at zero until snowdrift thickens past onset threshold, then blooms smoothly', () => {
  expect(computeFrostTargetFromSnow(0)).toBe(0);
  expect(computeFrostTargetFromSnow(FROST_ONSET_RATIO)).toBe(0);

  const mid = computeFrostTargetFromSnow((FROST_ONSET_RATIO + 1) / 2);
  expect(mid).toBeCloseTo(0.5, 5);

  const deep = computeFrostTargetFromSnow(0.9);
  expect(deep).toBeGreaterThan(mid);
  expect(deep).toBeLessThan(1);

  expect(computeFrostTargetFromSnow(1)).toBe(1);
  expect(computeFrostTargetFromSnow(1.4)).toBe(1);
});

test('only typing keys melt snow progressively over roughly 5-10 keystrokes', () => {
  expect(isSnowMeltingKey('a')).toBe(true);
  expect(isSnowMeltingKey('Process')).toBe(true);
  expect(isSnowMeltingKey('Backspace')).toBe(true);
  expect(isSnowMeltingKey('Shift')).toBe(false);
  expect(isSnowMeltingKey('Meta')).toBe(false);
  expect(isSnowMeltingKey('ArrowLeft')).toBe(false);
  expect(isSnowMeltingKey('F12')).toBe(false);

  const keysToClearFullDrift = Math.ceil(1 / KEYSTROKE_MELT_FRACTION);
  expect(keysToClearFullDrift).toBeGreaterThanOrEqual(5);
  expect(keysToClearFullDrift).toBeLessThanOrEqual(10);
});

test('frost level store notifies subscribers and resets cleanly to zero', () => {
  const seen: number[] = [];
  const unsubscribe = subscribeWinterFrostLevel(level => seen.push(level));
  try {
    setWinterFrostLevel(0);
    setWinterFrostLevel(0.65);
    expect(getWinterFrostLevel()).toBe(0.65);
    setWinterFrostLevel(0);
    expect(getWinterFrostLevel()).toBe(0);
    expect(seen).toEqual([0.65, 0]);
  } finally {
    unsubscribe();
    setWinterFrostLevel(0);
  }
});
