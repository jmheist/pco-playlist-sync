import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { PlaylistSongs } from '../../src/web/pages/PlaylistSongs';
import { mapping } from './fixtures';
import { mockApi, renderWithProviders } from './helpers';

const page = (id = 'm1') =>
  renderWithProviders(
    <Routes>
      <Route path="/playlists/:id/songs" element={<PlaylistSongs />} />
    </Routes>,
    { route: `/playlists/${id}/songs` },
  );

const songs = {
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
};

describe('PlaylistSongs', () => {
  it('lists the songs with a Change match link to the review screen and a way back to the card', async () => {
    mockApi({ 'GET /api/mappings': [mapping()], 'GET /api/mappings/m1/songs': songs });
    page();
    expect(await screen.findByRole('heading', { level: 1, name: 'Sunday Morning – Setlist' })).toBeInTheDocument();
    const list = await screen.findByRole('list', { name: 'Songs on Sunday Morning – Setlist' });
    expect(screen.getByText('Great Is Thy Faithfulness (Live)')).toBeInTheDocument();
    const links = screen.getAllByRole('link', { name: /Change match/ });
    expect(links[0]).toHaveAttribute('href', '/review?songId=s1&arrangementId=a1');
    expect(links[1]).toHaveAttribute('href', '/review?songId=s2');
    expect(list).toHaveTextContent(/No match/);
    expect(screen.getByRole('link', { name: 'Back to Playlists' })).toHaveAttribute('href', '/#mapping-m1');
  });

  it('says when there are no songs yet', async () => {
    mockApi({ 'GET /api/mappings': [mapping()], 'GET /api/mappings/m1/songs': { songs: [] } });
    page();
    expect(await screen.findByText(/No songs yet/)).toBeInTheDocument();
  });

  it('explains a playlist that is not there', async () => {
    mockApi({ 'GET /api/mappings': [mapping()] });
    page('gone');
    expect(await screen.findByRole('heading', { level: 1, name: 'Playlist not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to your playlists' })).toHaveAttribute('href', '/');
  });
});
