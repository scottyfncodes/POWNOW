export const PLACE_QUERY_MAX: number;
export interface Place {
  name: string;
  label: string;
  lat: number;
  lon: number;
  exact: boolean;
}
export function splitTown(query: string): { town: string; state: string | null };
export function placesFromCensus(payload: unknown): Place[];
export function placesFromTowns(
  payload: unknown,
  wanted: { town: string; state: string | null },
  isWest: (point: { lat: number; lon: number }) => boolean,
): Place[];
export function findPlaces(
  query: string,
  io: { fetchJson: (url: string) => Promise<unknown>; isWest: (point: { lat: number; lon: number }) => boolean },
): Promise<Place[]>;
