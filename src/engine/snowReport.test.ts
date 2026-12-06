import { describe, expect, it } from 'vitest';
import type { SnowHistory } from '@/domain/conditions';
import { ok, unavailable } from '@/domain/provenance';
import { PROVENANCE, testMountain, testSnowpack } from '@/test/fixtures';
import { formatSnow, rankSnow, snowLevel, snowRow } from './snowReport';

const alpha = testMountain({ id: 'alpha', name: 'Alpha' });
const bravo = testMountain({ id: 'bravo', name: 'Bravo' });
const charlie = testMountain({ id: 'charlie', name: 'Charlie' });

const history = (recent: SnowHistory['recent'], futureTotalIn = 4): SnowHistory => ({
  past: [],
  pastTotalIn: 0,
  future: [],
  futureTotalIn,
  recent,
});

const outlooks = {
  alpha: ok(history({ last24hIn: 3.1, nowInPerHour: 0.4, next6hIn: 1.8 }, 9), PROVENANCE),
  bravo: ok(history({ last24hIn: 6.2, nowInPerHour: 0, next6hIn: 0 }, 2), PROVENANCE),
  charlie: unavailable<SnowHistory>('open-meteo', 'Request timed out.'),
};

describe('Fallen: where the snow fell', () => {
  it('uses the station where one measured it, and keeps the model as the second number', () => {
    const stations = { alpha: ok(testSnowpack({ depthChange24hIn: 7, stationName: 'Hoosier Pass', distanceMiles: 4.2 }), PROVENANCE) };
    const row = snowRow('fallen', alpha, outlooks, stations);
    expect(row).toMatchObject({ value: 7, kind: 'measured', detail: 'Model 3.1"', station: { name: 'Hoosier Pass', distanceMiles: 4.2 } });
  });

  it('falls back to the model where there is no station reading, and says so', () => {
    const row = snowRow('fallen', bravo, outlooks, { bravo: unavailable('snotel', 'Too old.') });
    expect(row).toMatchObject({ value: 6.2, kind: 'modeled', station: null });
  });

  it('never reads a saved station reading as the last 24 hours: the model answers until NRCS is back', () => {
    const stations = { alpha: ok(testSnowpack({ depthChange24hIn: 7, stale: true }), PROVENANCE) };
    expect(snowRow('fallen', alpha, outlooks, stations)).toMatchObject({ value: 3.1, kind: 'modeled', station: null });
  });

  it('reads a settling pack as no new snow, not negative snow', () => {
    const stations = { alpha: ok(testSnowpack({ depthChange24hIn: -2 }), PROVENANCE) };
    expect(snowRow('fallen', alpha, outlooks, stations).value).toBe(0);
  });

  it('has no number, and a reason, when nothing covers the mountain', () => {
    const row = snowRow('fallen', charlie, outlooks, {});
    expect(row.value).toBeNull();
    expect(row.missing).toMatch(/no snowfall reading/i);
  });
});

describe('Falling and Coming', () => {
  it('ranks falling by the hour in progress and words the next six hours', () => {
    expect(snowRow('falling', alpha, outlooks, null)).toMatchObject({ value: 0.4, kind: 'modeled', detail: '1.8" in the next 6 hours' });
    expect(snowRow('falling', bravo, outlooks, null).detail).toBe('Nothing in the next 6 hours');
  });

  it('ranks coming by the five-day forecast total', () => {
    expect(snowRow('coming', alpha, outlooks, null)).toMatchObject({ value: 9, kind: 'forecast' });
  });
});

describe('rankSnow', () => {
  it('puts the most first and the unknown last, never guessed into the order', () => {
    const rows = [alpha, bravo, charlie].map((mountain) => snowRow('fallen', mountain, outlooks, null));
    expect(rankSnow(rows).map((row) => row.mountain.id)).toEqual(['bravo', 'alpha', 'charlie']);
  });

  it('breaks a tie of nothing-falling-now by what starts in the next six hours', () => {
    const quiet = {
      alpha: ok(history({ last24hIn: 0, nowInPerHour: 0, next6hIn: 0.4 }), PROVENANCE),
      bravo: ok(history({ last24hIn: 0, nowInPerHour: 0, next6hIn: 2.1 }), PROVENANCE),
    };
    const rows = [alpha, bravo].map((mountain) => snowRow('falling', mountain, quiet, null));
    expect(rankSnow(rows).map((row) => row.mountain.id)).toEqual(['bravo', 'alpha']);
  });
});

describe('snowLevel and formatSnow', () => {
  it('buckets amounts so colour means more snow, and zero means none', () => {
    expect(snowLevel('fallen', 0)).toBe(0);
    expect(snowLevel('fallen', null)).toBe(0);
    expect(snowLevel('fallen', 1)).toBe(1);
    expect(snowLevel('fallen', 5)).toBe(2);
    expect(snowLevel('fallen', 10)).toBe(3);
    expect(snowLevel('falling', 1.2)).toBe(3);
  });

  it('writes inches, and a rate while falling', () => {
    expect(formatSnow('fallen', 6.24)).toBe('6.2"');
    expect(formatSnow('coming', 14.4)).toBe('14"');
    expect(formatSnow('falling', 0.42)).toBe('0.4"/hr');
  });
});
