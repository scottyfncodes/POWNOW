import type { SkiDayPlan } from '@/domain/plan';

/** What has to be sorted before leaving the house: a parking reservation, a pass that isn't good that day. Spans, for inside a card's button. */
export function BeforeYouGo({ plan }: { plan: SkiDayPlan }) {
  const lines = [
    plan.parkingRule && { key: 'Parking', text: plan.parkingRule.text },
    plan.passMatters && plan.passNote && { key: 'Pass', text: plan.passNote },
  ].filter((line) => !!line);
  return lines.map(({ key, text }) => (
    <span key={key} className="beforeyougo">
      <span className="outlookline-key">{key}</span> {text}
    </span>
  ));
}
