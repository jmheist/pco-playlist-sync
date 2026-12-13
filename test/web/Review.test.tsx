import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Review } from '../../src/web/pages/Review';
import { reviewItem, song, track } from './fixtures';
import { mockApi, renderWithProviders, reply } from './helpers';

const cardTitles = (region: HTMLElement) => within(region).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);

const rowOf = (title: string) => screen.getByRole('heading', { level: 2, name: title }).closest('article')!;

describe('Review', () => {
  const sync = { mappingId: 'm1', name: 'Sunday Morning – Setlist', result: 'updated' as const };
  const twoSongs = () => [reviewItem(), reviewItem({ song: song({ songId: 's2', arrangementId: null, title: 'Way Maker' }) })];
  const serverFor = (items: ReturnType<typeof twoSongs>, extra: Record<string, unknown> = {}) =>
    mockApi({
      'GET /api/review': () => items,
      'GET /api/review/count': () => ({ count: items.length }),
      'GET /api/review/search': [track('alt', { name: 'Alt take', artists: ['Other', 'Third'] })],
      'POST /api/review/choose': (c) => {
        const body = c.body as { songId: string; trackId: string };
        const i = items.findIndex((x) => x.songId === body.songId);
        if (i >= 0) items.splice(i, 1);
        return { songId: body.songId, arrangementId: null, trackId: body.trackId, syncs: [sync] };
      },
      ...extra,
    });

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('Use this saves the choice and collapses the song to a one-line match', async () => {
    const items = twoSongs();
    const calls = serverFor(items);
    renderWithProviders(<Review />, { route: '/review' });
    const row = (await screen.findByRole('heading', { level: 2, name: 'Great Is Thy Faithfulness' })).closest('article')!;
    await userEvent.click(within(row).getAllByRole('button', { name: 'Use this' })[1]!);
    expect(await screen.findByText('Matched to Track c2 – Band')).toBeInTheDocument();
    const collapsed = rowOf('Great Is Thy Faithfulness');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ songId: 's1', arrangementId: 'a1', trackId: 'c2' });
    expect(within(collapsed).getByRole('heading', { level: 2, name: 'Great Is Thy Faithfulness' })).toBeInTheDocument();
    expect(within(collapsed).getByRole('button', { name: 'Change' })).toBeInTheDocument();
    expect(within(collapsed).queryByRole('button', { name: 'Use this' })).not.toBeInTheDocument();
    expect(within(collapsed).queryByLabelText(/Search Spotify/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Way Maker' })).toBeInTheDocument();
    expect(await screen.findByRole('status')).toHaveTextContent(/1 playlist updated/);
  });

  it('shows a collapsed song again when the server brings it back with a different reason or candidates', async () => {
    const items = twoSongs();
    serverFor(items, {
      'POST /api/review/choose': () => {
        // Saved, but then Planning Center's link changed: the song needs review again, with new candidates.
        items[0] = reviewItem({ reason: 'pco_link_changed', candidates: [track('c9', { name: 'New link take' })] });
        return { songId: 's1', arrangementId: 'a1', trackId: 'c1', syncs: [] };
      },
    });
    renderWithProviders(<Review />, { route: '/review' });
    const row = (await screen.findByRole('heading', { level: 2, name: 'Great Is Thy Faithfulness' })).closest('article')!;
    await userEvent.click(within(row).getAllByRole('button', { name: 'Use this' })[0]!);
    await waitFor(() => expect(screen.getByText('New link take')).toBeInTheDocument());
    const again = rowOf('Great Is Thy Faithfulness');
    expect(within(again).queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
    expect(within(again).getAllByRole('button', { name: 'Use this' }).length).toBeGreaterThan(0);
  });

  it('moves focus to the next song and scrolls it into view', async () => {
    serverFor(twoSongs());
    renderWithProviders(<Review />, { route: '/review' });
    const first = (await screen.findByRole('heading', { level: 2, name: 'Great Is Thy Faithfulness' })).closest('article')!;
    await userEvent.click(within(first).getAllByRole('button', { name: 'Use this' })[0]!);
    const next = screen.getByRole('heading', { level: 2, name: 'Way Maker' });
    await waitFor(() => expect(next).toHaveFocus());
    expect(next).toHaveAttribute('tabindex', '-1');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
  });

  it('focuses the status message after the last song, and says all done', async () => {
    serverFor([reviewItem()]);
    renderWithProviders(<Review />, { route: '/review' });
    await userEvent.click((await screen.findAllByRole('button', { name: 'Use this' }))[0]!);
    await screen.findByText('Matched to Track c1 – Band');
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
    expect(await screen.findByText('All done. Every song has a match.')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing needs review/)).not.toBeInTheDocument();
  });

  it('Change expands the song again, and choosing again updates the match', async () => {
    serverFor(twoSongs());
    renderWithProviders(<Review />, { route: '/review' });
    const first = (await screen.findByRole('heading', { level: 2, name: 'Great Is Thy Faithfulness' })).closest('article')!;
    await userEvent.click(within(first).getAllByRole('button', { name: 'Use this' })[0]!);
    await userEvent.click(await screen.findByRole('button', { name: 'Change' }));
    const open = rowOf('Great Is Thy Faithfulness');
    await userEvent.click(within(open).getAllByRole('button', { name: 'Use this' })[1]!);
    expect(await screen.findByText('Matched to Track c2 – Band')).toBeInTheDocument();
    expect(within(rowOf('Great Is Thy Faithfulness')).getByRole('button', { name: 'Change' })).toBeInTheDocument();
  });

  it('keeps every chosen song collapsed when two saves overlap', async () => {
    const items = twoSongs();
    serverFor(items);
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      // The first song's save is slow (playlist syncs); the second finishes before it.
      if (init?.method === 'POST' && String(init.body).includes('"s1"')) await new Promise((r) => setTimeout(r, 150));
      return inner(input, init);
    });
    renderWithProviders(<Review />, { route: '/review' });
    await screen.findByRole('heading', { level: 2, name: 'Great Is Thy Faithfulness' });
    await userEvent.click(within(rowOf('Great Is Thy Faithfulness')).getAllByRole('button', { name: 'Use this' })[1]!);
    await userEvent.click(within(rowOf('Way Maker')).getAllByRole('button', { name: 'Use this' })[0]!);
    expect(await screen.findByText('Matched to Track c1 – Band')).toBeInTheDocument();
    expect(await screen.findByText('Matched to Track c2 – Band', {}, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.getAllByText(/^Matched to/)).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Change' })).toHaveLength(2);
  });

  it('focuses the next song still in the list when the obvious one vanished from the server', async () => {
    const items = [
      reviewItem(),
      reviewItem({ song: song({ songId: 's2', arrangementId: null, title: 'Way Maker' }) }),
      reviewItem({ song: song({ songId: 's3', arrangementId: null, title: 'Oceans' }) }),
    ];
    serverFor(items, {
      'POST /api/review/choose': () => {
        items.splice(0, 2); // song 1 is saved and song 2 gets resolved elsewhere
        return { songId: 's1', arrangementId: 'a1', trackId: 'c1', syncs: [] };
      },
    });
    renderWithProviders(<Review />, { route: '/review' });
    await userEvent.click((await screen.findAllByRole('button', { name: 'Use this' }))[0]!);
    await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: 'Way Maker' })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Oceans' })).toHaveFocus());
  });

  it('Change focuses the open row, and Cancel restores the collapsed row with focus on Change', async () => {
    serverFor(twoSongs());
    renderWithProviders(<Review />, { route: '/review' });
    await userEvent.click((await screen.findAllByRole('button', { name: 'Use this' }))[0]!);
    await userEvent.click(await screen.findByRole('button', { name: 'Change' }));
    const open = rowOf('Great Is Thy Faithfulness');
    await waitFor(() => expect(within(open).getByRole('heading', { level: 2 })).toHaveFocus());
    // The full row is back: details, reason and the original candidates.
    expect(within(open).getByText('Thomas Chisholm')).toBeInTheDocument();
    expect(within(open).getAllByRole('button', { name: 'Use this' })).toHaveLength(2);
    await userEvent.click(within(open).getByRole('button', { name: 'Cancel' }));
    const change = await screen.findByRole('button', { name: 'Change' });
    await waitFor(() => expect(change).toHaveFocus());
    expect(screen.getByText('Matched to Track c1 – Band')).toBeInTheDocument();
  });

  it('a failed save does not collapse the song', async () => {
    mockApi({
      'GET /api/review': twoSongs(),
      'POST /api/review/choose': reply(400, { code: 'explicit_track', error: 'x' }),
    });
    renderWithProviders(<Review />, { route: '/review' });
    await userEvent.click((await screen.findAllByRole('button', { name: 'Use this' }))[0]!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Explicit tracks can’t be used.');
    expect(screen.queryByText(/^Matched to/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
  });

  it('renders exactly the candidates the API returns, in order (no client-side filtering)', async () => {
    // The server never offers explicit tracks; the UI must not second-guess (or reorder) what it sends.
    const candidates = [track('c1', { name: 'One' }), track('c2', { name: 'Two', explicit: true }), track('c3', { name: 'Three' })];
    mockApi({ 'GET /api/review': [reviewItem({ candidates })] });
    renderWithProviders(<Review />, { route: '/review' });
    const list = await screen.findByRole('list', { name: /Spotify candidates/ });
    expect(cardTitles(list)).toEqual(['One', 'Two', 'Three']);
    expect(within(list).getAllByRole('button', { name: 'Use this' })).toHaveLength(3);
  });

  it('shows the PCO details, and links only for http(s) addresses', async () => {
    const s = song({
      links: [
        { url: 'https://www.youtube.com/watch?v=abc', kind: 'youtube', source: 'arrangement' },
        { url: 'javascript:alert(1)', kind: 'other', source: 'song' },
      ],
    });
    mockApi({ 'GET /api/review': [reviewItem({ song: s, reason: 'close_call' })] });
    renderWithProviders(<Review />, { route: '/review' });
    const row = (await screen.findByRole('heading', { level: 2, name: 'Great Is Thy Faithfulness' })).closest('article')!;
    for (const text of ['Thomas Chisholm', '18723', 'Default', 'D', '72']) expect(within(row).getByText(text)).toBeInTheDocument();
    const link = within(row).getByRole('link', { name: /youtube/i });
    expect(link).toHaveAttribute('href', 'https://www.youtube.com/watch?v=abc');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(row).queryByRole('link', { name: /javascript/ })).not.toBeInTheDocument();
    expect(within(row).getByText('javascript:alert(1)')).toBeInTheDocument();
    expect(within(row).getByText(/close/i)).toBeInTheDocument();
  });

  it('loads the Spotify player only on request, lazily and with a title', async () => {
    mockApi({ 'GET /api/review': [reviewItem({ candidates: [track('4uLU6hMCjMI75M1A2tKUQC', { name: 'One' })] })] });
    renderWithProviders(<Review />, { route: '/review' });
    await userEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    const frame = screen.getByTitle('Spotify player: One');
    expect(frame).toHaveAttribute('src', 'https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC');
    expect(frame).toHaveAttribute('loading', 'lazy');
  });

  it('searches Spotify for a replacement and uses a result', async () => {
    const calls = mockApi({
      'GET /api/review': [reviewItem()],
      'GET /api/review/search': [track('found', { name: 'Found it' })],
      'POST /api/review/choose': { songId: 's1', arrangementId: 'a1', trackId: 'found', syncs: [] },
    });
    renderWithProviders(<Review />, { route: '/review' });
    await userEvent.type(await screen.findByLabelText(/Search Spotify/), 'faithfulness live');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    const results = await screen.findByRole('list', { name: /Search results/ });
    expect(cardTitles(results)).toEqual(['Found it']);
    const search = calls.find((c) => c.path === '/api/review/search')!;
    expect(search).toBeTruthy();
    await userEvent.click(within(results).getByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ songId: 's1', arrangementId: 'a1', trackId: 'found' });
  });

  it('focuses one song from ?songId=, even when it does not need review', async () => {
    const fetchUrls: string[] = [];
    const calls = mockApi({
      'GET /api/review': [reviewItem()],
      'GET /api/review/search': (c) => {
        fetchUrls.push(c.path);
        return [track('x1', { name: 'Alt version' })];
      },
      'POST /api/review/choose': { songId: 's9', arrangementId: 'a9', trackId: 'x1', syncs: [] },
    });
    renderWithProviders(<Review />, { route: '/review?songId=s9&arrangementId=a9' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Change match' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Great Is Thy Faithfulness' })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ songId: 's9', arrangementId: 'a9', trackId: 'x1' });
    expect(fetchUrls.length).toBeGreaterThan(0);
    expect(await screen.findByRole('status')).toHaveTextContent(/saved/i);
  });

  it('explains a failed choice', async () => {
    mockApi({
      'GET /api/review': [reviewItem()],
      'POST /api/review/choose': reply(400, { code: 'explicit_track', error: 'x' }),
    });
    renderWithProviders(<Review />, { route: '/review' });
    await userEvent.click((await screen.findAllByRole('button', { name: 'Use this' }))[0]!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Explicit tracks can’t be used.');
    // A failed choice leaves the song in the list.
    expect(screen.getByRole('heading', { level: 2, name: 'Great Is Thy Faithfulness' })).toBeInTheDocument();
  });

  describe('a choice made for another arrangement', () => {
    const suggested = () =>
      reviewItem({
        reason: 'other_arrangement',
        current: track('c1'),
        candidates: [track('c1'), track('c2')],
        otherArrangementName: 'Kings Kaleidoscope',
      });

    it('shows the reason and labels the suggested track with the other arrangement', async () => {
      serverFor([suggested()]);
      renderWithProviders(<Review />, { route: '/review' });
      expect(
        await screen.findByText('You chose this track for another arrangement of this song. Use it for this one too?'),
      ).toBeInTheDocument();
      expect(screen.getByText('Your choice for Kings Kaleidoscope')).toBeInTheDocument();
      expect(screen.queryByText('Used now')).not.toBeInTheDocument();
    });

    it('falls back to a generic label when the name is unknown', async () => {
      serverFor([{ ...suggested(), otherArrangementName: null }]);
      renderWithProviders(<Review />, { route: '/review' });
      expect(await screen.findByText('Your choice for another arrangement')).toBeInTheDocument();
    });

    it('Use this saves the choice for this arrangement', async () => {
      const calls = serverFor([suggested()]);
      renderWithProviders(<Review />, { route: '/review' });
      const row = (await screen.findByRole('heading', { level: 2, name: 'Great Is Thy Faithfulness' })).closest('article')!;
      await userEvent.click(within(row).getAllByRole('button', { name: 'Use this' })[0]!);
      await screen.findByText('Matched to Track c1 – Band');
      expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ songId: 's1', arrangementId: 'a1', trackId: 'c1' });
    });
  });

  it('says when nothing needs review', async () => {
    mockApi({ 'GET /api/review': [] });
    renderWithProviders(<Review />, { route: '/review' });
    expect(await screen.findByText(/Nothing needs review/)).toBeInTheDocument();
  });
});
