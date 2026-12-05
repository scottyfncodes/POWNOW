import { describe, expect, it } from 'vitest';
import { DEFAULT_WEIGHTS } from '@/config/weights';
import { ORIGINS } from '@/data/origins';
import type { Origin } from '@/domain/mountain';
import { recommend } from '@/engine/plan';
import { MOUNTAINS } from '@/data/mountains';
import { createDemoRegistry } from '@/providers/demo';
import { at } from '@/domain/time';
import { engineConfig, localClock, snapshotRecommendations } from './recommendationSnapshot';

/**
 * The recommendation snapshot is the engine's own answer, kept: the same
 * ranking `recommend()` gives the app, with each contender's factors, and
 * nothing from an upstream feed but its status.
 */
const NOW = Date.parse('2026-12-05T11:35:00Z');
const denver = ORIGINS.find((origin) => origin.id === 'denver')!;
const reno = ORIGINS.find((origin) => origin.id === 'reno')!;

describe('recommendation snapshots', () => {
  it('reads the clock where the city is', () => {
    expect(localClock(NOW, 'America/Denver')).toEqual({ today: '2026-12-05', now: at(4, 35) });
    expect(localClock(NOW, 'America/Los_Angeles')).toEqual({ today: '2026-12-05', now: at(3, 35) });
    expect(localClock(Date.parse('2026-12-06T06:30:00Z'), 'America/Denver')).toEqual({ today: '2026-12-05', now: at(23, 30) });
  });

  it('keeps the ranking recommend() gives the app, in order, with every factor', async () => {
    const registry = createDemoRegistry();
    const { rows, failures, config } = await snapshotRecommendations({ apiBaseUrl: '', nowMs: NOW, origins: [denver, reno], horizons: [0, 1], registry });
    expect(failures).toEqual([]);
    expect(rows.map((row) => [row.originId, row.targetDate, row.horizonDays, row.plannedFromMinute, row.timeZone])).toEqual([
      ['denver', '2026-12-05', 0, at(4, 35), 'America/Denver'],
      ['denver', '2026-12-06', 1, at(6, 0), 'America/Denver'],
      ['reno', '2026-12-05', 0, at(3, 35), 'America/Los_Angeles'],
      ['reno', '2026-12-06', 1, at(6, 0), 'America/Los_Angeles'],
    ]);

    const direct = await recommend(createDemoRegistry(), { mountains: MOUNTAINS, origin: denver, date: '2026-12-06', today: '2026-12-05', now: at(6, 0) });
    const row = rows[1]!;
    expect(row.contenders.map((c) => c.mountainId)).toEqual(direct.all.map((plan) => plan.mountain.id));
    expect(row.contenders.map((c) => c.rank)).toEqual(direct.all.map((_, index) => index + 1));
    expect(row.summary).toMatchObject({ bestMountainId: direct.best.mountain.id, contenders: direct.all.length });
    const top = row.contenders[0]!;
    expect(top.score).toBe(direct.best.score.score);
    expect(Object.keys(top.factors).sort()).toEqual(Object.keys(DEFAULT_WEIGHTS.factors).sort());
    expect(top.feeds.Weather).toMatchObject({ status: expect.any(String), provider: expect.any(String) });
    expect(config).toEqual(engineConfig());
    expect(config.preferences).not.toHaveProperty('originId');
  });

  it('keeps POW NOW’s numbers and feed statuses, never a feed’s own text', async () => {
    const { rows } = await snapshotRecommendations({ apiBaseUrl: '', nowMs: NOW, origins: [denver], horizons: [1], registry: createDemoRegistry() });
    // Exactly these fields: no headline, verdict, reasons, factor notes, risk text, road report or lift names.
    for (const contender of rows[0]!.contenders) {
      expect(Object.keys(contender).sort()).toEqual(
        [
          'confidence', 'departure', 'factors', 'feeds', 'freshSnowIn', 'imputed', 'mountainId', 'noCallCause', 'operationalState',
          'penalties', 'prime', 'rank', 'raw', 'return', 'risks', 'score', 'snowState', 'stationSnowDepthIn', 'timingIssue',
          'travelBasis', 'uncappedRaw',
        ].sort(),
      );
      for (const risk of contender.risks) expect(Object.keys(risk).sort()).toEqual(['key', 'severity', 'source']);
      for (const feed of Object.values(contender.feeds)) expect(Object.keys(feed).sort()).toEqual(['fetchedAt', 'provider', 'status']);
    }
  });

  it('a city that cannot be ranked is a failure on the record, and the rest are still kept', async () => {
    const nowhere = { id: 'nowhere', name: 'Nowhere', shortName: 'Nowhere', state: 'CO', coordinates: null } as unknown as Origin;
    const { rows, failures } = await snapshotRecommendations({ apiBaseUrl: '', nowMs: NOW, origins: [nowhere, denver], horizons: [1], registry: createDemoRegistry() });
    expect(rows.map((row) => row.originId)).toEqual(['denver']);
    expect(failures).toEqual([{ originId: 'nowhere', horizonDays: 1, targetDate: null, error: expect.any(String) }]);
  });
});
