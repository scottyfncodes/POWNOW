import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { buildPlan } from '@/engine/plan';
import { testInputs, testOperations } from '@/test/fixtures';
import { MountainCard } from './MountainCard';

describe('MountainCard — a plan\'s cover, and the button that opens it', () => {
  it('leads with the rank, the name and the verdict, and answers where, when, how long and how much', () => {
    const plan = buildPlan(testInputs());
    render(
      <ul>
        <MountainCard plan={plan} rank={1} why="Fresher snow and a shorter drive." onOpen={() => {}} />
      </ul>,
    );
    const card = screen.getByRole('button');
    expect(card.textContent).toMatch(/^BEST/);
    expect(card.textContent).toContain(plan.mountain.shortName);
    expect(card.textContent).toContain(plan.verdict);
    expect(card.textContent).toContain('Fresher snow and a shorter drive.');
    // Where, when to leave and when to head home, all on the cover, above the reasons.
    const text = card.textContent!;
    expect(text).toMatch(/Leave home\d+:\d\d.*AM.*up.*Head home\d+:\d\d.*PM.*back/);
    expect(text.indexOf('Head home')).toBeLessThan(text.indexOf('Fresher snow'));
    expect(screen.getByText('On snow')).toBeInTheDocument();
    expect(screen.getByText('Ticket')).toBeInTheDocument();
    expect(screen.getByText(/full day plan/i)).toBeInTheDocument();
  });

  it('numbers every card after the winner and shows its trade-offs against the winner', () => {
    const plan = buildPlan(testInputs());
    plan.tradeoffs = [
      { text: 'Closer', better: true },
      { text: 'Less snow', better: false },
    ];
    render(
      <ul>
        <MountainCard plan={plan} rank={3} onOpen={() => {}} />
      </ul>,
    );
    expect(screen.getByText('#3')).toBeInTheDocument();
    expect(screen.getByText(/Closer/).className).toContain('is-better');
    expect(screen.getByText(/Less snow/).className).toContain('is-worse');
  });

  it('calls it a BEST BET, not a BEST, when the day is a projection', () => {
    const plan = buildPlan(testInputs());
    render(
      <ul>
        <MountainCard plan={plan} rank={1} projected onOpen={() => {}} />
      </ul>,
    );
    expect(screen.getByText('BEST BET')).toBeInTheDocument();
  });

  it('never wears BEST on a day to stay home, and says what to sort before leaving', () => {
    const plan = buildPlan(testInputs());
    const rule = { from: '2027-01-02', to: '2027-05-02', days: 'weekends' as const, until: 780, action: 'reserve' as const, text: 'Reserve a space first.', url: 'https://example.com' };
    render(
      <ul>
        <MountainCard plan={{ ...plan, parkingRule: rule, passMatters: true, passNote: 'Blackout date on the Ikon Base Pass.' }} rank={1} leastBad onOpen={() => {}} />
      </ul>,
    );
    const text = screen.getByRole('button').textContent!;
    expect(text).toMatch(/^LEAST BAD/);
    expect(text).toContain('Parking Reserve a space first.');
    expect(text).toContain('Pass Blackout date on the Ikon Base Pass.');
  });

  it('drops the score and the day stats for a closed mountain — nothing to time', () => {
    const plan = buildPlan(testInputs({ operations: testOperations({ status: 'closed' }) }));
    render(
      <ul>
        <MountainCard plan={plan} rank={2} onOpen={() => {}} />
      </ul>,
    );
    expect(plan.offSeasonMessage).not.toBeNull();
    expect(screen.queryByText('Leave')).not.toBeInTheDocument();
    expect(screen.queryByText(/out of 10/i)).not.toBeInTheDocument();
    expect(screen.getByText(/see the mountain/i)).toBeInTheDocument();
  });

  it('the whole card is the button', async () => {
    const onOpen = vi.fn();
    const plan = buildPlan(testInputs());
    render(
      <ul>
        <MountainCard plan={plan} rank={1} onOpen={onOpen} />
      </ul>,
    );
    await userEvent.setup().click(screen.getByText(plan.verdict));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('never labels an uncallable mountain BEST, even at the top of the list', () => {
    const plan = buildPlan(testInputs({ weather: 'unavailable', usingDemoData: false }));
    expect(plan.noCall).not.toBeNull();
    render(
      <ul>
        <MountainCard plan={plan} rank={1} why="" onOpen={() => {}} />
      </ul>,
    );
    expect(screen.getByRole('button').textContent).not.toMatch(/^BEST/);
  });
});


describe('MountainCard — what is open, so mountains compare on terrain too', () => {
  const renderCard = (plan: ReturnType<typeof buildPlan>) =>
    render(
      <ul>
        <MountainCard plan={plan} rank={2} onOpen={() => {}} />
      </ul>,
    );

  it('counts runs where the lift report counts them', () => {
    renderCard(buildPlan(testInputs({ operations: testOperations({ trailsOpen: 40, trailsTotal: 147 }) })));
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.getByText('40 of 147 runs')).toBeInTheDocument();
  });

  it('falls back to lifts, never calling a lift share terrain', () => {
    renderCard(buildPlan(testInputs({ operations: testOperations({ liftsExpectedOpen: 12, liftsTotal: 20 }) })));
    expect(screen.getByText('12 of 20 lifts')).toBeInTheDocument();
  });

  it('says there is no lift report rather than guessing', () => {
    renderCard(buildPlan(testInputs({ operations: 'unavailable' })));
    expect(screen.getByText('No lift report')).toBeInTheDocument();
  });
});
