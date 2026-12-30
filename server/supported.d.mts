export const SUPPORTED_CITIES: Record<string, { origin: string; destinations: string[] }>;
export const SUPPORTED_DESTINATIONS: string[];
export const SUPPORTED_WEATHER_POINTS: { forecast: string[]; point: string[]; drive: string[] };
export const FORECAST_POINT_MOUNTAINS: Record<string, string[]>;
export const SNOTEL_HISTORY_STATIONS: Record<string, { expectedName: string; mountainIds: string[] }>;
export const CORRIDOR_HISTORY_HIGHWAYS: { corridorId: string; routes: { ascending: string; descending: string }; fromMarker: number; toMarker: number }[];
