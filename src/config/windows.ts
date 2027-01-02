/** How far around the best time a departure still counts as the same good plan (`engine/windows.ts`). Our own choices. */
export const WINDOW = {
  /** Points out of 100 a day may lose and still be the same day: a tenth on the card's ten-point scale. */
  worthPoints: 1,
  /** A window may not quietly run into a slower drive than the one it is named for, minutes. */
  slowerMinutes: 10,
  /** Wider than this is no longer a plan, even when it is true. */
  maxMinutes: 75,
  /** Narrower than this is a time, not a window. */
  minMinutes: 10,
  /** Extra driving worth a warning: the same line `HEAD_HOME.slowMinutes` draws. */
  slowMinutes: 15,
  /** Driving saved that is worth moving the day for. */
  worthMovingMinutes: 20,
  /** And never by moving it more than this many minutes for each one saved: four hours earlier to save 20 minutes is no advice. */
  movedPerMinuteSaved: 5,
  /** Nobody drives to the mountains for less skiing than this because the road home would be quicker. */
  leastSkiMinutes: 180,
  /** How far past the window its warning looks. Later than this is a different day. */
  lookMinutes: 180,
} as const;
