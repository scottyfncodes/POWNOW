import { describe, expect, it, vi } from 'vitest';
import {
  createSnotelService,
  DATA_TIMEOUT_MS,
  LAST_GOOD_LIMIT_MS,
  META_STALE_LIMIT_MS,
  META_TTL_MS,
  SnotelUpstreamError,
} from '../../server/snotel.mjs';

/**
 * The shared SNOTEL service. Production answered "502 This operation was
 * aborted" for every station when NRCS was slow: a hung metadata request
 * threw away readings that had arrived, nothing was kept to fall back on, and
 * nothing was logged. These tests pin each of those down with a fake AWDB.
 */

const T0 = Date.parse('2026-12-05T08:52:00Z');
const STATIONS = [
  { stationTriplet: '1:CO:SNTL', name: 'Alpha', elevation: 10000, latitude: 39.6, longitude: -106.4 },
  { stationTriplet: '2:UT:SNTL', name: 'Bravo', elevation: 9000, latitude: 40.6, longitude: -111.6 },
];

const depthSeries = (triplet: string, depths: (number | null)[]) => ({
  stationTriplet: triplet,
  data: [
    {
      stationElement: { elementCode: 'SNWD' },
      values: depths.map((value, i) => ({ date: `2026-12-${String(1 + i).padStart(2, '0')}`, value, qcFlag: 'V', qaFlag: 'P' })),
    },
  ],
});

type Behaviour = 'ok' | 'hang' | 'error';

/** A fake AWDB whose data and metadata requests can each answer, hang until aborted, or fail. */
function fakeAwdb() {
  const state = { data: 'ok' as Behaviour, meta: 'ok' as Behaviour, calls: [] as string[] };
  const answer = (behaviour: Behaviour, body: unknown, signal: AbortSignal) => {
    if (behaviour === 'error') return Promise.resolve(new Response('{}', { status: 503 }));
    if (behaviour === 'hang')
      return new Promise<Response>((_, reject) =>
        signal.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError'))),
      );
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  };
  const fetchImpl = vi.fn((url: string, init: { signal: AbortSignal }) => {
    state.calls.push(url);
    if (url.includes('/data?')) {
      // Out of order on purpose: matching is by triplet, not position.
      return answer(state.data, [depthSeries('2:UT:SNTL', [60, 66]), depthSeries('1:CO:SNTL', [40, 41])], init.signal);
    }
    return answer(state.meta, STATIONS, init.signal);
  });
  return { state, fetchImpl };
}

function setup() {
  const clock = { now: T0 };
  const awdb = fakeAwdb();
  const log = { warn: vi.fn() };
  const service = createSnotelService({ fetchImpl: awdb.fetchImpl, log, now: () => clock.now });
  return { clock, awdb, log, service };
}

describe('SNOTEL service: many stations in one request, never mixed up', () => {
  it('asks AWDB once for data and once for metadata, and gives each station its own readings', async () => {
    const { awdb, service } = setup();
    const { readings, stale } = await service.readings(['1:CO:SNTL', '2:UT:SNTL', '3:NM:SNTL'], 8);
    expect(stale).toBe(false);
    expect(awdb.fetchImpl).toHaveBeenCalledTimes(2);
    expect(awdb.state.calls[0]).toContain('stationTriplets=1%3ACO%3ASNTL,2%3AUT%3ASNTL,3%3ANM%3ASNTL');
    expect(readings['1:CO:SNTL']).toMatchObject({ stationName: 'Alpha', series: [{ snowDepthIn: 40 }, { snowDepthIn: 41 }] });
    expect(readings['2:UT:SNTL']).toMatchObject({ stationName: 'Bravo', series: [{ snowDepthIn: 60 }, { snowDepthIn: 66 }] });
    // AWDB sent nothing for the third: null, never another station's numbers.
    expect(readings['3:NM:SNTL']).toBeNull();
    expect(readings['1:CO:SNTL']!.sourceTimestamp).toBe(new Date(T0).toISOString());
  });

  it('keeps station metadata for a day instead of asking every time', async () => {
    const { awdb, clock, service } = setup();
    await service.readings(['1:CO:SNTL'], 8);
    clock.now += META_TTL_MS - 60_000;
    await service.readings(['1:CO:SNTL'], 9);
    expect(awdb.state.calls.filter((url) => url.includes('/stations?'))).toHaveLength(1);
    clock.now += 120_000;
    await service.readings(['1:CO:SNTL'], 10);
    expect(awdb.state.calls.filter((url) => url.includes('/stations?'))).toHaveLength(2);
  });
});

describe('SNOTEL service: a slow or failing NRCS', () => {
  it('a hung metadata request no longer throws away readings, once the station is known', async () => {
    vi.useFakeTimers();
    try {
      const { awdb, clock, log, service } = setup();
      await service.readings(['1:CO:SNTL'], 8);
      clock.now += META_TTL_MS + 1;
      awdb.state.meta = 'hang';
      const pending = service.readings(['1:CO:SNTL'], 9);
      await vi.advanceTimersByTimeAsync(DATA_TIMEOUT_MS);
      const { readings, stale } = await pending;
      expect(stale).toBe(false);
      expect(readings['1:CO:SNTL']).toMatchObject({ stationName: 'Alpha' });
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('metadata request failed: kind=timeout'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('never shows a reading under a name nobody confirmed: no metadata ever means no reading', async () => {
    const { awdb, service } = setup();
    awdb.state.meta = 'error';
    const { readings } = await service.readings(['1:CO:SNTL'], 8);
    expect(readings['1:CO:SNTL']).toBeNull();
  });

  it('stops trusting metadata older than a week', async () => {
    const { awdb, clock, service } = setup();
    await service.readings(['1:CO:SNTL'], 8);
    awdb.state.meta = 'error';
    clock.now += META_STALE_LIMIT_MS + 1;
    const { readings } = await service.readings(['1:CO:SNTL'], 9);
    expect(readings['1:CO:SNTL']).toBeNull();
  });

  it('names a timeout as a timeout, logs it with its timing, and has no copy to fall back on yet', async () => {
    vi.useFakeTimers();
    try {
      const { awdb, log, service } = setup();
      awdb.state.data = 'hang';
      const pending = service.readings(['1:CO:SNTL'], 8);
      const outcome = expect(pending).rejects.toMatchObject({ name: 'SnotelUpstreamError', request: 'data', kind: 'timeout' });
      await vi.advanceTimersByTimeAsync(DATA_TIMEOUT_MS);
      await outcome;
      await expect(pending).rejects.toThrow(`did not answer within ${DATA_TIMEOUT_MS} ms`);
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('[snotel] data request failed: kind=timeout'));
      expect(service.stats).toMatchObject({ failures: 1, lastFailure: { request: 'data', kind: 'timeout' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('serves the last good copy, marked stale and carrying its real fetch time, when NRCS fails', async () => {
    const { awdb, clock, service } = setup();
    await service.readings(['1:CO:SNTL', '2:UT:SNTL'], 8);
    clock.now += 2 * 60 * 60 * 1000;
    awdb.state.data = 'error';
    const { readings, stale } = await service.readings(['2:UT:SNTL', '1:CO:SNTL'], 8);
    expect(stale).toBe(true);
    expect(readings['1:CO:SNTL']!.sourceTimestamp).toBe(new Date(T0).toISOString());
    expect(service.stats.servedStale).toBe(1);
  });

  it('stops serving that copy after 12 hours', async () => {
    const { awdb, clock, service } = setup();
    await service.readings(['1:CO:SNTL'], 8);
    clock.now += LAST_GOOD_LIMIT_MS + 1;
    awdb.state.data = 'error';
    await expect(service.readings(['1:CO:SNTL'], 8)).rejects.toBeInstanceOf(SnotelUpstreamError);
  });
});

describe('SNOTEL service: daily values for history', () => {
  it('keeps quality flags and leaves a missing value null, never zero', async () => {
    const fetchImpl = vi.fn(async (_url: string) =>
      new Response(JSON.stringify([depthSeries('1:CO:SNTL', [12, null])]), { status: 200 }),
    );
    const service = createSnotelService({ fetchImpl, log: { warn: () => undefined } });
    const values = await service.daily(['1:CO:SNTL'], {
      beginDate: '2026-12-01',
      endDate: '2026-12-02',
      elements: ['SNWD'],
      flags: true,
    });
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('returnFlags=true');
    expect(values['1:CO:SNTL']).toEqual([
      { elementCode: 'SNWD', date: '2026-12-01', value: 12, qcFlag: 'V', qaFlag: 'P' },
      { elementCode: 'SNWD', date: '2026-12-02', value: null, qcFlag: 'V', qaFlag: 'P' },
    ]);
  });
});
