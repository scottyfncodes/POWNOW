import type { DateKey } from '@/domain/dates';
import type { Mountain, PassAffiliation, PassProduct } from '@/domain/mountain';
import { PASS_LABELS } from '@/domain/mountain';

/**
 * What each pass a rider can hold is good for, on a date, at a mountain.
 *
 * A mountain is on a network (`Mountain.passAffiliations`); a rider holds a product, and the cheaper products
 * leave mountains out, black dates out, or count days. Rules are the 2026-27 season's, researched January 2027
 * from the sellers' and the resorts' own pages:
 *
 *  - Epic: epicpass.com/info/peak-restricted-dates, epicpass.com/passes/epic-local-pass, keystoneresort.com (Keystone Plus).
 *  - Ikon: ikonpass.com (Base and Session pages and the comparison), winterparkresort.com and eldora.com, which
 *    both say Ikon Base has no blackout dates there, and aspensnowmass.com (Base is Snowmass only).
 *  - Which Utah mountains Ikon Base leaves out is from ZRankings and SKI, not the seller, so those read "check before you go".
 *
 * Where a rule could not be confirmed the rider is told to check, never given a guess as a fact.
 */
type DateRange = readonly [from: DateKey, to: DateKey];

interface PassRule {
  /** The network whose mountains it starts from. */
  network: PassAffiliation;
  /** Dates it is not valid, where it has any. */
  blackouts: readonly DateRange[];
  /** Mountains on the network this product does not include. */
  excludes: readonly string[];
  /** When set, the only mountains it includes. */
  only?: readonly string[];
  /** Mountains its blackout dates do not apply to. */
  noBlackout: readonly string[];
  /** Mountains where no official page settles it: whether the blackout dates apply, or whether it is included at all. */
  unconfirmed: readonly string[];
  /** Nothing before this date at these mountains. */
  opensOn?: Readonly<Record<string, DateKey>>;
  /** Mountains that want each day reserved with the pass. */
  reserve?: readonly string[];
  /** Counted days, by mountain. */
  days: Readonly<Record<string, string>>;
  /** Said at every covered mountain with no line of its own in `days`. */
  always?: string;
}

const EPIC_PEAK: readonly DateRange[] = [
  ['2026-11-27', '2026-11-28'],
  ['2026-12-26', '2026-12-31'],
  ['2027-01-16', '2027-01-16'],
  ['2027-02-13', '2027-02-14'],
];
const IKON_BLACKOUT: readonly DateRange[] = [
  ['2026-12-26', '2026-12-30'],
  ['2027-01-16', '2027-01-17'],
  ['2027-02-13', '2027-02-14'],
];

const ASPEN_BUT_SNOWMASS = ['aspen-mountain', 'aspen-highlands', 'buttermilk'] as const;
const THIRD_PARTY_ONLY = ['alta', 'snowbasin', 'deer-valley'] as const;
const IKON_PASS_ONLY = [...ASPEN_BUT_SNOWMASS, ...THIRD_PARTY_ONLY] as const;
const FIVE_DAYS = 'Five days on this pass.';
const SEVEN_DAYS = 'Seven days on this pass.';
const SHARED_TEN = 'Vail and Beaver Creek share ten days on this pass.';

const PASS_RULES: Record<PassProduct, PassRule> = {
  epic: { network: 'epic', blackouts: [], excludes: [], noBlackout: [], unconfirmed: [], days: { telluride: SEVEN_DAYS } },
  'epic-local': {
    network: 'epic',
    blackouts: EPIC_PEAK,
    excludes: ['telluride'],
    noBlackout: ['breckenridge', 'keystone', 'crested-butte'],
    unconfirmed: [],
    days: { vail: SHARED_TEN, 'beaver-creek': SHARED_TEN },
  },
  'keystone-plus': {
    network: 'epic',
    blackouts: EPIC_PEAK,
    excludes: [],
    only: ['keystone', 'crested-butte', 'breckenridge'],
    noBlackout: [],
    unconfirmed: [],
    opensOn: { breckenridge: '2027-04-01' },
    days: { 'crested-butte': FIVE_DAYS },
  },
  ikon: {
    network: 'ikon',
    reserve: ['deer-valley'],
    blackouts: [],
    excludes: [],
    noBlackout: [],
    unconfirmed: [],
    days: {
      ...Object.fromEntries([...ASPEN_BUT_SNOWMASS, 'snowmass'].map((id) => [id, 'The four Aspen mountains share a set number of days.'])),
      alta: 'Alta and Snowbird share seven days.',
      snowbird: 'Alta and Snowbird share seven days.',
      snowbasin: SEVEN_DAYS,
      taos: SEVEN_DAYS,
      'deer-valley': 'Seven days, and each one has to be reserved.',
    },
  },
  'ikon-base': {
    network: 'ikon',
    blackouts: IKON_BLACKOUT,
    excludes: IKON_PASS_ONLY,
    noBlackout: ['winter-park', 'eldora'],
    unconfirmed: ['arapahoe-basin', 'copper', ...THIRD_PARTY_ONLY],
    days: { steamboat: FIVE_DAYS, snowmass: FIVE_DAYS, taos: FIVE_DAYS, brighton: FIVE_DAYS, snowbird: FIVE_DAYS },
  },
  'ikon-session': {
    network: 'ikon',
    blackouts: IKON_BLACKOUT,
    excludes: IKON_PASS_ONLY,
    noBlackout: [],
    unconfirmed: THIRD_PARTY_ONLY,
    days: {},
    always: 'Uses one of your session days. Check that this mountain is included.',
  },
  'mountain-collective': { network: 'mountain-collective', blackouts: [], excludes: [], noBlackout: [], unconfirmed: [], days: {}, always: 'Two days at each mountain.' },
  indy: {
    network: 'indy',
    blackouts: [],
    excludes: [],
    noBlackout: [],
    unconfirmed: [],
    days: {},
    always: 'Two days at each mountain, and each one sets its own blackout dates.',
  },
};

export interface PassDay {
  pass: PassProduct;
  /** Whether the pass gets the rider on the lifts here on this date. */
  covers: boolean;
  /** What to know about using it: a day count, a date to check, or why it does not cover the day. */
  note: string | null;
  /** The note decides whether to go, rather than something to know about the pass. */
  matters: boolean;
}

const within = (date: DateKey, ranges: readonly DateRange[]): boolean => ranges.some(([from, to]) => date >= from && date <= to);

function passDay(pass: PassProduct, mountain: Pick<Mountain, 'id' | 'passAffiliations'>, date: DateKey): PassDay | null {
  const rule = PASS_RULES[pass];
  if (!mountain.passAffiliations.includes(rule.network)) return null;
  const { id } = mountain;
  const no = (note: string): PassDay => ({ pass, covers: false, note, matters: true });
  const name = PASS_LABELS[pass];
  if (rule.excludes.includes(id) || (rule.only && !rule.only.includes(id)))
    return no(rule.unconfirmed.includes(id) ? `Probably not on the ${name}. Check before you go.` : `Not on the ${name}.`);
  const opens = rule.opensOn?.[id];
  if (opens && date < opens) return no(`Not on the ${name} until April.`);
  const blackout = within(date, rule.blackouts) && !rule.noBlackout.includes(id);
  if (blackout && !rule.unconfirmed.includes(id)) return no(`Blackout date on the ${name}.`);
  return {
    pass,
    covers: true,
    note: blackout ? `A blackout date on the ${name} at some mountains. Check this one before you go.` : (rule.days[id] ?? rule.always ?? null),
    matters: blackout || (rule.reserve?.includes(id) ?? false),
  };
}

/**
 * The rider's best pass for a mountain on a date: one that covers the day if any does, otherwise one that
 * nearly does with the reason it doesn't. Null when the mountain is on none of their networks.
 */
export function passOn(mountain: Pick<Mountain, 'id' | 'passAffiliations'>, passes: readonly PassProduct[], date: DateKey): PassDay | null {
  const days = passes.flatMap((pass) => passDay(pass, mountain, date) ?? []);
  return days.find((day) => day.covers) ?? days[0] ?? null;
}

/** The pass that gets the rider on the lifts here on this date, or null. */
export const passCovering = (mountain: Pick<Mountain, 'id' | 'passAffiliations'>, passes: readonly PassProduct[], date: DateKey): PassProduct | null => {
  const day = passOn(mountain, passes, date);
  return day?.covers ? day.pass : null;
};
