import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MappingForm } from '../../src/web/components/MappingForm';
import { mockApi, renderWithProviders, reply } from './helpers';

const playlists = [
  { id: 'p1', name: 'Sunday Worship', public: false, trackCount: 12, imageUrl: null, inUseByMappingId: null },
  { id: 'p2', name: 'Youth Night', public: true, trackCount: 3, imageUrl: null, inUseByMappingId: null },
];
const serviceTypes = [
  { id: 'st1', name: 'Sunday Morning' },
  { id: 'st2', name: 'Youth' },
];
const plans = [
  {
    id: 'pl1',
    serviceTypeId: 'st1',
    title: 'Christmas Eve',
    firstTimeStart: '2026-12-24T23:00:00.000Z',
    lastTimeEnd: '2026-12-25T00:30:00.000Z',
    songCount: 6,
  },
];
const twoPlans = [
  ...plans,
  {
    id: 'pl2',
    serviceTypeId: 'st1',
    title: 'Christmas Day',
    firstTimeStart: '2026-12-25T15:00:00.000Z',
    lastTimeEnd: '2026-12-25T16:30:00.000Z',
    songCount: 4,
  },
];
const created = { mapping: { id: 'm9', name: 'Sunday Worship' }, sync: null };

function base(extra: Record<string, unknown> = {}) {
  return mockApi({
    'GET /api/spotify/playlists': playlists,
    'GET /api/mappings': [],
    'GET /api/pco/service-types': serviceTypes,
    'GET /api/pco/service-types/st1/plans': plans,
    ...extra,
  });
}

async function chooseServiceType() {
  await screen.findByRole('option', { name: 'Sunday Morning' });
  await userEvent.selectOptions(screen.getByLabelText('Service type in Planning Center'), 'st1');
}

describe('MappingForm', () => {
  it('needs the replace confirmation before Save is enabled', async () => {
    const calls = base({ 'POST /api/mappings': reply(201, created) });
    const onSaved = vi.fn();
    renderWithProviders(<MappingForm onSaved={onSaved} />);
    await chooseServiceType();
    await userEvent.click(await screen.findByRole('radio', { name: /Sunday Worship/ }));
    const save = screen.getByRole('button', { name: 'Save playlist' });
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByLabelText(/Replace the tracks on this playlist/));
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.headers['content-type']).toBe('application/json');
    expect(post.body).toEqual({
      type: 'setlist',
      serviceTypeId: 'st1',
      playlist: { existingId: 'p1' },
      confirmReplace: true,
    });
  });

  it('sends plan, songbook window and a new playlist', async () => {
    const calls = base({ 'POST /api/mappings': reply(201, created) });
    renderWithProviders(<MappingForm />);
    await userEvent.click(screen.getByRole('radio', { name: /Songbook/ }));
    await chooseServiceType();
    expect(screen.getByLabelText('Weeks back')).toHaveValue(8);
    expect(screen.getByLabelText('Weeks ahead')).toHaveValue(4);
    await userEvent.clear(screen.getByLabelText('Weeks ahead'));
    await userEvent.type(screen.getByLabelText('Weeks ahead'), '6');
    await userEvent.click(await screen.findByRole('radio', { name: /Create a new playlist/ }));
    expect(screen.getByLabelText('Playlist name')).toHaveValue('Sunday Morning – Songbook');
    await userEvent.click(screen.getByRole('button', { name: 'Save playlist' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
      type: 'songbook',
      serviceTypeId: 'st1',
      playlist: { create: { name: 'Sunday Morning – Songbook', public: false } },
      weeksBack: 8,
      weeksAhead: 6,
      confirmReplace: false,
    });
  });

  it('sends the edited name of a new playlist', async () => {
    const calls = base({ 'POST /api/mappings': reply(201, created) });
    renderWithProviders(<MappingForm />);
    await chooseServiceType();
    await userEvent.click(await screen.findByRole('radio', { name: /Create a new playlist/ }));
    const name = screen.getByLabelText('Playlist name');
    await userEvent.clear(name);
    expect(screen.getByRole('button', { name: 'Save playlist' })).toBeDisabled();
    await userEvent.type(name, 'Band rehearsal');
    await userEvent.click(screen.getByRole('button', { name: 'Save playlist' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ playlist: { create: { name: 'Band rehearsal', public: false } } });
  });

  it('asks again after switching to another playlist with tracks', async () => {
    base();
    renderWithProviders(<MappingForm />);
    await chooseServiceType();
    await userEvent.click(await screen.findByRole('radio', { name: /Sunday Worship/ }));
    await userEvent.click(screen.getByLabelText(/Replace the tracks on this playlist/));
    const save = screen.getByRole('button', { name: 'Save playlist' });
    expect(save).toBeEnabled();
    await userEvent.click(screen.getByRole('radio', { name: /Youth Night/ }));
    expect(screen.getByText('This will replace the 3 tracks currently on this playlist.')).toBeInTheDocument();
    expect(screen.getByLabelText(/Replace the tracks on this playlist/)).not.toBeChecked();
    expect(save).toBeDisabled();
  });

  it('names the kind Plans, with its hint', () => {
    base();
    renderWithProviders(<MappingForm />);
    const radio = screen.getByRole('radio', { name: /Plans/ });
    expect(radio).toBeInTheDocument();
    expect(screen.getByText('The songs of one or more plans, such as a special service or a retreat weekend.')).toBeInTheDocument();
    expect(screen.queryByText('One plan')).not.toBeInTheDocument();
  });

  it('requires a plan, then posts the chosen planIds in the order clicked', async () => {
    const calls = base({ 'GET /api/pco/service-types/st1/plans': twoPlans, 'POST /api/mappings': reply(201, created) });
    renderWithProviders(<MappingForm />);
    await userEvent.click(screen.getByRole('radio', { name: /Plans/ }));
    await chooseServiceType();
    await userEvent.click(await screen.findByRole('radio', { name: /Create a new playlist/ }));
    expect(screen.getByRole('button', { name: 'Save playlist' })).toBeDisabled();
    const group = await screen.findByRole('group', { name: 'Plans' });
    await userEvent.click(await within(group).findByRole('checkbox', { name: /Christmas Day/ }));
    await userEvent.click(within(group).getByRole('checkbox', { name: /Christmas Eve/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save playlist' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const body = calls.find((c) => c.method === 'POST')!.body as Record<string, unknown>;
    expect(body).toMatchObject({ type: 'plan', planIds: ['pl2', 'pl1'] });
    expect(body).not.toHaveProperty('planId');
  });

  it('ticking a second plan while the name has {plan-title} shows the problem and disables Save', async () => {
    base({ 'GET /api/pco/service-types/st1/plans': twoPlans });
    renderWithProviders(<MappingForm />);
    await userEvent.click(screen.getByRole('radio', { name: /Plans/ }));
    await chooseServiceType();
    await userEvent.click(await screen.findByRole('radio', { name: /Create a new playlist/ }));
    const group = await screen.findByRole('group', { name: 'Plans' });
    await userEvent.click(await within(group).findByRole('checkbox', { name: /Christmas Day/ }));
    const name = await screen.findByLabelText('Playlist name');
    await userEvent.clear(name);
    await userEvent.type(name, '{{plan-title}');
    expect(screen.getByRole('button', { name: 'Save playlist' })).toBeEnabled();
    await userEvent.click(within(group).getByRole('checkbox', { name: /Christmas Eve/ }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This playlist has more than one plan, so {plan-title} can’t be used. Type the event’s name instead, for example “Winter Retreat – {plan-date}”.',
    );
    expect(screen.getByRole('button', { name: 'Save playlist' })).toBeDisabled();
  });

  it('keeps a duplicated plan outside the window visible, checked and removable', async () => {
    base({ 'GET /api/pco/service-types/st1/plans': plans });
    renderWithProviders(
      <MappingForm
        initial={{
          type: 'plan',
          serviceTypeId: 'st1',
          planIds: ['old'],
          plans: [{ id: 'old', title: 'Retreat', date: '2026-06-05' }],
          weeksBack: 8,
          weeksAhead: 4,
          name: 'Copy',
          isPublic: false,
        }}
      />,
    );
    const old = await screen.findByRole('checkbox', { name: /Retreat/ });
    expect(old).toBeChecked();
    await userEvent.click(old);
    expect(old).not.toBeChecked();
  });

  it('explains a playlist that is already in use (409)', async () => {
    base({
      'GET /api/spotify/playlists': playlists.map((p) => ({ ...p, trackCount: 0 })),
      'POST /api/mappings': reply(409, { code: 'playlist_in_use', error: 'x', mappingId: 'm1' }),
    });
    renderWithProviders(<MappingForm />);
    await chooseServiceType();
    await userEvent.click(await screen.findByRole('radio', { name: /Youth Night/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save playlist' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already used by another/);
  });

  it('asks for confirmation when the server says the playlist has tracks (400 confirm_replace_required)', async () => {
    base({
      'GET /api/spotify/playlists': playlists.map((p) => ({ ...p, trackCount: 0 })),
      'POST /api/mappings': reply(400, { code: 'confirm_replace_required', error: 'x', trackCount: 5 }),
    });
    renderWithProviders(<MappingForm />);
    await chooseServiceType();
    await userEvent.click(await screen.findByRole('radio', { name: /Youth Night/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save playlist' }));
    expect(await screen.findByText('This will replace the 5 tracks currently on this playlist.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save playlist' })).toBeDisabled();
  });

  describe('description', () => {
    it('is optional: left blank, no description is sent', async () => {
      const calls = base({ 'POST /api/mappings': reply(201, created) });
      renderWithProviders(<MappingForm />);
      await chooseServiceType();
      await userEvent.click(await screen.findByRole('radio', { name: /Create a new playlist/ }));
      const box = screen.getByLabelText('Description');
      expect(box).toHaveAttribute('placeholder', 'Updated automatically from Planning Center by PCO Playlist Sync.');
      expect(screen.getByText('0 / 300')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Save playlist' }));
      await waitFor(() => expect(calls.find((x) => x.method === 'POST')).toBeTruthy());
      expect(calls.find((x) => x.method === 'POST')?.body).not.toHaveProperty('description');
    });

    it('sends the description typed, with a live count and a placeholder chip', async () => {
      const calls = base({ 'POST /api/mappings': reply(201, created) });
      renderWithProviders(<MappingForm />);
      await chooseServiceType();
      await userEvent.click(await screen.findByRole('radio', { name: /Create a new playlist/ }));
      const box = screen.getByLabelText('Description');
      await userEvent.type(box, 'Songs for ');
      await userEvent.click(screen.getAllByRole('button', { name: 'Insert {plan-title}' }).at(-1)!);
      expect(box).toHaveValue('Songs for {plan-title}');
      expect(screen.getByText('22 / 300')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Save playlist' }));
      await waitFor(() => expect(calls.find((x) => x.method === 'POST')?.body).toMatchObject({ description: 'Songs for {plan-title}' }));
    });

    it('301 characters shows the error and disables Save', async () => {
      base();
      renderWithProviders(<MappingForm />);
      await chooseServiceType();
      await userEvent.click(await screen.findByRole('radio', { name: /Create a new playlist/ }));
      fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'x'.repeat(301) } });
      expect(screen.getByText('301 / 300')).toBeInTheDocument();
      expect(screen.getByText(/Spotify allows 300 characters/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save playlist' })).toBeDisabled();
    });

    it('a songbook refuses {plan-title} and hides the placeholder hint', async () => {
      base();
      renderWithProviders(<MappingForm />);
      await userEvent.click(screen.getByRole('radio', { name: /Songbook/ }));
      await chooseServiceType();
      await userEvent.click(await screen.findByRole('radio', { name: /Create a new playlist/ }));
      fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'For {plan-title}' } });
      expect(screen.getByText(/can.t be used/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save playlist' })).toBeDisabled();
      expect(screen.queryByText(/^You can use/)).not.toBeInTheDocument();
    });
  });
});
