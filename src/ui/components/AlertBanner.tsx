import { mostSevere, type WeatherAlert } from '@/domain/alerts';

/**
 * Official alerts, in the skier's own words. Warnings that count as risks are
 * shown by the risk notice instead (`RiskNotice`), so callers pass only the
 * rest here: advisories and statements worth knowing about.
 */
export function AlertBanner({ alerts }: { alerts: WeatherAlert[] }) {
  const alert = mostSevere(alerts);
  if (!alert) return null;

  const expires = new Date(alert.expires);
  const expiresLabel = Number.isNaN(expires.getTime())
    ? null
    : expires.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

  return (
    <div className={`alertbanner is-${alert.severity}`} role="status">
      <p className="alertbanner-event">{alert.event.toUpperCase()}</p>
      <p className="alertbanner-headline">
        {alert.headline}
        {expiresLabel && ` Until ${expiresLabel}.`}
      </p>
    </div>
  );
}
