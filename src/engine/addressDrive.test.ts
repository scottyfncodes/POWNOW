import { describe, expect, it } from 'vitest';
import { MOUNTAINS, findMountain } from '@/data/mountains';
import { findOrigin, placeOrigin } from '@/data/origins';
import type { AccessRoute } from '@/domain/mountain';
import { addressRoutes } from './addressDrive';

const place = (shortName: string, lat: number, lon: number) => placeOrigin({ name: shortName, shortName, lat, lon });
const quickest = (routes: readonly AccessRoute[]) => Math.min(...routes.map((route) => route.freeFlowMinutes));
const drive = (from: ReturnType<typeof place>, mountainId: string) => quickest(addressRoutes(findMountain(mountainId)!, from, MOUNTAINS));
const cityAsAddress = (id: string) => {
  const { coordinates } = findOrigin(id);
  return place(id, coordinates.lat, coordinates.lon);
};

describe('addressRoutes: a drive from an address, measured against the researched cities', () => {
  it('gives an address in a city that city’s own researched drive, to every mountain it has one to', () => {
    for (const mountain of MOUNTAINS) {
      for (const id of new Set(mountain.accessRoutes.map((route) => route.originId))) {
        const researched = quickest(mountain.accessRoutes.filter((route) => route.originId === id));
        expect(Math.abs(quickest(addressRoutes(mountain, cityAsAddress(id), MOUNTAINS)) - researched), `${id} to ${mountain.id}`).toBeLessThanOrEqual(2);
      }
    }
  });

  it('predicts a Front Range city it has never seen from the others, within ten minutes on average', () => {
    const misses = MOUNTAINS.flatMap((mountain) =>
      ['denver', 'boulder', 'fort-collins', 'colorado-springs'].flatMap((id) => {
        const own = mountain.accessRoutes.filter((route) => route.originId === id);
        const others = mountain.accessRoutes.filter((route) => route.originId !== id);
        // Day-trip drives: past three hours nobody is choosing by ten minutes.
        if (own.length === 0 || others.length === 0 || quickest(own) > 180) return [];
        return [Math.abs(quickest(addressRoutes(mountain, cityAsAddress(id), MOUNTAINS, others)) - quickest(own))];
      }),
    );
    expect(misses.length).toBeGreaterThan(40);
    // The straight line it replaced missed these same drives by 15.5 minutes on average.
    expect(misses.reduce((a, b) => a + b, 0) / misses.length).toBeLessThan(10);
  });

  it('drives around the Divide, never through it', () => {
    // 28 miles on a map. The straight-line estimate said 44 minutes.
    expect(drive(place('North Boulder', 40.05, -105.28), 'winter-park')).toBeGreaterThan(80);
    // Fraser and Eldora are 12 miles apart with no road between them.
    expect(drive(place('Fraser', 39.945, -105.8172), 'eldora')).toBeGreaterThan(90);
  });

  it('orders the metro area the way a driver would: nearer the mountains is sooner', () => {
    const [golden, denver, aurora, airport] = [
      place('Golden', 39.7555, -105.2211),
      place('Union Station', 39.753, -105),
      place('Aurora', 39.7294, -104.8319),
      place('Airport', 39.8561, -104.6737),
    ].map((from) => drive(from, 'vail'));
    expect(golden).toBeLessThan(denver!);
    expect(denver).toBeLessThan(aurora!);
    expect(aurora).toBeLessThan(airport!);
  });

  it('keeps the city’s road, its name and its way round when the address shares them', () => {
    const lakewood = addressRoutes(findMountain('breckenridge')!, place('Lakewood', 39.7047, -105.0814), MOUNTAINS);
    const denver = findMountain('breckenridge')!.accessRoutes.filter((route) => route.originId === 'denver');
    expect(lakewood.map((route) => route.corridorId)).toEqual(denver.map((route) => route.corridorId));
    expect(lakewood.map((route) => route.label)).toEqual(denver.map((route) => route.label));
  });

  it('does not tell someone in Glenwood Springs to take I-70 west to Vail', () => {
    const [route] = addressRoutes(findMountain('vail')!, place('Glenwood Springs', 39.5505, -107.3248), MOUNTAINS);
    expect(route!.label).toBe('from Glenwood Springs');
    expect(route!.corridorId).toBe('i70-west');
  });
});
