import { describe, expect, it, vi } from 'vitest';
import {
  BREAKER_MS,
  createNeonSnotelFallback,
  createSnotelService,
  DATA_TIMEOUT_MS,
  RETRY_WAIT_MS,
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

type Behaviour = 'ok' | 'hang' | 'error' | 'slow';

/** A fake AWDB whose data and metadata requests can each answer, hang until aborted, or fail. */
function fakeAwdb() {
  const state = { data: 'ok' as Behaviour, meta: 'ok' as Behaviour, calls: [] as string[], silent: [] as string[] };
  const answer = (behaviour: Behaviour, body: unknown, signal: AbortSignal) => {
    if (behaviour === 'error') return Promise.resolve(new Response('{}', { status: 503 }));
    // Answers, but only after 5 s: inside the data timeout, past the wait a rider is given during an outage.
    if (behaviour === 'slow')
      return new Promise<Response>((resolve) => setTimeout(() => resolve(new Response(JSON.stringify(body), { status: 200 })), 5_000));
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
      const stations = [depthSeries('2:UT:SNTL', [60, 66]), depthSeries('1:CO:SNTL', [40, 41])];
      return answer(state.data, stations.filter((station) => !state.silent.includes(station.stationTriplet)), init.signal);
    }
    return answer(state.meta, STATIONS, init.signal);
  });
  return { state, fetchImpl };
}

/** What the history job stored in Neon, as the fallback serves it: observed on 12-04, fetched the evening before T0. */
const STORED_AT = '2026-12-04T21:20:00.000Z';
const storedReading = (triplet: string, depth: number | null) => ({
  stationId: triplet,
  stationName: triplet === '1:CO:SNTL' ? 'Alpha' : 'Bravo',
  elevationFt: 9000,
  latitude: 39.6,
  longitude: -106.4,
  series: [{ date: '2026-12-04', snowDepthIn: depth, sweIn: null }],
  sourceTimestamp: STORED_AT,
});

function fakeFallback(stored: Record<string, ReturnType<typeof storedReading>> = {}) {
  return {
    readings: vi.fn(async (triplets: string[]) => Object.fromEntries(triplets.filter((t) => stored[t]).map((t) => [t, stored[t]!]))),
    stations: vi.fn(async (triplets: string[]) =>
      Object.fromEntries(triplets.map((t) => [t, STATIONS.find((station) => station.stationTriplet === t)!]).filter(([, v]) => v)),
    ),
  };
}

function setup(fallback: ReturnType<typeof fakeFallback> | null = null) {
  const clock = { now: T0 };
  const awdb = fakeAwdb();
  const log = { warn: vi.fn() };
  const service = createSnotelService({ fetchImpl: awdb.fetchImpl, log, now: () => clock.now, fallback });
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

describe('SNOTEL service: stored readings when NRCS fails (Neon fallback)', () => {
  const dataCalls = (calls: string[]) => calls.filter((url) => url.includes('/data?')).length;

  it('healthy: NRCS answers, every reading is live, and Neon is never read', async () => {
    const fallback = fakeFallback({ '1:CO:SNTL': storedReading('1:CO:SNTL', 38) });
    const { service } = setup(fallback);
    const { readings, stale } = await service.readings(['1:CO:SNTL', '2:UT:SNTL'], 8);
    expect(stale).toBe(false);
    expect(readings['1:CO:SNTL']).toMatchObject({ stale: false, series: [{ snowDepthIn: 40 }, { snowDepthIn: 41 }] });
    expect(fallback.readings).not.toHaveBeenCalled();
  });

  it('degraded: NRCS times out, and a cold instance serves the stored reading, stale, with its real age', async () => {
    vi.useFakeTimers();
    try {
      const fallback = fakeFallback({ '1:CO:SNTL': storedReading('1:CO:SNTL', 38) });
      const { awdb, service } = setup(fallback);
      awdb.state.data = 'hang';
      const pending = service.readings(['1:CO:SNTL'], 8);
      await vi.advanceTimersByTimeAsync(DATA_TIMEOUT_MS);
      const { readings, stale } = await pending;
      expect(stale).toBe(true);
      expect(readings['1:CO:SNTL']).toMatchObject({ stale: true, sourceTimestamp: STORED_AT, series: [{ date: '2026-12-04', snowDepthIn: 38 }] });
      expect(service.stats.storedReadings).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('partial: a station NRCS sends nothing for is filled from storage; the others stay live', async () => {
    const fallback = fakeFallback({ '2:UT:SNTL': storedReading('2:UT:SNTL', 58) });
    const { awdb, service } = setup(fallback);
    awdb.state.silent = ['2:UT:SNTL'];
    const { readings, stale } = await service.readings(['1:CO:SNTL', '2:UT:SNTL', '3:NM:SNTL'], 8);
    expect(stale).toBe(true);
    expect(readings['1:CO:SNTL']).toMatchObject({ stale: false });
    expect(readings['2:UT:SNTL']).toMatchObject({ stale: true, series: [{ snowDepthIn: 58 }] });
    // Nothing anywhere for the third: null, never zero and never a neighbour's reading.
    expect(readings['3:NM:SNTL']).toBeNull();
    expect(fallback.readings).toHaveBeenCalledWith(['2:UT:SNTL', '3:NM:SNTL'], 8);
  });

  it('a value stored as missing is served as missing, never as zero', async () => {
    const { awdb, service } = setup(fakeFallback({ '1:CO:SNTL': storedReading('1:CO:SNTL', null) }));
    awdb.state.data = 'error';
    const { readings } = await service.readings(['1:CO:SNTL'], 8);
    expect(readings['1:CO:SNTL']!.series).toEqual([{ date: '2026-12-04', snowDepthIn: null, sweIn: null }]);
  });

  it('a metadata outage no longer costs a reading: the station name NRCS gave the history job is used', async () => {
    const { awdb, service } = setup(fakeFallback());
    awdb.state.meta = 'error';
    const { readings, stale } = await service.readings(['1:CO:SNTL'], 8);
    expect(stale).toBe(false);
    expect(readings['1:CO:SNTL']).toMatchObject({ stationName: 'Alpha', stale: false });
  });

  it('serves whichever is observed later: this instance’s last good copy or the stored reading', async () => {
    const { awdb, clock, service } = setup(fakeFallback({ '1:CO:SNTL': storedReading('1:CO:SNTL', 38) }));
    await service.readings(['1:CO:SNTL'], 8); // live, observed through 12-02
    clock.now += BREAKER_MS * 2;
    awdb.state.data = 'error';
    const { readings } = await service.readings(['1:CO:SNTL'], 8);
    // Stored is observed 12-04, later than memory's 12-02.
    expect(readings['1:CO:SNTL']).toMatchObject({ stale: true, series: [{ date: '2026-12-04' }] });
  });

  it('unavailable: NRCS down and nothing stored is an error with the reason, not an empty reading', async () => {
    const { awdb, service } = setup(fakeFallback());
    awdb.state.data = 'error';
    await expect(service.readings(['1:CO:SNTL'], 8)).rejects.toThrow('HTTP 503');
  });

  it('a broken fallback never makes things worse than no fallback', async () => {
    const fallback = { readings: vi.fn(async () => Promise.reject(new Error('Neon unreachable'))), stations: vi.fn(async () => ({})) };
    const { awdb, log, service } = setup(fallback as never);
    awdb.state.data = 'error';
    await expect(service.readings(['1:CO:SNTL'], 8)).rejects.toThrow('HTTP 503');
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('stored readings unavailable: Neon unreachable'));
  });

  it('after a failure, riders get the stored reading at once instead of each waiting out the timeout', async () => {
    const { awdb, clock, service } = setup(fakeFallback({ '1:CO:SNTL': storedReading('1:CO:SNTL', 38) }));
    awdb.state.data = 'error';
    await service.readings(['1:CO:SNTL'], 8);
    expect(dataCalls(awdb.state.calls)).toBe(1);
    clock.now += BREAKER_MS - 1000;
    const { readings } = await service.readings(['1:CO:SNTL'], 8);
    expect(readings['1:CO:SNTL']).toMatchObject({ stale: true });
    expect(dataCalls(awdb.state.calls)).toBe(1); // NRCS left alone
    expect(service.stats.skippedWhileDown).toBe(1);
  });

  it('recovery: once the pause is over NRCS is asked again, and its answer is live', async () => {
    const { awdb, clock, service } = setup(fakeFallback({ '1:CO:SNTL': storedReading('1:CO:SNTL', 38) }));
    awdb.state.data = 'error';
    await service.readings(['1:CO:SNTL'], 8);
    awdb.state.data = 'ok';
    clock.now += BREAKER_MS + 1;
    const { readings, stale } = await service.readings(['1:CO:SNTL'], 8);
    expect(stale).toBe(false);
    expect(readings['1:CO:SNTL']).toMatchObject({ stale: false, series: [{ snowDepthIn: 40 }, { snowDepthIn: 41 }] });
    expect(service.stats.breakerOpenUntil).toBeNull();
  });

  it('in a long outage, the rider who retries NRCS waits seconds, not the full timeout', async () => {
    vi.useFakeTimers();
    try {
      const { awdb, clock, service } = setup(fakeFallback({ '1:CO:SNTL': storedReading('1:CO:SNTL', 38) }));
      awdb.state.data = 'error';
      await service.readings(['1:CO:SNTL'], 8); // NRCS is known to be down
      awdb.state.data = 'hang';
      clock.now += BREAKER_MS + 1;

      let settled = false;
      const rider = service.readings(['1:CO:SNTL'], 8).then((answer) => {
        settled = true;
        return answer;
      });
      // Anyone else meanwhile gets the stored reading at once rather than a second request to NRCS.
      const other = await service.readings(['1:CO:SNTL'], 8);
      expect(other.readings['1:CO:SNTL']).toMatchObject({ stale: true });
      expect(dataCalls(awdb.state.calls)).toBe(2);

      await vi.advanceTimersByTimeAsync(RETRY_WAIT_MS);
      expect(settled).toBe(true);
      expect((await rider).readings['1:CO:SNTL']).toMatchObject({ stale: true, series: [{ snowDepthIn: 38 }] });
      expect(service.stats.retriesOutwaited).toBe(1);
      // The abandoned request runs to its own timeout and closes NRCS off again.
      await vi.advanceTimersByTimeAsync(DATA_TIMEOUT_MS);
      expect(service.stats.breakerOpenUntil).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a slow recovery still reaches riders: an answer that comes after the wait is used next time', async () => {
    vi.useFakeTimers();
    try {
      const { awdb, clock, service } = setup(fakeFallback({ '1:CO:SNTL': storedReading('1:CO:SNTL', 38) }));
      awdb.state.data = 'error';
      await service.readings(['1:CO:SNTL'], 8);
      awdb.state.data = 'slow';
      clock.now += BREAKER_MS + 1;

      const rider = service.readings(['1:CO:SNTL'], 8);
      await vi.advanceTimersByTimeAsync(RETRY_WAIT_MS);
      expect((await rider).stale).toBe(true);
      await vi.advanceTimersByTimeAsync(5_000); // NRCS's answer lands

      awdb.state.data = 'ok';
      const next = await service.readings(['1:CO:SNTL'], 8);
      expect(next.stale).toBe(false);
      expect(next.readings['1:CO:SNTL']).toMatchObject({ stale: false, series: [{ snowDepthIn: 40 }, { snowDepthIn: 41 }] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a healthy NRCS is never cut short: the shorter wait applies only once it has failed', async () => {
    vi.useFakeTimers();
    try {
      const { awdb, service } = setup(fakeFallback({ '1:CO:SNTL': storedReading('1:CO:SNTL', 38) }));
      awdb.state.data = 'slow';
      const pending = service.readings(['1:CO:SNTL'], 8);
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await pending).stale).toBe(false);
      expect(service.stats.retriesOutwaited).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the history job still reads NRCS directly while riders are on stored readings', async () => {
    const { awdb, service } = setup(fakeFallback({ '1:CO:SNTL': storedReading('1:CO:SNTL', 38) }));
    awdb.state.data = 'error';
    await service.readings(['1:CO:SNTL'], 8);
    awdb.state.data = 'ok';
    await service.daily(['1:CO:SNTL'], { beginDate: '2026-12-01', endDate: '2026-12-02', flags: true });
    expect(dataCalls(awdb.state.calls)).toBe(2);
  });
});

describe('the Neon fallback reader', () => {
  it('builds a reading from the newest stored values, dated by when NRCS gave them out, keeping null as null', async () => {
    const query = vi.fn(async (text: string) =>
      text.includes('snotel_stations')
        ? [{ triplet: '1:CO:SNTL', name: 'Alpha', elevation_ft: 10000, latitude: 39.6, longitude: -106.4 }]
        : [
            { station_triplet: '1:CO:SNTL', element: 'SNWD', date: '2026-12-03', value: 40, fetched_at: '2026-12-04T15:20:00Z' },
            { station_triplet: '1:CO:SNTL', element: 'SNWD', date: '2026-12-04', value: null, fetched_at: '2026-12-04T21:20:00Z' },
            { station_triplet: '1:CO:SNTL', element: 'WTEQ', date: '2026-12-04', value: 9.8, fetched_at: '2026-12-04T21:20:00Z' },
          ],
    );
    const readings = await createNeonSnotelFallback({ query }).readings(['1:CO:SNTL', '2:UT:SNTL'], 8);
    expect(readings).toEqual({
      '1:CO:SNTL': {
        stationId: '1:CO:SNTL',
        stationName: 'Alpha',
        elevationFt: 10000,
        latitude: 39.6,
        longitude: -106.4,
        series: [
          { date: '2026-12-03', snowDepthIn: 40, sweIn: null },
          { date: '2026-12-04', snowDepthIn: null, sweIn: 9.8 },
        ],
        sourceTimestamp: '2026-12-04T21:20:00.000Z',
      },
    });
    expect(query.mock.calls[0]![0]).toContain('snow_observations_latest');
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
