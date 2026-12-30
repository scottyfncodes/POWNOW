/** How the "I'm at the mountain" answer reads the rest of the day (`engine/headHome.ts`). */
export const HEAD_HOME = {
  /** The last departure considered. Past this the usual rush is over and the app has nothing to add. */
  lastDepartureHour: 21,
  stepMinutes: 15,
  /** This many minutes over the quickest drive still to come is a time to avoid. Less is not worth planning a day around. */
  slowMinutes: 15,
  /** Two drives this close are the same drive. */
  evenMinutes: 10,
  /**
   * Arrival is a range. These shares of the drive either side of the estimate are an allowance we chose, wider when
   * nothing has timed the road and wider again with weather or a report to worry about. Not a measured error.
   */
  range: {
    live: { early: 0.05, late: 0.15 },
    typical: { early: 0.08, late: 0.25 },
    concernLate: 0.15,
  },
} as const;
