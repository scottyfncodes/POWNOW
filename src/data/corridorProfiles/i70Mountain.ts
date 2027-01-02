import type { Bottleneck, CorridorProfile, DriveWeatherPoint, MarkerDirection, Rush, RushProfile } from '@/domain/corridor';
import { at, type MinuteOfDay } from '@/domain/time';

/**
 * I-70 between Grand Junction and Denver.
 *
 * What is published and what is not:
 *  - The HOURS of each rush come from CDOT reports and travel advisories, cited per rush.
 *  - The SIZE of each delay is POW NOW's estimate. CDOT publishes counts, speeds and travel-time
 *    indexes, not minutes lost per bottleneck, so every size is marked `estimate`. They are set so the
 *    whole leg lands inside the published totals (see `size` notes below), and never past them.
 *  - Midweek has no rush at all: CDOT's corridor study found no hours of congestion on winter weekdays.
 *
 * Westbound Saturday adds up to 20 min. The PEIS puts C-470 to Copper at 75 to 85 min on a winter
 * Saturday against about 62 at free flow (65 miles), so 13 to 23 min of delay.
 * Eastbound Sunday adds up to 36 min and a holiday Monday 49. CDOT's February 2025 advisory says to
 * expect double the usual time or more on a heavy weekend (about 60 min extra from Frisco to C-470) and
 * its February 2014 release records near 200 min on one Sunday; the express-lane report shows an average
 * weekend well under that. The estimate is a typical day, not the worst one.
 */
const SOURCES = {
  ejmt2022: {
    title: 'CDOT, I-70 EJMT to Bakerville Existing Conditions Report (December 2022)',
    url: 'https://www.codot.gov/projects/i70-ejmt-bakerville-climbing-lane-study/assets/existing-conditions-report-december-2022.pdf',
    says: 'Winter volumes by weekday and direction at the tunnel (Figure 77), and a speed scan of westbound Saturday February 19, 2022 (Figure 80): 10 to 20 mph over 5 to 7 miles at Floyd Hill from 6 to 8 AM, 20 to 30 mph from Idaho Springs to Empire from 7:30 to 9 AM, slowing at Georgetown and near US 6.',
  },
  mexl2025: {
    title: 'Colorado Transportation Investment Office, I-70 Mountain Express Lanes annual report 2024-25',
    url: 'https://www.codot.gov/programs/ctio/assets/hpte-annual-reports-1/annual-and-legislative/i-70-mexl-annual-report-2024-25-final-1.pdf',
    says: 'Travel time and planning time indexes between Empire and Idaho Springs (mile 230 to 241) by day and direction: eastbound Saturday and Sunday are the slow ones, westbound Sunday barely slows.',
  },
  feb2025: {
    title: 'CDOT, Prepare for heavy travel on the I-70 Mountain Corridor (February 21, 2025)',
    url: 'https://codot.gov/news/2025/february/prepare-heavy-travel-i70-mountain-corridor-and-other-mountain-passes-this-weekend',
    says: 'Friday from 3 PM eastbound and 5 to 8 PM westbound from Floyd Hill; Saturday 6 to 8 AM westbound and 2 to 6 PM eastbound; Sunday 11 AM to 8 PM eastbound from the tunnel. Expect double the travel time.',
  },
  holidays2025: {
    title: 'CDOT, Heavy holiday traffic (December 2025)',
    url: 'https://www.codot.gov/news/2025/december/heavy-holiday-traffic',
    says: '2024 tunnel counts for December 23 to 31 by direction, low on the 24th and 25th, and express lanes open 6 AM to 4 PM westbound and 10 AM to 8 PM eastbound through the first weekend of January.',
  },
  thanksgiving2025: {
    title: 'CDOT, Safe, prepared travel ahead of Thanksgiving (November 2025)',
    url: 'https://www.codot.gov/news/2025/november/safe-thanksgiving-winter-travel',
    says: '2024 tunnel counts for Thanksgiving Wednesday to Sunday: lightest on Thursday, most eastbound traffic on Saturday and Sunday.',
  },
  presidents2020: {
    title: 'CDOT, Presidents Day weekend on the I-70 Mountain Corridor (February 2020)',
    url: 'https://www.codot.gov/news/2020/february-2020/expect-heavy-travel-and-delays-on-the-i-70-mountain-corridor-over-presidents-day-weekend-and-be-prepared-for-expected-winter-weather-on-sunday',
    says: 'The heaviest westbound day is Friday and the heaviest eastbound day is the holiday Monday.',
  },
  skiTraffic: {
    title: 'CDOT, How to avoid I-70 ski traffic like a pro',
    url: 'https://www.codot.gov/programs/dmo/how-to-avoid-i-70-ski-traffic-like-a-pro',
    says: 'Westbound is busiest Friday 2 to 7 PM; eastbound is busiest Sunday 3 to 6 PM and builds from 11:30 AM.',
  },
  metering: {
    title: 'CDOT, Tunnel metering',
    url: 'https://www.codot.gov/travel/winter-driving/metering',
    says: 'Cars held for metering at the tunnel lose about 3.5 minutes over all; the congestion is on the east side.',
  },
  peis2010: {
    title: 'CDOT, I-70 Mountain Corridor PEIS, Travel Demand Technical Report (August 2010)',
    url: 'https://www.codot.gov/projects/i70mountaincorridor/2010-revised-draft-peis/TechnicalReports/Volume%201/V101Travel_Demand-CD.pdf',
    says: 'No hours of congestion on winter weekdays. Winter weekend congestion sits between Silverthorne and C-470, morning and evening on both days, worse on Sunday evening. Winter Saturday westbound C-470 to Copper: 75 to 85 minutes.',
  },
  feb2014: {
    title: 'CDOT, Heavy traffic expected on the I-70 mountain corridor (February 7, 2014)',
    url: 'https://codot.gov/news/2014-news-releases/02-2014/heavy-traffic-expected-on-i-70-mountain-corridor',
    says: 'Westbound is heavy Friday, Saturday morning and Sunday morning. Frisco to C-470 averages 60 minutes and came close to 200 on Sunday February 10, 2013.',
  },
} as const;

type SourceId = keyof typeof SOURCES;

const BOTTLENECKS: readonly Bottleneck[] = [
  { id: 'floyd-hill', name: 'Floyd Hill', fromMarker: 243, toMarker: 252 },
  { id: 'idaho-springs', name: 'Idaho Springs', fromMarker: 232, toMarker: 241 },
  { id: 'georgetown', name: 'Georgetown', fromMarker: 224, toMarker: 232 },
  // Between the portals and the west approach. Loveland's exit is 216, just east of it: a drive
  // from Denver to Loveland never enters, so it never carries this delay.
  { id: 'eisenhower-tunnel', name: 'Eisenhower Tunnel', fromMarker: 211, toMarker: 215.5 },
  { id: 'vail-pass', name: 'Vail Pass', fromMarker: 182, toMarker: 194 },
];

/** Where the weather decides the drive: the climbs, the two sides of the tunnel, and the passes. Elevations are the road's own, rounded. */
const WEATHER_POINTS: readonly DriveWeatherPoint[] = [
  { id: 'floyd-hill', name: 'Floyd Hill', point: { lat: 39.725, lon: -105.42 }, elevationFt: 7900, where: { marker: 247 } },
  { id: 'georgetown', name: 'Georgetown', point: { lat: 39.717, lon: -105.695 }, elevationFt: 8500, where: { marker: 228 } },
  // Loveland's exit is 216, so this one is on the drive to Loveland and the next is not.
  { id: 'tunnel-east', name: 'the east side of the Eisenhower Tunnel', point: { lat: 39.691, lon: -105.87 }, elevationFt: 10600, where: { marker: 217.5 } },
  { id: 'tunnel-west', name: 'the west side of the Eisenhower Tunnel', point: { lat: 39.664, lon: -105.975 }, elevationFt: 10300, where: { marker: 211 } },
  { id: 'vail-pass', name: 'Vail Pass', point: { lat: 39.53, lon: -106.218 }, elevationFt: 10660, where: { marker: 190 } },
  { id: 'berthoud-pass', name: 'Berthoud Pass', point: { lat: 39.798, lon: -105.777 }, elevationFt: 11300, where: { corridorId: 'us40-berthoud', minutesFromExit: 21 } },
];

type Window = readonly [starts: MinuteOfDay, fullFrom: MinuteOfDay, fullUntil: MinuteOfDay, ends: MinuteOfDay];

/** Hours published, size estimated. */
const rush = (bottleneckId: string, [starts, fullFrom, fullUntil, ends]: Window, delayMinutes: number, ...sources: SourceId[]): Rush => ({
  bottleneckId, starts, fullFrom, fullUntil, ends, delayMinutes, timing: 'published', size: 'estimate', sources,
});
/** Neither is published for Vail Pass in winter: CDOT puts the winter congestion east of Silverthorne. A small estimate stands in. */
const vailPass = ([starts, fullFrom, fullUntil, ends]: Window, delayMinutes: number): Rush => ({
  bottleneckId: 'vail-pass', starts, fullFrom, fullUntil, ends, delayMinutes, timing: 'estimate', size: 'estimate', sources: [],
});

const NONE: RushProfile = { descending: [], ascending: [] };

/** Westbound mornings, staggered as the scan shows them: Floyd Hill first, then Idaho Springs and Georgetown. */
const morningUp = (sizes: { floyd: number; idaho: number; georgetown: number; tunnel: number; pass: number }, ...sources: SourceId[]): Rush[] => [
  rush('floyd-hill', [at(5, 45), at(6, 30), at(8, 0), at(9, 30)], sizes.floyd, ...sources),
  rush('idaho-springs', [at(6, 45), at(7, 30), at(9, 0), at(10, 0)], sizes.idaho, ...sources),
  rush('georgetown', [at(6, 30), at(7, 15), at(9, 0), at(10, 0)], sizes.georgetown, ...sources),
  rush('eisenhower-tunnel', [at(6, 45), at(7, 30), at(9, 0), at(10, 0)], sizes.tunnel, ...sources),
  vailPass([at(7, 0), at(8, 0), at(9, 30), at(10, 30)], sizes.pass),
].filter((entry) => entry.delayMinutes > 0);

/** Eastbound afternoons. The east side of the tunnel carries most of it (CDOT's metering page says why). */
const afternoonDown = (window: Window, sizes: { pass: number; tunnel: number; georgetown: number; idaho: number; floyd: number }, ...sources: SourceId[]): Rush[] => [
  vailPass(window, sizes.pass),
  rush('eisenhower-tunnel', window, sizes.tunnel, ...sources, 'metering'),
  rush('georgetown', window, sizes.georgetown, ...sources),
  rush('idaho-springs', window, sizes.idaho, ...sources),
  rush('floyd-hill', window, sizes.floyd, ...sources),
].filter((entry) => entry.delayMinutes > 0);

/** The Friday crowd driving up after work. */
const eveningUp = (window: Window, sizes: { floyd: number; idaho: number; georgetown: number; tunnel: number }, ...sources: SourceId[]): Rush[] => [
  rush('floyd-hill', window, sizes.floyd, ...sources),
  rush('idaho-springs', window, sizes.idaho, ...sources),
  rush('georgetown', window, sizes.georgetown, ...sources),
  rush('eisenhower-tunnel', window, sizes.tunnel, ...sources),
];

const DAYS: Record<keyof CorridorProfile['days'], RushProfile> = {
  // peis2010: "no hours of congestion on summer or winter weekdays". ejmt2022 counts Monday to Thursday well under the weekend.
  weekday: NONE,
  friday: {
    descending: eveningUp([at(14), at(17), at(19), at(20, 30)], { floyd: 9, idaho: 4, georgetown: 1, tunnel: 2 }, 'feb2025', 'skiTraffic', 'mexl2025'),
    ascending: afternoonDown([at(14), at(15), at(17), at(18, 30)], { pass: 0, tunnel: 2, georgetown: 3, idaho: 3, floyd: 2 }, 'feb2025'),
  },
  saturday: {
    descending: morningUp({ floyd: 12, idaho: 4, georgetown: 2, tunnel: 1, pass: 1 }, 'ejmt2022', 'feb2025', 'peis2010'),
    ascending: afternoonDown([at(13, 30), at(15), at(17, 30), at(19)], { pass: 1, tunnel: 6, georgetown: 7, idaho: 8, floyd: 4 }, 'feb2025', 'mexl2025'),
  },
  sunday: {
    descending: morningUp({ floyd: 6, idaho: 1, georgetown: 1, tunnel: 0, pass: 0 }, 'feb2014', 'peis2010', 'mexl2025'),
    ascending: afternoonDown([at(11), at(14), at(18), at(20)], { pass: 1, tunnel: 8, georgetown: 10, idaho: 11, floyd: 6 }, 'feb2025', 'skiTraffic', 'mexl2025'),
  },
  // presidents2020: Friday is the heaviest westbound day of a holiday weekend.
  getaway: {
    descending: eveningUp([at(13), at(15, 30), at(19), at(21)], { floyd: 13, idaho: 6, georgetown: 3, tunnel: 3 }, 'presidents2020', 'feb2025', 'skiTraffic'),
    ascending: afternoonDown([at(14), at(15), at(17), at(18, 30)], { pass: 0, tunnel: 2, georgetown: 3, idaho: 3, floyd: 2 }, 'feb2025'),
  },
  // holidays2025: December 26 to 29 counts run above an average winter Saturday westbound and level with it eastbound.
  holiday: {
    descending: morningUp({ floyd: 15, idaho: 5, georgetown: 2, tunnel: 2, pass: 1 }, 'ejmt2022', 'holidays2025'),
    ascending: afternoonDown([at(13), at(15), at(18), at(19, 30)], { pass: 1, tunnel: 7, georgetown: 8, idaho: 9, floyd: 5 }, 'holidays2025', 'feb2025'),
  },
  // Checked against CDOT's measured times on Wednesday December 30, Thursday December 31, 2026 and Friday January 1, 2027
  // (docs/checking-i70.md): in the usual rush hours home the size above said 18, 26 and 9 minutes too much. The morning
  // drive up has not been checked on a day like these, so it keeps its size.
  'holiday-midweek': {
    descending: morningUp({ floyd: 15, idaho: 5, georgetown: 2, tunnel: 2, pass: 1 }, 'ejmt2022', 'holidays2025'),
    ascending: afternoonDown([at(13), at(15), at(18), at(19, 30)], { pass: 0, tunnel: 3, georgetown: 3, idaho: 3, floyd: 2 }, 'holidays2025', 'feb2025'),
  },
  // presidents2020 (Monday) and thanksgiving2025 (Saturday and Sunday): the heaviest eastbound days.
  'holiday-return': {
    descending: morningUp({ floyd: 6, idaho: 1, georgetown: 1, tunnel: 0, pass: 0 }, 'feb2014', 'peis2010'),
    ascending: afternoonDown([at(10), at(13), at(18, 30), at(20, 30)], { pass: 2, tunnel: 11, georgetown: 13, idaho: 15, floyd: 8 }, 'presidents2020', 'thanksgiving2025', 'feb2025'),
  },
  // holidays2025 and thanksgiving2025: Christmas Eve, Christmas Day and Thanksgiving counts sit at or under a midweek day's.
  'holiday-quiet': NONE,
};

const DIRECTION_LABEL: Record<MarkerDirection, string> = { ascending: 'Eastbound', descending: 'Westbound' };

export const I70_MOUNTAIN: CorridorProfile = {
  id: 'i70-mountain',
  highway: 'I-70',
  agency: 'CDOT',
  agencyPage: { name: 'COtrip', url: 'https://maps.cotrip.org/' },
  morePages: [{ name: 'GoI70 weekend forecast', url: 'https://www.goi70.com/' }],
  directionLabel: DIRECTION_LABEL,
  feedRoute: { ascending: 'I-70E', descending: 'I-70W' },
  // CDOT's own quiet-hour travel times work out to about a mile a minute the length of the corridor.
  freeFlowMph: 60,
  nodes: [
    { marker: 31, name: 'Grand Junction', point: { lat: 39.12, lon: -108.53 } },
    { marker: 49, name: 'the CO-65 exit', point: { lat: 39.18, lon: -108.28 } },
    { marker: 90, name: 'Rifle', point: { lat: 39.53, lon: -107.78 } },
    { marker: 116, name: 'Glenwood Springs', point: { lat: 39.55, lon: -107.33 } },
    { marker: 133, name: 'Dotsero', point: { lat: 39.65, lon: -107.06 } },
    { marker: 147, name: 'Eagle', point: { lat: 39.66, lon: -106.83 } },
    { marker: 163, name: 'Edwards', point: { lat: 39.65, lon: -106.59 } },
    { marker: 171, name: 'Minturn', point: { lat: 39.61, lon: -106.45 } },
    { marker: 176, name: 'Vail', point: { lat: 39.643, lon: -106.378 } },
    { marker: 190, name: 'Vail Pass', point: { lat: 39.53, lon: -106.218 } },
    { marker: 195, name: 'Copper Mountain', point: { lat: 39.503, lon: -106.148 } },
    { marker: 201, name: 'Frisco', point: { lat: 39.578, lon: -106.108 } },
    { marker: 205, name: 'Silverthorne', point: { lat: 39.627, lon: -106.071 } },
    { marker: 213.6, name: 'the west portal', point: { lat: 39.678, lon: -105.937 } },
    { marker: 216, name: 'the Loveland exit', point: { lat: 39.683, lon: -105.885 } },
    { marker: 228, name: 'Georgetown', point: { lat: 39.717, lon: -105.695 } },
    { marker: 232, name: 'Empire', point: { lat: 39.756, lon: -105.66 } },
    { marker: 240, name: 'Idaho Springs', point: { lat: 39.742, lon: -105.515 } },
    { marker: 247, name: 'Floyd Hill', point: { lat: 39.725, lon: -105.42 } },
    { marker: 252, name: 'Evergreen Parkway', point: { lat: 39.705, lon: -105.33 } },
    { marker: 260, name: 'C-470', point: { lat: 39.71, lon: -105.193 } },
    { marker: 274, name: 'I-25', point: { lat: 39.78, lon: -104.99 } },
  ],
  // Grand Junction at one end; C-470, US-6 and I-25 at the other.
  openApproaches: [[31, 49], [259, 274]],
  bottlenecks: BOTTLENECKS,
  weatherPoints: WEATHER_POINTS,
  uses: [
    { corridorId: 'i70-west', exitFromHigh: 'by-mountain', exitFromLow: 'by-mountain' },
    // Berthoud Pass is reached from the Empire junction either way.
    { corridorId: 'us40-berthoud', exitFromHigh: 'by-mountain', exitFromLow: 'by-mountain' },
    // Loveland Pass leaves I-70 at 216 from Denver; from the west US-6 is met at Silverthorne.
    { corridorId: 'us6-loveland', exitFromHigh: 216, exitFromLow: 205 },
    // Denver drives I-70 to Silverthorne and CO-9 north. Boulder's authored route is US-36 to US-40, off I-70.
    { corridorId: 'us40-rabbitears', exitFromHigh: 205, exitFromLow: null, exceptOrigins: ['boulder'] },
  ],
  exits: {
    vail: { marker: 176, minutesBeyond: 3 },
    'beaver-creek': { marker: 167, minutesBeyond: 8 },
    copper: { marker: 195, minutesBeyond: 2 },
    breckenridge: { marker: 203, minutesBeyond: 17 },
    keystone: { marker: 205, minutesBeyond: 12 },
    'arapahoe-basin': { marker: 216, minutesBeyond: 16 },
    loveland: { marker: 216, minutesBeyond: 2 },
    'winter-park': { marker: 232, minutesBeyond: 34 },
    'granby-ranch': { marker: 232, minutesBeyond: 55 },
    'echo-mountain': { marker: 240, minutesBeyond: 22 },
    // From Denver by CO-91 and Leadville; from the west by US-24 at Minturn.
    'ski-cooper': { marker: 195, fromLow: 171, minutesBeyond: 40 },
    steamboat: { marker: 205, minutesBeyond: 95 },
    'howelsen-hill': { marker: 205, minutesBeyond: 90 },
    'aspen-mountain': { marker: 116, minutesBeyond: 58 },
    'aspen-highlands': { marker: 116, minutesBeyond: 56 },
    buttermilk: { marker: 116, minutesBeyond: 52 },
    snowmass: { marker: 116, minutesBeyond: 54 },
    sunlight: { marker: 116, minutesBeyond: 22 },
    powderhorn: { marker: 49, minutesBeyond: 32 },
  },
  days: DAYS,
  sources: SOURCES,
};
