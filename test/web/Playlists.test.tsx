import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { shortDay } from '../../src/web/planSummary';
import { Playlists } from '../../src/web/pages/Playlists';
import { mapping } from './fixtures';
import { mockApi, renderWithProviders, reply, type Handler } from './helpers';

const plan = (id: string, title: string | null, start: string) => ({
  id,
  serviceTypeId: 'st1',
  title,
  firstTimeStart: start,
  lastTimeEnd: new Date(new Date(start).getTime() + 2 * 3_600_000).toISOString(),
  songCount: 4,
});
const plans = [
  plan('past', 'Long ago', '2020-01-05T15:00:00.000Z'),
  plan('p8', 'Christmas morning', '2099-12-25T15:00:00.000Z'),
  plan('p9', 'Christmas evening', '2099-12-25T22:00:00.000Z'),
  plan('p10', 'New Year', '2100-01-03T15:00:00.000Z'),
];
const settings = {
  syncIntervalMinutes: 60,
  matchThreshold: 0.75,
  closeCallMargin: 0.05,
  logRetentionDays: 365,
  orgTimeZone: 'UTC',
  updateChannel: 'stable',
  setupComplete: true,
  skipWords: [],
};

function base(extra: Record<string, unknown> = {}) {
  return mockApi({
    'GET /api/mappings': [mapping()],
    'GET /api/pco/service-types/st1/plans': plans,
    'GET /api/settings': settings,
    'GET /api/spotify/playlists': [],
    'GET /api/pco/service-types': [{ id: 'st1', name: 'Sunday Morning' }],
    ...extra,
  } as Record<string, Handler | object>);
}

const card = async (name = 'Sunday Morning – Setlist') => (await screen.findByRole('heading', { level: 2, name })).closest('article')!;
const result = (m = mapping()) => ({ mapping: m, sync: null });

describe('Playlists', () => {
  it('opens the add form', async () => {
    base();
    renderWithProviders(<Playlists />, { route: '/playlists' });
    await userEvent.click(await screen.findByRole('button', { name: 'Add a playlist' }));
    expect(await screen.findByLabelText('Service type in Planning Center')).toBeInTheDocument();
  });

  it('pins a setlist to a future plan and unpins it', async () => {
    const calls = base({ 'POST /api/mappings/m1/pin': result() });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const select = await within(c).findByLabelText('Follow');
    await within(c).findByRole('option', { name: /Christmas evening/ });
    expect(within(c).queryByRole('option', { name: /Long ago/ })).not.toBeInTheDocument();
    await userEvent.selectOptions(select, 'p9');
    await waitFor(() => expect(calls.find((x) => x.method === 'POST')?.body).toEqual({ planId: 'p9' }));
    await userEvent.selectOptions(select, '');
    await waitFor(() => expect(calls.filter((x) => x.method === 'POST').at(-1)!.body).toEqual({ planId: null }));
  });

  it('asks which of the same-day plans a setlist should follow', async () => {
    const calls = base({
      'GET /api/mappings': [
        mapping({
          state: 'needs_attention',
          attentionReason: 'choose_plan',
          candidatePlans: [
            { id: 'p8', title: 'Christmas morning', date: '2099-12-25', time: '2099-12-25T15:00:00.000Z' },
            { id: 'p9', title: 'Christmas evening', date: '2099-12-25', time: '2099-12-25T22:00:00.000Z' },
          ],
        }),
      ],
      'POST /api/mappings/m1/choose-plan': result(),
    });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    const prompt = await within(c).findByRole('group', { name: /Choose a plan/ });
    const options = within(prompt).getAllByRole('button');
    // Exactly the server's candidates, not every upcoming plan (p10 is upcoming but not offered).
    expect(options.map((o) => o.textContent)).toEqual([expect.stringMatching(/Christmas morning/), expect.stringMatching(/Christmas evening/)]);
    expect(options[0]).toHaveTextContent(/Dec/);
    expect(options[0]).toHaveTextContent(/25/);
    await userEvent.click(options[1]!);
    await waitFor(() => expect(calls.find((x) => x.method === 'POST')).toMatchObject({ path: '/api/mappings/m1/choose-plan', body: { planId: 'p9' } }));
  });

  it('edits a mapping and sends only what changed', async () => {
    const calls = base({ 'PATCH /api/mappings/m1': result(mapping({ name: 'Band set' })) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const name = within(c).getByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Band set');
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'PATCH')?.body).toEqual({ name: 'Band set' }));
  });

  it('edits what a playlist follows: another service type, with a note on what happens', async () => {
    const calls = base({
      'GET /api/pco/service-types': [
        { id: 'st1', name: 'Sunday Morning' },
        { id: 'st2', name: 'Youth' },
      ],
      'GET /api/pco/service-types/st2/plans': [],
      'PATCH /api/mappings/m1': result(mapping({ serviceTypeId: 'st2', serviceTypeName: 'Youth' })),
    });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const st = within(c).getByLabelText('Service type in Planning Center');
    await within(c).findByRole('option', { name: 'Youth' });
    await userEvent.selectOptions(st, 'st2');
    expect(within(c).getByText(/will follow the new service type/)).toHaveTextContent(
      'The playlist will follow the new service type from the next sync, which runs when you save. Its pin and same-day plan choices are cleared. The Spotify playlist stays the same.',
    );
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'PATCH')?.body).toEqual({ serviceTypeId: 'st2' }));
  });

  const planMapping = (extra = {}) =>
    mapping({
      type: 'plan',
      name: 'Christmas',
      planId: 'p8',
      planTitle: 'Christmas morning',
      planIds: ['p8', 'p9'],
      plans: [
        { id: 'p8', title: 'Christmas morning', date: '2099-12-25' },
        { id: 'p9', title: 'Christmas evening', date: '2099-12-25' },
      ],
      ...extra,
    });

  it('a plan playlist edit form preselects its plans and sends only a change', async () => {
    const m = planMapping();
    const calls = base({ 'GET /api/mappings': [m], 'PATCH /api/mappings/m1': result(m) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const group = await within(c).findByRole('group', { name: 'Plans' });
    await within(group).findByRole('checkbox', { name: /New Year/ });
    expect(within(group).getByRole('checkbox', { name: /Christmas morning/ })).toBeChecked();
    expect(within(group).getByRole('checkbox', { name: /Christmas evening/ })).toBeChecked();
    expect(within(group).getByRole('checkbox', { name: /New Year/ })).not.toBeChecked();
    // No change: nothing is sent.
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    expect(calls.some((x) => x.method === 'PATCH')).toBe(false);
  });

  it('a stored multi-plan name with {plan-title} can still be saved when something else changes', async () => {
    const m = planMapping({ nameTemplate: '{plan-title}' });
    const calls = base({ 'GET /api/mappings': [m], 'PATCH /api/mappings/m1': result(m) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    await within(c).findByRole('group', { name: 'Plans' });
    const save = within(c).getByRole('button', { name: 'Save changes' });
    expect(save).toBeEnabled();
    await userEvent.click(within(c).getByRole('checkbox', { name: /public/i }));
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() => expect(calls.find((x) => x.method === 'PATCH')?.body).toEqual({ public: true }));
  });

  it('changing that name to another invalid value is still blocked', async () => {
    const m = planMapping({ nameTemplate: '{plan-title}' });
    base({ 'GET /api/mappings': [m], 'PATCH /api/mappings/m1': result(m) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    await within(c).findByRole('group', { name: 'Plans' });
    const name = within(c).getByLabelText('Name');
    await userEvent.type(name, ' x');
    expect(within(c).getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('a plan playlist can be given another set of plans', async () => {
    const m = planMapping();
    const calls = base({ 'GET /api/mappings': [m], 'PATCH /api/mappings/m1': result(m) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const group = await within(c).findByRole('group', { name: 'Plans' });
    await userEvent.click(await within(group).findByRole('checkbox', { name: /New Year/ }));
    await userEvent.click(within(group).getByRole('checkbox', { name: /Christmas evening/ }));
    expect(within(c).getByText(/from the next sync/)).toBeInTheDocument();
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'PATCH')?.body).toEqual({ planIds: ['p8', 'p10'] }));
  });

  it('changing the service type clears the plans and needs one before Save', async () => {
    const m = planMapping();
    base({
      'GET /api/mappings': [m],
      'GET /api/pco/service-types': [
        { id: 'st1', name: 'Sunday Morning' },
        { id: 'st2', name: 'Youth' },
      ],
      'GET /api/pco/service-types/st2/plans': [],
    });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    await within(c).findByRole('option', { name: 'Youth' });
    await userEvent.selectOptions(within(c).getByLabelText('Service type in Planning Center'), 'st2');
    expect(within(within(c).getByRole('group', { name: 'Plans' })).queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
    expect(within(c).getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  const unloaded = () => planMapping({ planIds: ['a', 'b'], plans: [], missingPlanIds: [] });

  it('with Planning Center lookups failing, Edit keeps both plans, allows a rename and sends no planIds', async () => {
    const m = unloaded();
    const calls = base({ 'GET /api/mappings': [m], 'PATCH /api/mappings/m1': result(m) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const group = await within(c).findByRole('group', { name: 'Plans' });
    await within(group).findByRole('checkbox', { name: /New Year/ });
    const rows = within(group).getAllByRole('checkbox', { name: /couldn.t be loaded right now/ });
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toBeChecked();
    const name = within(c).getByLabelText(/^Playlist name|^Name/);
    await userEvent.clear(name);
    await userEvent.type(name, 'Christmas 2');
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'PATCH')).toBeDefined());
    expect(calls.find((x) => x.method === 'PATCH')!.body).not.toHaveProperty('planIds');
  });

  it('an unloaded plan can be unchecked, and that is sent', async () => {
    const m = unloaded();
    const calls = base({ 'GET /api/mappings': [m], 'PATCH /api/mappings/m1': result(m) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const group = await within(c).findByRole('group', { name: 'Plans' });
    await within(group).findByRole('checkbox', { name: /New Year/ });
    await userEvent.click(within(group).getAllByRole('checkbox', { name: /couldn.t be loaded right now/ })[0]!);
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'PATCH')?.body).toEqual({ planIds: ['b'] }));
  });

  it('Edit selects only the plans Planning Center still has, not one it says is gone', async () => {
    const m = planMapping({ planIds: ['p8', 'b'], plans: [{ id: 'p8', title: 'Christmas morning', date: '2099-12-25' }], missingPlanIds: ['b'], missingPlanCount: 1 });
    base({ 'GET /api/mappings': [m] });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const group = await within(c).findByRole('group', { name: 'Plans' });
    await within(group).findByRole('checkbox', { name: /New Year/ });
    expect(within(group).queryAllByRole('checkbox', { checked: true })).toHaveLength(1);
    expect(within(group).getByRole('checkbox', { name: /Christmas morning/ })).toBeChecked();
    expect(within(group).queryByRole('checkbox', { name: /couldn.t be loaded/ })).not.toBeInTheDocument();
  });

  it('Duplicate keeps plans whose lookup failed', async () => {
    const m = unloaded();
    const calls = base({ 'GET /api/mappings': [m], 'POST /api/mappings': reply(201, result(mapping({ id: 'm2' }))) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    await userEvent.click(within(c).getByRole('button', { name: 'More for Christmas' }));
    await userEvent.click(within(c).getByRole('button', { name: 'Duplicate Christmas' }));
    const panel = screen.getByRole('region', { name: 'Duplicate “Christmas”' });
    const group = await within(panel).findByRole('group', { name: 'Plans' });
    await within(group).findByRole('checkbox', { name: /New Year/ });
    expect(within(group).getAllByRole('checkbox', { checked: true })).toHaveLength(2);
    await userEvent.click(within(panel).getByRole('button', { name: 'Save playlist' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'POST')?.body).toMatchObject({ type: 'plan', planIds: ['a', 'b'] }));
  });

  it('a plan card summarises its plans and says how many are gone from Planning Center', async () => {
    const m = planMapping({ planIds: ['p8', 'p9', 'x1', 'x2'], missingPlanCount: 2 });
    base({ 'GET /api/mappings': [m] });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    expect(within(c).queryByRole('list', { name: 'Plans on Christmas' })).not.toBeInTheDocument();
    expect(within(c).getByText(`2 plans · ${shortDay('2099-12-25')}`)).toHaveClass('plan-summary');
    expect(within(c).getByText('2 plans are no longer in Planning Center')).toBeInTheDocument();
  });

  it('a plan card says 1 plan is no longer in Planning Center', async () => {
    base({ 'GET /api/mappings': [planMapping({ missingPlanCount: 1 })] });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    expect(within(c).getByText('1 plan is no longer in Planning Center')).toBeInTheDocument();
  });

  it('Duplicate copies a plan playlist\u2019s plans', async () => {
    const m = planMapping();
    const calls = base({ 'GET /api/mappings': [m], 'POST /api/mappings': reply(201, result(mapping({ id: 'm2' }))) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Christmas');
    await userEvent.click(within(c).getByRole('button', { name: 'More for Christmas' }));
    await userEvent.click(within(c).getByRole('button', { name: 'Duplicate Christmas' }));
    const panel = screen.getByRole('region', { name: 'Duplicate “Christmas”' });
    const group = await within(panel).findByRole('group', { name: 'Plans' });
    await within(group).findByRole('checkbox', { name: /New Year/ });
    await userEvent.click(within(panel).getByRole('button', { name: 'Save playlist' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'POST')?.body).toMatchObject({ type: 'plan', planIds: ['p8', 'p9'] }));
  });

  it('Duplicate opens the add form with the same settings and a new playlist, and saves a copy', async () => {
    const m = mapping({ type: 'songbook', name: 'Sunday Morning – Songbook', weeksBack: 10, weeksAhead: 6, public: true });
    const calls = base({ 'GET /api/mappings': [m], 'POST /api/mappings': reply(201, result(mapping({ id: 'm2', name: 'Sunday Morning – Songbook (copy)' }))) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Sunday Morning – Songbook');
    await userEvent.click(within(c).getByRole('button', { name: 'More for Sunday Morning – Songbook' }));
    await userEvent.click(within(c).getByRole('button', { name: 'Duplicate Sunday Morning – Songbook' }));
    const panel = screen.getByRole('region', { name: 'Duplicate “Sunday Morning – Songbook”' });
    expect(within(panel).getByText(/isn’t touched/)).toBeInTheDocument();
    expect(within(panel).getByRole('radio', { name: /Songbook/ })).toBeChecked();
    await waitFor(() => expect(within(panel).getByLabelText('Service type in Planning Center')).toHaveValue('st1'));
    expect(within(panel).getByLabelText('Weeks back')).toHaveValue(10);
    expect(within(panel).getByLabelText('Playlist name')).toHaveValue('Sunday Morning – Songbook (copy)');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save playlist' }));
    await waitFor(() =>
      expect(calls.find((x) => x.method === 'POST')?.body).toEqual({
        type: 'songbook',
        serviceTypeId: 'st1',
        playlist: { create: { name: 'Sunday Morning – Songbook (copy)', public: true } },
        weeksBack: 10,
        weeksAhead: 6,
        confirmReplace: false,
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Sunday Morning – Songbook (copy) was added.');
  });

  it('Duplicate carries the description text', async () => {
    const m = mapping({ type: 'songbook', name: 'Sunday Morning – Songbook', description: 'All the songs' });
    const calls = base({ 'GET /api/mappings': [m], 'POST /api/mappings': reply(201, result(mapping({ id: 'm2' }))) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card('Sunday Morning – Songbook');
    await userEvent.click(within(c).getByRole('button', { name: 'More for Sunday Morning – Songbook' }));
    await userEvent.click(within(c).getByRole('button', { name: 'Duplicate Sunday Morning – Songbook' }));
    const panel = screen.getByRole('region', { name: 'Duplicate “Sunday Morning – Songbook”' });
    expect(within(panel).getByLabelText('Description')).toHaveValue('All the songs');
    await waitFor(() => expect(within(panel).getByLabelText('Service type in Planning Center')).toHaveValue('st1'));
    await userEvent.click(within(panel).getByRole('button', { name: 'Save playlist' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'POST')?.body).toMatchObject({ description: 'All the songs' }));
  });

  it('Edit pre-fills the description and sends it only when changed', async () => {
    const m = mapping({ description: 'Songs for {plan-title}' });
    const calls = base({ 'GET /api/mappings': [m], 'PATCH /api/mappings/m1': result(m) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const box = within(c).getByLabelText('Description');
    expect(box).toHaveValue('Songs for {plan-title}');
    await userEvent.click(within(c).getByLabelText(/Public playlist/));
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'PATCH')?.body).toEqual({ public: true }));
  });

  it('Edit sends a changed description, and null when cleared', async () => {
    const m = mapping({ description: 'Old text' });
    const calls = base({ 'GET /api/mappings': [m], 'PATCH /api/mappings/m1': result(m) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const box = within(c).getByLabelText('Description');
    await userEvent.clear(box);
    expect(within(c).getByText(/default line will be used for new playlists/)).toBeInTheDocument();
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'PATCH')?.body).toEqual({ description: null }));
  });

  it('Edit: a blank description on a playlist without one sends nothing', async () => {
    const calls = base({ 'GET /api/mappings': [mapping()] });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    expect(calls.some((x) => x.method === 'PATCH')).toBe(false);
  });

  it('Edit: 301 characters shows the error and disables Save', async () => {
    base({ 'GET /api/mappings': [mapping()] });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    fireEvent.change(within(c).getByLabelText('Description'), { target: { value: 'y'.repeat(301) } });
    expect(within(c).getByText(/Spotify allows 300 characters/)).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('shows a 400 from saving an edit', async () => {
    base({ 'PATCH /api/mappings/m1': reply(409, { code: 'playlist_missing', error: 'x' }) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    await userEvent.click(within(c).getByLabelText(/Public playlist/));
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    expect(await within(c).findByRole('alert')).toHaveTextContent(/no longer exists/);
  });

  it('lists the songs with a Change match link to the review screen', async () => {
    base({
      'GET /api/mappings/m1/songs': {
        songs: [
          {
            songId: 's1',
            arrangementId: 'a1',
            title: 'Great Is Thy Faithfulness',
            author: 'Thomas Chisholm',
            trackId: 'c1',
            source: 'auto',
            reviewReason: null,
            track: { id: 'c1', name: 'Great Is Thy Faithfulness (Live)', artists: ['Band'] },
          },
          { songId: 's2', arrangementId: null, title: 'Way Maker', author: null, trackId: null, source: 'auto', reviewReason: 'no_match', track: null },
        ],
      },
    });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: /^Songs/ }));
    const list = await within(c).findByRole('list', { name: /Songs on/ });
    expect(within(list).getByText('Great Is Thy Faithfulness (Live)')).toBeInTheDocument();
    const links = within(list).getAllByRole('link', { name: /Change match/ });
    expect(links[0]).toHaveAttribute('href', '/review?songId=s1&arrangementId=a1');
    expect(links[1]).toHaveAttribute('href', '/review?songId=s2');
    expect(within(list).getByText(/No match/)).toBeInTheDocument();
  });

  it('deletes a mapping after confirmation', async () => {
    const calls = base({ 'DELETE /api/mappings/m1': reply(204, undefined) });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    expect(within(c).queryByRole('button', { name: /^Delete/ })).toBeNull(); // behind More
    await userEvent.click(within(c).getByRole('button', { name: /^More for/ }));
    expect(within(c).getByRole('button', { name: /^More for/ })).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(within(c).getByRole('button', { name: /^Delete/ }));
    expect(calls.some((x) => x.method === 'DELETE')).toBe(false);
    await userEvent.click(within(c).getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(calls.some((x) => x.method === 'DELETE' && x.path === '/api/mappings/m1')).toBe(true));
  });

  it('shows the playlist skip-words field on a setlist edit form and sends skipWords', async () => {
    const calls = base({ 'PATCH /api/mappings/m1': result() });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: 'Edit Sunday Morning – Setlist' }));
    expect(
      within(c).getByText("Only this playlist. To skip words like 'Funeral' or 'Wedding' in every playlist, add them in Settings."),
    ).toBeInTheDocument();
    const input = within(c).getByLabelText('Skip plans whose title contains');
    await userEvent.type(input, 'Funeral,');
    await userEvent.click(within(c).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((x) => x.method === 'PATCH')?.body).toEqual({ skipWords: ['Funeral'] }));
  });

  it('has no skip-words field for a Plans playlist', async () => {
    base({ 'GET /api/mappings': [mapping({ type: 'plan', planIds: ['p8'], plans: [] })] });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: 'Edit Sunday Morning – Setlist' }));
    expect(within(c).queryByLabelText('Skip plans whose title contains')).not.toBeInTheDocument();
  });

  it('the card is a summary: no Skip button, no Follow select, one plan line', async () => {
    base();
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    expect(await within(c).findByText(`Next: ${shortDay(plans[1]!.firstTimeStart)} · Christmas morning`)).toHaveClass('plan-summary');
    expect(within(c).queryByRole('button', { name: /^Skip / })).not.toBeInTheDocument();
    expect(within(c).queryByLabelText('Follow')).not.toBeInTheDocument();
    expect(within(c).queryByText('Kind')).not.toBeInTheDocument();
    expect(within(c).getByText(/^Setlist · Sunday Morning$/)).toBeInTheDocument();
  });

  it('Edit has a Plans group with Follow, Skip buttons and the skip words; Skip posts at once', async () => {
    const calls = base({ 'POST /api/mappings/m1/skip': result() });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    await userEvent.click(within(c).getByRole('button', { name: /^Edit/ }));
    const group = within(c).getByRole('group', { name: 'Plans' });
    expect(within(group).getByText('Changes here take effect right away.')).toBeInTheDocument();
    expect(within(group).getByLabelText('Follow')).toBeInTheDocument();
    expect(within(group).getByLabelText('Skip plans whose title contains')).toBeInTheDocument();
    await userEvent.click(await within(group).findByRole('button', { name: /^Skip .*Christmas morning/ }));
    await waitFor(() => expect(calls.find((x) => x.method === 'POST')).toMatchObject({ path: '/api/mappings/m1/skip', body: { planId: 'p8' } }));
    expect(calls.some((x) => x.method === 'PATCH')).toBe(false);
  });

  it('a Plans playlist card shows its summary and still the missing-plan note', async () => {
    base({
      'GET /api/mappings': [
        mapping({ type: 'plan', planIds: ['p8', 'gone'], missingPlanIds: ['gone'], missingPlanCount: 1, plans: [{ id: 'p8', title: 'Christmas', date: '2099-12-25' }] }),
      ],
    });
    renderWithProviders(<Playlists />, { route: '/playlists' });
    const c = await card();
    expect(within(c).getByText(`1 plan · ${shortDay('2099-12-25')}`)).toHaveClass('plan-summary');
    expect(within(c).getByText('1 plan is no longer in Planning Center')).toBeInTheDocument();
    expect(within(c).queryByRole('list', { name: /Plans on/ })).not.toBeInTheDocument();
  });
});
