import { describe, expect, it } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { PARKING_INFO, parkingInfoFor } from '@/data/parkingInfo';
import { parkingRuleOn } from '@/domain/parking';
import { at } from '@/domain/time';

describe('parking info — data integrity', () => {
  it('gives every mountain in the dataset a researched parking entry', () => {
    for (const mountain of MOUNTAINS) {
      expect(parkingInfoFor(mountain.id), `missing parking info for ${mountain.id}`).not.toBeNull();
    }
  });

  it('never carries an entry for a mountain that does not exist', () => {
    const mountainIds = new Set(MOUNTAINS.map((mountain) => mountain.id));
    for (const id of Object.keys(PARKING_INFO)) {
      expect(mountainIds.has(id), `parking entry ${id} has no matching mountain`).toBe(true);
    }
  });

  it('never asserts a live occupancy status — no public live feed exists for any of these resorts', () => {
    for (const mountain of MOUNTAINS) {
      const info = parkingInfoFor(mountain.id)!;
      expect(info.status, `${mountain.id} parking status`).toBe('unknown');
      expect(info.occupied, `${mountain.id} occupied count`).toBeNull();
      expect(info.capacity, `${mountain.id} capacity`).toBeNull();
    }
  });

  it('backs every note with a real, checkable info URL', () => {
    for (const mountain of MOUNTAINS) {
      const info = parkingInfoFor(mountain.id)!;
      expect(info.notes.length, `${mountain.id} parking notes`).toBeGreaterThan(0);
      expect(info.infoUrl, `${mountain.id} parking infoUrl`).not.toBeNull();
      expect(() => new URL(info.infoUrl!)).not.toThrow();
    }
  });
});

describe('parking rules on a date', () => {
  const basin = parkingInfoFor('arapahoe-basin')!;

  it('A-Basin: weekends need a reservation until 1 PM, from January 2 to May 2', () => {
    expect(parkingRuleOn(basin, '2027-01-02', at(9))?.action).toBe('reserve');
    expect(parkingRuleOn(basin, '2027-05-02', at(9))?.action).toBe('reserve');
    expect(parkingRuleOn(basin, '2027-01-02', at(13))).toBeNull();
    expect(parkingRuleOn(basin, '2027-01-05', at(9))).toBeNull();
    expect(parkingRuleOn(basin, '2026-12-27', at(9))).toBeNull();
    expect(parkingRuleOn(basin, '2027-05-08', at(9))).toBeNull();
  });

  it('assumes the morning when the arrival is unknown', () => {
    expect(parkingRuleOn(basin, '2027-01-02', null)?.action).toBe('reserve');
  });

  it('keeps every time to the lift plausible, and every rule dated and linked', () => {
    for (const mountain of MOUNTAINS) {
      const info = parkingInfoFor(mountain.id)!;
      if (info.pick) {
        expect(info.pick.toLiftMinutes).toBeGreaterThanOrEqual(10);
        expect(info.pick.toLiftMinutes).toBeLessThanOrEqual(45);
      }
      for (const rule of info.rules ?? []) {
        expect(rule.from <= rule.to).toBe(true);
        expect(() => new URL(rule.url)).not.toThrow();
      }
    }
  });
});
