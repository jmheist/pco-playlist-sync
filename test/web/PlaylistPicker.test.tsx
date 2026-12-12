import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { PlaylistPicker, type PickerValue } from '../../src/web/components/PlaylistPicker';
import { mockApi, renderWithProviders } from './helpers';

const playlists = [
  { id: 'p1', name: 'Sunday Worship', public: false, trackCount: 12, imageUrl: null, inUseByMappingId: null },
  { id: 'p2', name: 'Youth Night', public: true, trackCount: 3, imageUrl: 'https://i.scdn.co/image/x', inUseByMappingId: 'm1' },
  { id: 'p3', name: 'Empty one', public: false, trackCount: 0, imageUrl: null, inUseByMappingId: null },
];
const mappings = [{ id: 'm1', name: 'Youth – Setlist' }];

function Harness() {
  const [value, setValue] = useState<PickerValue>(null);
  return <PlaylistPicker value={value} onChange={setValue} suggestedName="Sunday – Setlist" type="setlist" previewPlan={null} />;
}

describe('PlaylistPicker', () => {
  it('shows in-use playlists greyed out with what uses them', async () => {
    mockApi({ 'GET /api/spotify/playlists': playlists, 'GET /api/mappings': mappings });
    renderWithProviders(<Harness />);
    const inUse = await screen.findByRole('radio', { name: /Youth Night/ });
    expect(inUse).toBeDisabled();
    expect(screen.getByText('Used by Youth – Setlist')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Sunday Worship/ })).toBeEnabled();
  });

  it('filters by the search box', async () => {
    mockApi({ 'GET /api/spotify/playlists': playlists, 'GET /api/mappings': mappings });
    renderWithProviders(<Harness />);
    await screen.findByRole('radio', { name: /Sunday Worship/ });
    await userEvent.type(screen.getByLabelText('Search your playlists'), 'youth');
    expect(screen.queryByRole('radio', { name: /Sunday Worship/ })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Youth Night/ })).toBeInTheDocument();
  });

  it('asks to confirm replacing tracks when a playlist with tracks is picked', async () => {
    mockApi({ 'GET /api/spotify/playlists': playlists, 'GET /api/mappings': mappings });
    renderWithProviders(<Harness />);
    await userEvent.click(await screen.findByRole('radio', { name: /Sunday Worship/ }));
    expect(screen.getByText('This will replace the 12 tracks currently on this playlist.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: /Empty one/ }));
    expect(screen.queryByText(/This will replace/)).not.toBeInTheDocument();
  });

  it('offers a new playlist with an editable suggested name, private by default', async () => {
    mockApi({ 'GET /api/spotify/playlists': playlists, 'GET /api/mappings': mappings });
    renderWithProviders(<Harness />);
    await userEvent.click(await screen.findByRole('radio', { name: /Create a new playlist/ }));
    expect(screen.getByLabelText('Playlist name')).toHaveValue('Sunday – Setlist');
    expect(screen.getByLabelText(/Public playlist/)).not.toBeChecked();
  });
});
