import { describe, expect, it } from 'vitest';
import { findMountain } from '@/data/mountains';
import { at } from '@/domain/time';
import { testWeather } from '@/test/fixtures';
import { outlookMoment, sceneMoment, sceneMountain } from './conditions';
import { skyAt, skyLight } from './light';
import { createNoise } from './noise';
import { renderScene, tonemap } from './render';
import { sunPosition } from './sun';
import type { RGB, SceneSky } from './types';

const vail = findMountain('vail')!;
const none = { hourly: null, depthIn: null, freshIn: null, summitWindMph: null };
const CLEAR: SceneSky = { sunAltitude: 24, sunAzimuth: 140, cloud: 0.1, visibility: 1, snowfall: 0, wind: 0, coverage: 1, fresh: 0.3 };

describe('sunPosition', () => {
  it('puts the winter solstice sun over Vail where an almanac does', () => {
    // Sunrise 7:22 AM, sunset 4:44 PM, noon altitude 90 - 39.6 - 23.4.
    expect(Math.abs(sunPosition(vail.coordinates, 'CO', '2026-12-21', at(7, 22)).altitude)).toBeLessThan(1.5);
    expect(Math.abs(sunPosition(vail.coordinates, 'CO', '2026-12-21', at(16, 44)).altitude)).toBeLessThan(1.5);
    const noon = sunPosition(vail.coordinates, 'CO', '2026-12-21', at(12, 3));
    expect(noon.altitude).toBeCloseTo(27, 0);
    expect(noon.azimuth).toBeCloseTo(180, -1);
  });

  it('rises in the east and sets in the west', () => {
    expect(sunPosition(vail.coordinates, 'CO', '2027-03-20', at(8)).azimuth).toBeLessThan(120);
    expect(sunPosition(vail.coordinates, 'CO', '2027-03-20', at(18)).azimuth).toBeGreaterThan(240);
  });

  it('follows the clocks: the day before and after they change, the same wall time is an hour of sun apart', () => {
    const before = sunPosition(vail.coordinates, 'CO', '2027-03-13', at(9)).altitude;
    const after = sunPosition(vail.coordinates, 'CO', '2027-03-14', at(9)).altitude;
    expect(before - after).toBeGreaterThan(8);
  });
});

describe('the weather in the picture', () => {
  it('never shows snow falling that nobody forecast', () => {
    expect(sceneMoment(vail, '2027-01-12', at(9), none).sky.snowfall).toBe(0);
    expect(outlookMoment(vail, '2027-01-12', at(9), null).sky.snowfall).toBe(0);
  });

  it('snows when the hour has snow in it, under cloud', () => {
    const hourly = testWeather().hourly.map((hour) => ({ ...hour, snowfallIn: 0.8, cloudCoverPct: undefined }));
    const { sky } = sceneMoment(vail, '2027-01-12', at(9), { ...none, hourly });
    expect(sky.snowfall).toBeCloseTo(0.8);
    expect(sky.cloud).toBeGreaterThan(0.8);
  });

  it('takes the ground cover from the reported depth, and shows bare ground when there is none', () => {
    expect(sceneMoment(vail, '2026-11-20', at(9), { ...none, depthIn: 0 }).sky.coverage).toBeLessThan(0.1);
    expect(sceneMoment(vail, '2026-11-20', at(9), { ...none, depthIn: 40 }).sky.coverage).toBe(1);
  });

  it('turns the chairs only while the lifts are open', () => {
    expect(sceneMoment(vail, '2027-01-12', at(5), none).liftsTurning).toBe(false);
    expect(sceneMoment(vail, '2027-01-12', at(11), none).liftsTurning).toBe(true);
  });

  it('holds still between ten-minute steps, so the picture is not redrawn every minute', () => {
    expect(sceneMoment(vail, '2027-01-12', at(9, 1), none)).toEqual(sceneMoment(vail, '2027-01-12', at(9, 3), none));
  });
});

describe('type over the sky', () => {
  // The names and headings sit in the upper part of the sky in every light; white has to clear 4.5:1 there.
  it('stays dark enough for white type, at every hour and in every weather', () => {
    const noise = createNoise(7);
    const out: RGB = [0, 0, 0];
    let brightest = 0;
    for (let sunAltitude = -20; sunAltitude <= 70; sunAltitude += 5) {
      for (const cloud of [0, 0.4, 0.8, 1]) {
        const sky = { ...CLEAR, sunAltitude, cloud };
        const light = skyLight(sky);
        for (let i = 0; i < 160; i++) {
          skyAt(light, sky, noise, ((i % 16) / 16 - 0.5) * 0.7, 0.45 + Math.floor(i / 16) * 0.055, out, 1, 1);
          const [r, g, b] = out.map((c) => Math.pow(tonemap(c) / 255, 2.2)) as RGB;
          brightest = Math.max(brightest, 0.2126 * r + 0.7152 * g + 0.0722 * b);
        }
      }
    }
    expect(1.05 / (brightest + 0.05)).toBeGreaterThan(4.5);
  });
});

describe('renderScene', () => {
  const frame = { width: 180, height: 200, peakY: 80, baseY: 160 };

  it('fills the frame, stands the summit where it was asked to, and draws the same mountain every time', () => {
    const a = renderScene({ mountain: sceneMountain(vail), sky: CLEAR, frame });
    const b = renderScene({ mountain: sceneMountain(vail), sky: CLEAR, frame });
    expect(a.pixels.length).toBe(180 * 200 * 4);
    for (let i = 3; i < a.pixels.length; i += 4) if (a.pixels[i] !== 255) throw new Error(`hole at pixel ${(i - 3) / 4}`);
    expect(Math.abs(a.summit.y - frame.peakY)).toBeLessThan(20);
    expect(a.lodge.y).toBeGreaterThan(a.summit.y);
    expect(a.pixels).toEqual(b.pixels);
  });

  it('gives every mountain in the app a visible lift line', () => {
    for (const id of ['vail', 'alta', 'eldora', 'telluride', 'taos', 'mammoth']) {
      const mountain = findMountain(id);
      if (!mountain) continue;
      const { lift } = renderScene({ mountain: sceneMountain(mountain), sky: CLEAR, frame });
      expect(lift.filter((point) => point.visible).length, id).toBeGreaterThan(10);
    }
  });
});
