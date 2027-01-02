import type { ReactNode } from 'react';
import { openSummary } from '@/domain/conditions';
import { type Mountain, PASS_LABELS } from '@/domain/mountain';
import type { SkiDayPlan } from '@/domain/plan';
import { formatPrice } from '@/domain/pricing';
import { formatClock, formatDuration } from '@/domain/time';
import { formatSnow, type SnowKind, type SnowMode, type SnowRow, snowLevel } from '@/engine/snowReport';
import { SNOW_STATE_LABEL } from '@/engine/snowState';
import { SnowOutlook } from '@/ui/components/SnowOutlook';
import { shortTimingLabel } from '@/ui/components/timingLabel';
import { planTier } from '@/ui/scoreTier';

/*
 * The page's one row, whatever the list is sorted by: its place, the
 * mountain, the number it was sorted by on the right, and under the name only
 * what that number rests on.
 */
function Row({ mark, name, amount, amountClass, missing = false, onOpen, children }: {
  mark: string;
  name: string;
  amount: ReactNode;
  amountClass: string;
  missing?: boolean;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <li>
      <button type="button" className={`snowrow${missing ? ' is-missing' : ''}`} onClick={onOpen}>
        <span className="snowrow-rank numeral" aria-hidden="true">
          {mark}
        </span>
        <span className="snowrow-identity">
          <span className="snowrow-name">{name}</span>
          {children}
        </span>
        <span className={`snowrow-amount numeral ${amountClass}`}>{amount}</span>
      </button>
    </li>
  );
}

const where = (mountain: Mountain) => `${mountain.region}, ${mountain.state}`;

/** A mountain in the ranking: when to leave, what's new, what's open, what it costs, and anything that could spoil it. */
export function RankedRow({ plan, rank, onOpen }: { plan: SkiDayPlan; rank: number; onOpen: () => void }) {
  if (plan.offSeasonMessage || plan.noCall) {
    return (
      <Row mark={`${rank}`} name={plan.mountain.name} amount="–" amountClass="is-level-0" missing onOpen={onOpen}>
        <span className="snowrow-sub">{plan.offSeasonMessage ? plan.offSeasonMessage.line : plan.noCall}</span>
      </Row>
    );
  }
  const tier = planTier(plan);
  const snow =
    plan.freshSnowIn == null ? 'Snow feed down' : plan.freshSnowIn > 0 ? `${formatSnow('fallen', plan.freshSnowIn)} overnight` : SNOW_STATE_LABEL[plan.snowState];
  const cost = plan.passCoverage
    ? `On your ${PASS_LABELS[plan.passCoverage]}`
    : plan.ticket
      ? formatPrice(plan.ticket.adultDay, plan.ticket.currency)
      : null;
  const passProblem = plan.passMatters && !plan.passCoverage && plan.passNote;
  const risk = plan.score.risks.find((entry) => entry.severity === 'serious');
  return (
    <Row
      mark={`${rank}`}
      name={plan.mountain.name}
      amount={
        tier ? (
          <>
            {plan.score.score.toFixed(1)}
            <span className="visually-hidden"> out of 10</span>
          </>
        ) : (
          '–'
        )
      }
      amountClass={tier ? `is-${tier}` : 'is-level-0'}
      missing={!tier}
      onOpen={onOpen}
    >
      <span className="snowrow-sub numeral">
        {plan.departure
          ? `Leave ${formatClock(plan.departure.departure)}, ${formatDuration(plan.departure.driveMinutes)} up${plan.return ? `, ${formatDuration(plan.return.driveMinutes)} back` : ''}`
          : shortTimingLabel(plan)}
      </span>
      <span className="snowrow-evidence is-day numeral">
        <span>{snow}</span>
        <span>{openSummary(plan.operations, 'short') ?? 'No lift report'}</span>
        {cost && <span>{cost}</span>}
        {passProblem && <span>{passProblem.replace(/\.$/, '')}</span>}
        {plan.parkingRule?.action === 'reserve' && <span>Reserve parking first</span>}
      </span>
      {plan.notWorthIt ? (
        <span className="snowrow-risk">Not worth the drive: {plan.notWorthIt}</span>
      ) : (
        risk && <span className="snowrow-risk">Watch out: {risk.title}</span>
      )}
    </Row>
  );
}

/** A mountain the ranking left out, and which rule left it out. It still opens its page. */
export function UnrankedRow({ mountain, reason, onOpen }: { mountain: Mountain; reason: string; onOpen: () => void }) {
  return (
    <Row mark="–" name={mountain.name} amount="" amountClass="is-level-0" missing onOpen={onOpen}>
      <span className="snowrow-sub">{where(mountain)}</span>
      <span className="snowrow-evidence">{reason}</span>
    </Row>
  );
}

const KIND_CHIP: Record<SnowKind, { label: string; className: string }> = {
  measured: { label: 'Measured', className: 'chip-live' },
  modeled: { label: 'Modeled', className: 'chip-modeled' },
  forecast: { label: 'Forecast', className: 'chip-projected' },
};

/** A mountain by its snow. The number names its evidence; no number says why, and never reads zero. */
export function SnowListRow({ row, mode, rank, loading, onOpen }: { row: SnowRow; mode: SnowMode; rank: number; loading: boolean; onOpen: () => void }) {
  const chip = KIND_CHIP[row.kind];
  const has = row.value !== null;
  return (
    <Row
      mark={has ? `${rank}` : '–'}
      name={row.mountain.name}
      amount={loading ? '…' : has ? formatSnow(mode, row.value as number) : '–'}
      amountClass={`is-level-${snowLevel(mode, row.value)}`}
      missing={!has}
      onOpen={onOpen}
    >
      <span className="snowrow-sub">{where(row.mountain)}</span>
      {!loading && has && (
        <span className="snowrow-evidence">
          <span className={`chip ${chip.className} snowrow-chip`}>{chip.label}</span>
          {row.station && (
            <span>
              {row.station.name}, {row.station.distanceMiles.toFixed(row.station.distanceMiles < 10 ? 1 : 0)} mi
            </span>
          )}
          {row.detail && <span>{row.detail}</span>}
          {mode === 'coming' && <SnowOutlook outlook={row.outlook} />}
        </span>
      )}
      {!loading && !has && <span className="snowrow-evidence">{row.missing}</span>}
    </Row>
  );
}
