import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PlanChecklist } from '../../src/web/components/PlanChecklist';
import { mockApi, renderWithProviders } from './helpers';

const plan = (id: string, title: string, start: string) => ({
  id,
  serviceTypeId: 'st1',
  title,
  firstTimeStart: start,
  lastTimeEnd: start,
  songCount: 3,
});

function Harness({ initial = [] as string[], onChange = vi.fn(), keepIds, keepPlans }: { initial?: string[]; onChange?: (v: string[]) => void; keepIds?: string[]; keepPlans?: { id: string; title: string | null; date: string }[] }) {
  const [value, setValue] = useState(initial);
  return (
    <PlanChecklist
      id="t"
      serviceTypeId="st1"
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
      keepIds={keepIds}
      keepPlans={keepPlans}
    />
  );
}

describe('PlanChecklist', () => {
  it('lists plans in date order in a group labelled Plans and reports the order clicked', async () => {
    mockApi({
      'GET /api/pco/service-types/st1/plans': [
        plan('b', 'Second', '2026-12-20T15:00:00.000Z'),
        plan('a', 'First', '2026-12-13T15:00:00.000Z'),
      ],
    });
    const onChange = vi.fn();
    renderWithProviders(<Harness onChange={onChange} />);
    const group = await screen.findByRole('group', { name: 'Plans' });
    const boxes = await screen.findAllByRole('checkbox');
    expect(group).toContainElement(boxes[0]!);
    expect(boxes[0]).toHaveAccessibleName(/First/);
    expect(boxes[1]).toHaveAccessibleName(/Second/);
    await userEvent.click(boxes[1]!);
    await userEvent.click(boxes[0]!);
    expect(onChange).toHaveBeenLastCalledWith(['b', 'a']);
  });

  it('asks the server for 28 days back to 90 days ahead', async () => {
    const calls = mockApi({ 'GET /api/pco/service-types/st1/plans': [] });
    renderWithProviders(<Harness />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    const q = new URL(calls[0]!.url, 'http://x').searchParams;
    const days = (iso: string) => (new Date(iso).getTime() - Date.now()) / 86_400_000;
    expect(days(q.get('from')!)).toBeGreaterThan(-29);
    expect(days(q.get('from')!)).toBeLessThan(-27);
    expect(days(q.get('to')!)).toBeGreaterThan(89);
    expect(days(q.get('to')!)).toBeLessThan(91);
  });

  it('disables the unchecked boxes at 20 and says why', async () => {
    const many = Array.from({ length: 21 }, (_, i) => plan(`p${i}`, `Plan ${i}`, `2026-12-${String(i + 1).padStart(2, '0')}T15:00:00.000Z`));
    mockApi({ 'GET /api/pco/service-types/st1/plans': many });
    renderWithProviders(<Harness initial={many.slice(0, 20).map((p) => p.id)} />);
    const boxes = await screen.findAllByRole('checkbox');
    expect(boxes).toHaveLength(21);
    expect(boxes[20]).toBeDisabled();
    expect(boxes[0]).toBeEnabled();
    expect(screen.getByText('You can choose up to 20 plans.')).toBeInTheDocument();
    await userEvent.click(boxes[0]!);
    expect(boxes[20]).toBeEnabled();
  });

  it('still shows a kept plan outside the window, labelled from the mapping', async () => {
    mockApi({ 'GET /api/pco/service-types/st1/plans': [plan('a', 'Near', '2026-12-13T15:00:00.000Z')] });
    renderWithProviders(<Harness initial={['far']} keepIds={['far']} keepPlans={[{ id: 'far', title: 'Retreat', date: '2027-06-05' }]} />);
    const far = await screen.findByRole('checkbox', { name: /Retreat/ });
    expect(far).toBeChecked();
  });
});
