import { type FormEvent, useId, useState } from 'react';
import { gpsOrigin } from '@/data/origins';
import type { Origin } from '@/domain/mountain';
import { type PlaceMatch, canFindAddresses, findPlaces } from '@/lib/places';

export interface OriginPickerProps {
  onChange: (origin: Origin) => void;
  /** Asked about somewhere the rider isn't, so where they are is no answer. */
  byAddress?: boolean;
}

type State =
  | { status: 'idle' }
  | { status: 'locating' }
  | { status: 'searching' }
  | { status: 'choosing'; matches: PlaceMatch[] }
  | { status: 'problem'; from: 'gps' | 'address'; message: string };

const GEOLOCATION_OPTIONS: PositionOptions = {
  // Driving-origin selection wants the best fix the device can give, not the
  // battery-friendly default.
  enableHighAccuracy: true,
  timeout: 10_000,
  maximumAge: 0,
};

const locationProblem = (error: GeolocationPositionError): string => {
  if (error.code === error.PERMISSION_DENIED) return 'Location access is off. Set an address instead.';
  if (error.code === error.TIMEOUT) return 'Your location took too long to find. Set an address instead.';
  return "Couldn't find your location. Set an address instead.";
};

/**
 * Where you're starting from, two ways: where you are now, or an address, town
 * or ZIP. The browser is only asked for a location on tap, and the exact point
 * is the start; neither answer is ever moved to the nearest city.
 */
export function OriginPicker({ onChange, byAddress = false }: OriginPickerProps) {
  const [state, setState] = useState<State>({ status: 'idle' });
  const [query, setQuery] = useState('');
  const inputId = useId();
  const statusId = useId();
  const addresses = canFindAddresses();
  const busy = state.status === 'locating' || state.status === 'searching';
  const problem = state.status === 'problem' ? state : null;

  const choose = (origin: Origin) => {
    setState({ status: 'idle' });
    onChange(origin);
  };

  const locate = () => {
    if (!navigator.geolocation) {
      setState({ status: 'problem', from: 'gps', message: "This browser can't share your location. Set an address instead." });
      return;
    }
    setState({ status: 'locating' });
    navigator.geolocation.getCurrentPosition(
      (position) => choose(gpsOrigin(position.coords.latitude, position.coords.longitude)),
      (error) => setState({ status: 'problem', from: 'gps', message: locationProblem(error) }),
      GEOLOCATION_OPTIONS,
    );
  };

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const fail = (message: string) => setState({ status: 'problem', from: 'address', message });
    if (query.trim().length < 2) {
      fail(addresses ? 'Type an address, town or ZIP.' : 'Type a city.');
      return;
    }
    setState({ status: 'searching' });
    try {
      const matches = await findPlaces(query);
      if (matches.length === 1) choose(matches[0]!.origin);
      else if (matches.length > 1) setState({ status: 'choosing', matches });
      else if (!addresses) fail('The demo only knows the bigger cities near the mountains. Try Denver, Salt Lake City or Reno.');
      else fail(/^\d+\s/.test(query.trim()) ? 'No match for that address. Add its town and state, or use the ZIP alone.' : 'No match for that. Try the town and state, or a ZIP.');
    } catch {
      fail("Address lookup isn't answering. Try again in a minute.");
    }
  };

  return (
    <div className="originpicker">
      {!byAddress && (
        <button type="button" className="originpicker-locate" onClick={locate} disabled={busy} aria-busy={state.status === 'locating'}>
          {state.status === 'locating' ? 'Finding your location…' : 'Use my current location'}
        </button>
      )}
      {problem?.from === 'gps' && (
        <p className="originpicker-problem" role="alert">
          {problem.message}
        </p>
      )}

      <form className="originpicker-address" onSubmit={search} noValidate>
        <label className="originpicker-label" htmlFor={inputId}>
          {byAddress ? (addresses ? 'Home address, town or ZIP' : 'Home city') : addresses ? 'Or set an address' : 'Or set a city'}
        </label>
        <div className="originpicker-field">
          <input
            id={inputId}
            type="text"
            name="address"
            enterKeyHint="search"
            autoCapitalize="words"
            spellCheck={false}
            maxLength={140}
            placeholder={addresses ? 'Street address, town or ZIP' : 'Denver, Reno, Santa Fe…'}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              // What was found, or wasn't, was about the old text.
              if (!busy) setState({ status: 'idle' });
            }}
            aria-invalid={problem?.from === 'address' || undefined}
            aria-describedby={problem?.from === 'address' ? statusId : undefined}
          />
          <button type="submit" className="originpicker-set" disabled={busy} aria-busy={state.status === 'searching'}>
            {state.status === 'searching' ? 'Looking…' : 'Set'}
          </button>
        </div>
        {problem?.from === 'address' && (
          <p id={statusId} className="originpicker-problem" role="alert">
            {problem.message}
          </p>
        )}
      </form>

      {state.status === 'choosing' && (
        <div className="originpicker-matches" role="group" aria-label="Which one?">
          <p role="status">Which one?</p>
          <ul>
            {state.matches.map((match) => (
              <li key={match.label}>
                <button type="button" onClick={() => choose(match.origin)}>
                  {match.label}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="originpicker-privacy">
        {addresses
          ? 'An address is looked up with the US Census Bureau or Open-Meteo and remembered on this device only. Your current location is never saved.'
          : 'Remembered on this device only. Your current location is never saved.'}
      </p>
    </div>
  );
}
