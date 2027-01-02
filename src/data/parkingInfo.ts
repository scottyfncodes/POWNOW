import type { ParkingInfo } from '@/domain/parking';
import { at } from '@/domain/time';
import { REGION_DATASETS } from '@/data/regions';

/**
 * Each resort's own published parking structure — researched via web search
 * against the resort's own site or, where the resort itself doesn't publish
 * a dedicated parking page, a clearly-credited town/transportation-authority
 * page (e.g. Breckenridge's parking is run by the Town of Breckenridge, not
 * the resort). The Front Range and Summit entries were checked again in January
 * 2027 against the 2026-27 season's pages; a note that could only be found for
 * an earlier season says which. Treat as a strong starting point, not
 * self-updating; a human should spot-check before relying on it for a date.
 *
 * `pick.toLiftMinutes` is POW NOW's own estimate, set from how each lot reaches
 * the lift (a walk, a gondola, a shuttle). Nobody publishes one, and the panel
 * says so.
 *
 * `status` is always `'unknown'` here: none of these sources expose live
 * per-lot occupancy publicly. See `domain/parking.ts` and
 * `providers/live/parking.ts` for why that is honest rather than a gap to
 * paper over.
 */
const CORE_PARKING_INFO: Record<string, ParkingInfo> = {
  vail: {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'The Town of Vail runs the parking: the Vail Village and Lionshead structures, and the Ford Park, Soccer and Red Sandstone lots. Paid from November 20, 2026 to April 18, 2027.',
      'The two structures are free to enter after 3 PM.',
    ],
    infoUrl: 'https://www.vail.gov/government/departments/transportation-services/parking-information-winter-2026-27',
    pick: { lot: 'the Lionshead structure', toLiftMinutes: 25, why: 'Paid. A short walk to the Eagle Bahn gondola, and the Village structure is the backup.' },
  },
  'beaver-creek': {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'Elk and Bear Lots are paid before 1 PM and free after. A free shuttle runs from both to the Village.',
      'Ford Hall and Villa Montane are paid parking structures in the Village.',
      "The 2026-27 rates weren't published anywhere we could find.",
    ],
    infoUrl: 'https://www.beavercreek.com/travel-guide/where-to-park-at-beaver-creek.aspx',
    pick: { lot: 'the Bear Lot', toLiftMinutes: 35, why: 'Paid before 1 PM. The free shuttle to the Village is most of the wait.' },
  },
  breckenridge: {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      "You can reserve a space at North Gondola, Peak 9 and Stables, at least a day ahead. It's held until noon.",
      'The Free Skier Shuttle Lot on McCain Drive is free every day, 6 AM to 11 PM, with no reservation. The bus into town adds time.',
      "F Lot is paid and can't be reserved.",
    ],
    infoUrl: 'https://www.breckpark.com/skier-parking',
    pick: { lot: 'North Gondola', toLiftMinutes: 25, why: 'Paid, next to the gondola. Reserve the day before and the space is held until noon.' },
  },
  keystone: {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'River Run and Mountain House East are free. River Run usually fills by 10 AM on winter weekends and holidays.',
      'Mountain House West is paid.',
    ],
    infoUrl: 'https://www.keystoneresort.com/travel-guide/where-to-park-at-keystone.aspx',
    pick: { lot: 'River Run', toLiftMinutes: 20, why: 'Free, and a walk to the gondola. Keystone says it usually fills by 10 AM on weekends and holidays.' },
  },
  'crested-butte': {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'Two free lots (Snowmass Road; Treasury/Gothic) with free Mountain Express/RTA bus service to the mountain.',
      'Paid options include a season parking permit and heated day parking at Mountaineer Square.',
    ],
    infoUrl: 'https://www.parkcrestedbutte.com/crestedbuttemountainresort',
  },
  'winter-park': {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'No reservations. G Lot is free with a shuttle every day from 7:40 AM to 5:30 PM, through April 4. The Old Town lots only have a shuttle on weekends and holidays.',
      'The Vintage Lot is $10 on weekdays and $35 on weekends and holidays, with the Cabriolet lift to the Village.',
      'The Village garage is $40 on weekdays and $50 on weekends, or $25 from noon.',
    ],
    infoUrl: 'https://www.winterparkresort.com/plan-your-trip/getting-here/resort-parking',
    pick: { lot: 'G Lot', toLiftMinutes: 30, why: 'Free, with a shuttle to the base. The Vintage Lot is quicker, and paid.' },
  },
  purgatory: {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'Free parking in the Main Village Lot and Overflow Lot.',
      'Free shuttle runs from the overflow lots to the base area, 8am–5pm daily during mountain operations.',
      'The official Purgatory Resort app reports same-day parking-lot status; this page cannot see that feed.',
    ],
    infoUrl: 'https://www.purgatory.ski/transportation-and-shuttle-services/',
    contact: '(970) 426-7282 (Transportation)',
  },
  copper: {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'The Alpine and Far East lots are free seven days a week, with a free shuttle to the villages.',
      'Ten Mile, Chapel, Union Creek, Beeler and Wheeler are paid.',
    ],
    infoUrl: 'https://www.coppercolorado.com/the-mountain/getting-to-around-copper/parking/',
    pick: { lot: 'the Alpine Lot', toLiftMinutes: 28, why: 'Free, with a free shuttle to the lifts.' },
  },
  'wolf-creek': {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'Free parking across the Upper, Lower, Alberta and Tranquility lots, no reservations.',
      'Free shuttle runs from the lower/overflow lots to the base area.',
    ],
    infoUrl: 'https://wolfcreekski.com/parking-at-wolf-creek-ski-area-co/',
  },
  'arapahoe-basin': {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'partial',
    freeOptionAvailable: true,
    notes: [
      'Saturdays and Sundays from January 2 to May 2, 2027, every car arriving between 6 AM and 1 PM needs a reservation. Most lots are $20, and the Admin Lot is $40.',
      'With four or more people in the car the reservation is free, and you still have to make one.',
      'More weekend spaces are released on Mondays at 2 PM. Cancel by 9 AM on the day: a no-show is charged $100.',
      'On weekdays, and after 1 PM on weekends, parking is free and first come. The Beach needs a reservation every day.',
      "One of A-Basin's own pages gives January 16 as the start instead, and none says whether a holiday Monday counts. Check the parking site for your date.",
    ],
    infoUrl: 'https://www.parkabasin.com/',
    pick: { lot: 'Early Riser or High Noon', toLiftMinutes: 15, why: 'Both are at the base. On a weekend morning, reserve one first.' },
    rules: [
      {
        from: '2027-01-02',
        to: '2027-05-02',
        days: 'weekends',
        until: at(13),
        action: 'reserve',
        text: 'Reserve a space before you leave home. On weekends every car arriving before 1\u00a0PM needs one.',
        url: 'https://www.parkabasin.com/',
      },
    ],
  },
  loveland: {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: ['All parking is free at both base areas, with no reservations.', 'A free shuttle links the Basin and the Valley.'],
    infoUrl: 'https://www.skiloveland.com/plan-your-trip/faq/',
    pick: { lot: 'the Basin', toLiftMinutes: 15, why: 'Free, with a short walk to the lifts.' },
  },
  eldora: {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'Driving alone costs about $10 on weekends, some holidays, and weekdays with ten inches or more of new snow. Two or more in the car is free.',
      'Cars with three or more get the closest spaces, near Alpenglow.',
      "RTD's NB bus runs from Downtown Boulder Station to the base.",
    ],
    infoUrl: 'https://www.eldora.com/the-mountain/questions/getting-to-eldora/',
    pick: { lot: 'the main lots', toLiftMinutes: 18, why: 'Free with two or more in the car.' },
    rules: [
      {
        from: '2026-11-20',
        to: '2027-04-30',
        days: 'weekends',
        until: at(16),
        action: 'pay',
        text: "Driving alone costs about $10 on weekends. With two or more in the car it's free.",
        url: 'https://www.eldora.com/the-mountain/questions/getting-to-eldora/',
      },
    ],
  },
  monarch: {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'All parking at Monarch is free and first-come. The lots sit right at the base off US-50, no shuttle, no reservation system.',
      'The main lots fill on powder weekends; overflow parks along the access road and walks in.',
    ],
    infoUrl: 'https://skimonarch.com',
    pick: { lot: 'the base lots', toLiftMinutes: 15, why: 'Free, and right at the lifts.' },
  },
  telluride: {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'not-required',
    freeOptionAvailable: true,
    notes: [
      'Mountain Village: the Gondola Parking Garage beside the gondola is paid day parking; the free gondola links Mountain Village and the town of Telluride.',
      'Town of Telluride: paid on-street and lot parking downtown; the Carhenge lot is the free day-skier option, a short walk to the Oak Street gondola station.',
    ],
    infoUrl: 'https://tellurideskiresort.com',
  },
  steamboat: {
    status: 'unknown',
    occupied: null,
    capacity: null,
    reservationRequired: 'partial',
    freeOptionAvailable: true,
    notes: [
      'The Meadows Lot is free Monday to Thursday outside peak periods, and $15 Friday to Sunday for one or two people. Three or more park free without a reservation.',
      'The Upper Knoll Lot is $20 on weekdays and $25 on weekends and peak days. Three or more park free there with a reservation made ahead.',
      'The Lower Knoll Lot is $25 Monday to Thursday and $45 on weekends and peak days.',
      'Meadows and Upper Knoll are free after 1 PM.',
    ],
    infoUrl: 'https://www.steamboat.com/winter-parking/parking-basics',
    pick: { lot: 'the Meadows Lot', toLiftMinutes: 30, why: 'The cheapest lot, and free with three in the car.' },
  },
};

export const PARKING_INFO: Record<string, ParkingInfo> = Object.assign(
  {},
  CORE_PARKING_INFO,
  ...REGION_DATASETS.map((dataset) => dataset.parking),
);

export const parkingInfoFor = (mountainId: string): ParkingInfo | null => PARKING_INFO[mountainId] ?? null;
