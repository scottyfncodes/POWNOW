/** The map is its own download. When it doesn't arrive (no signal, or a new version just went out) the page around it still works. */
export function MapUnavailable() {
  return (
    <div className="shell homeerror" role="alert">
      <p className="picks-lead">The map didn't load. Check your signal, then try again.</p>
      <button type="button" className="button picks-retry" onClick={() => window.location.reload()}>
        Try again
      </button>
    </div>
  );
}
