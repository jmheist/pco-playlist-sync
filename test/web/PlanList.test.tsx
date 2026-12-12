import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { PlanList } from '../../src/web/components/PlanList';
import { mapping } from './fixtures';
import { mockApi, renderWithProviders, type Handler } from './helpers';

const plan = (id: string, title: string | null, start: string) => ({
  id,
  serviceTypeId: 'st1',
  title,
  firstTimeStart: start,
  lastTimeEnd: new Date(new Date(start).getTime() + 2 * 3_600_000).toISOString(),
  songCount: 4,
});
const future = [
  plan('p1', 'Funeral for Smith', '2099-12-20T15:00:00.000Z'),
  plan('p2', 'Christmas morning', '2099-12-25T15:00:00.000Z'),
  plan('p3', 'New Year', '2100-01-03T15:00:00.000Z'),
];
const result = (m = mapping()) => ({ mapping: m, sync: null });

function base(extra: Record<string, unknown> = {}, plans = future) {
  return mockApi({ 'GET /api/pco/service-types/st1/plans': plans, ...extra } as Record<string, Handler | object>);
}
const row = async (text: RegExp) => (await screen.findByText(text, { selector: '.plan-row-label' })).closest('li')!;

describe('PlanList', () => {
  it('marks the first unskipped plan as Next and skips a plan with a POST', async () => {
    const calls = base({ 'POST /api/mappings/m1/skip': result() });
    renderWithProviders(<PlanList m={mapping()} globalWords={[]} />);
    const r1 = await row(/Funeral for Smith/);
    expect(within(r1).getByText('Next')).toBeInTheDocument();
    await userEvent.click(within(r1).getByRole('button', { name: /^Skip .*Funeral for Smith/ }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: '/api/mappings/m1/skip', body: { planId: 'p1' } }));
  });

  it('shows a one-plan skip with Un-skip (DELETE) and a note that the setlist follows the next plan', async () => {
    const calls = base({ 'DELETE /api/mappings/m1/skip/p1': result() });
    renderWithProviders(<PlanList m={mapping({ skippedPlanIds: ['p1'] })} globalWords={[]} />);
    const r1 = await row(/Funeral for Smith/);
    expect(within(r1).getByText('Skipped')).toBeInTheDocument();
    expect(screen.getByText(/^Skipping .*Funeral for Smith, so this setlist follows .*Christmas morning\.$/)).toBeInTheDocument();
    expect(within(await row(/Christmas morning/)).getByText('Next')).toBeInTheDocument();
    await userEvent.click(within(r1).getByRole('button', { name: /^Un-skip .*Funeral for Smith/ }));
    await waitFor(() => expect(calls.find((c) => c.method === 'DELETE')?.path).toBe('/api/mappings/m1/skip/p1'));
  });

  it('shows a word skip from Settings with no button, linking to Settings', async () => {
    base();
    renderWithProviders(<PlanList m={mapping()} globalWords={['Funeral']} />);
    const r1 = await row(/Funeral for Smith/);
    const link = within(r1).getByText("Skipped: title contains 'Funeral' (all playlists)");
    expect(link).toHaveAttribute('href', '/settings#skip-words');
    expect(within(r1).queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows a playlist word skip as plain text, not a button or link', async () => {
    base();
    renderWithProviders(<PlanList m={mapping({ skipWords: ['funeral'] })} globalWords={[]} />);
    const r1 = await row(/Funeral for Smith/);
    const tag = within(r1).getByText("Skipped: title contains 'funeral' (this playlist)");
    expect(tag.tagName).toBe('SPAN');
    expect(within(r1).queryByRole('button', { name: /this playlist/ })).not.toBeInTheDocument();
    expect(within(r1).queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows Pinned instead of Next when pinned', async () => {
    base();
    renderWithProviders(<PlanList m={mapping({ pinnedPlanId: 'p2' })} globalWords={[]} />);
    expect(within(await row(/Christmas morning/)).getByText('Pinned')).toBeInTheDocument();
    expect(screen.queryByText('Next')).not.toBeInTheDocument();
  });

  it('lists a songbook window with past plans', async () => {
    const calls = base({}, [plan('old', 'Old service', '2020-01-05T15:00:00.000Z'), ...future]);
    renderWithProviders(<PlanList m={mapping({ type: 'songbook' })} globalWords={[]} />);
    expect(await row(/Old service/)).toBeInTheDocument();
    expect(screen.queryByText('Next')).not.toBeInTheDocument();
    expect(calls[0]!.url).toMatch(/from=.*&to=|to=.*&from=/);
  });

  it('fetches a 52-weeks-each-way songbook in two requests within 400 days and lists both parts', async () => {
    const now = Date.now();
    const at = (d: number) => new Date(now + d * 86_400_000).toISOString();
    const calls = mockApi({
      'GET /api/pco/service-types/st1/plans': (c: { url: string }) => {
        const q = new URLSearchParams(c.url.split('?')[1]);
        return new Date(q.get('from')!).getTime() < now - 86_400_000 * 10
          ? [plan('back', 'Last spring', at(-200))]
          : [plan('ahead', 'Next summer', at(200))];
      },
    } as Record<string, Handler | object>);
    renderWithProviders(<PlanList m={mapping({ type: 'songbook', weeksBack: 52, weeksAhead: 52 })} globalWords={[]} />);
    expect(await row(/Last spring/)).toBeInTheDocument();
    expect(await row(/Next summer/)).toBeInTheDocument();
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      const q = new URLSearchParams(c.url.split('?')[1]);
      expect((new Date(q.get('to')!).getTime() - new Date(q.get('from')!).getTime()) / 86_400_000).toBeLessThanOrEqual(400);
    }
  });

  it('the pinned plan has a Skip button that POSTs the skip', async () => {
    const calls = base({ 'POST /api/mappings/m1/skip': result() });
    renderWithProviders(<PlanList m={mapping({ pinnedPlanId: 'p2' })} globalWords={[]} />);
    const r2 = await row(/Christmas morning/);
    expect(within(r2).getByText('Pinned')).toBeInTheDocument();
    await userEvent.click(within(r2).getByRole('button', { name: /^Skip .*Christmas morning/ }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: '/api/mappings/m1/skip', body: { planId: 'p2' } }));
  });

  it('shows no statuses or buttons until the global skip words have loaded', async () => {
    base();
    renderWithProviders(<PlanList m={mapping()} globalWords={undefined} />);
    await row(/Funeral for Smith/);
    expect(screen.queryByText('Next')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
