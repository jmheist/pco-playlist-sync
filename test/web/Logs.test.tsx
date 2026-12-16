import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { useLocation } from 'react-router';
import { Logs } from '../../src/web/pages/Logs';
import { owner } from './fixtures';
import { mockApi, renderWithProviders } from './helpers';

const runs = [
  {
    id: 'r1',
    trigger: 'schedule',
    status: 'ok',
    startedAt: '2026-12-09T12:00:00.000Z',
    finishedAt: '2026-12-09T12:00:04.000Z',
    actorKind: 'system',
    actorId: null,
    errors: null,
  },
];
const runDetail = {
  ...runs[0],
  items: [
    {
      id: 'i1',
      mappingId: 'm1',
      mappingName: 'Sunday Morning – Setlist',
      result: 'updated',
      added: ['spotify:track:new1', 'spotify:track:new2'],
      removed: ['spotify:track:old1'],
      error: null,
      startedAt: '2026-12-09T12:00:01.000Z',
      finishedAt: '2026-12-09T12:00:03.000Z',
    },
  ],
};
const entry = (id: string, action = 'mapping.updated') => ({
  id,
  actor: { kind: 'user', userId: 'u1' },
  action,
  targetType: 'mapping',
  targetId: 'm1',
  before: { name: 'Old' },
  after: { name: 'New' },
  createdAt: '2026-12-09T12:00:00.000Z',
});

function Loc() {
  const l = useLocation();
  return <span data-testid="loc">{l.pathname + l.search}</span>;
}

function base() {
  return mockApi({
    'GET /api/sync/runs': runs,
    'GET /api/sync/runs/r1': runDetail,
    'GET /api/users': [{ ...owner, createdAt: '2026-12-01T00:00:00.000Z', lastLoginAt: null }],
    'GET /api/logs/audit': (c) => {
      const q = new URL(c.url, 'http://x').searchParams;
      if (q.get('cursor') === 'next1') return { items: [entry('a3')], nextCursor: null };
      return { items: [entry('a1'), entry('a2', 'match.chosen')], nextCursor: 'next1' };
    },
  });
}

describe('Logs', () => {
  it('expands a sync run to show what changed on each playlist', async () => {
    base();
    renderWithProviders(<Logs />, { route: '/logs' });
    const runsTable = await screen.findByRole('table', { name: 'Sync runs' });
    await userEvent.click(within(runsTable).getByRole('button', { name: /Details/ }));
    const detail = await screen.findByText('Sunday Morning – Setlist');
    const block = detail.closest('li')!;
    expect(within(block).getByText(/2 added/)).toBeInTheDocument();
    expect(within(block).getByText(/1 removed/)).toBeInTheDocument();
    expect(within(block).getByText('spotify:track:old1')).toBeInTheDocument();
  });

  it('filters the audit log, loads more with the cursor and exports the filtered CSV', async () => {
    const calls = base();
    renderWithProviders(<Logs />, { route: '/logs?log=audit' });
    const audit = await screen.findByRole('table', { name: 'Audit log' });
    await waitFor(() => expect(within(audit).getAllByRole('row')).toHaveLength(3));

    await userEvent.selectOptions(screen.getByLabelText('Action'), 'match.chosen');
    await userEvent.selectOptions(screen.getByLabelText('Who'), 'u1');
    await userEvent.type(screen.getByLabelText('From'), '2026-12-01');
    await userEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => {
      const last = calls.filter((c) => c.path === '/api/logs/audit').at(-1)!;
      const q = new URL(last.url, 'http://x').searchParams;
      expect(q.get('action')).toBe('match.chosen');
      expect(q.get('actorUserId')).toBe('u1');
      expect(q.get('from')).toBe(new Date('2026-12-01T00:00:00').toISOString());
    });

    const csv = screen.getByRole('link', { name: /Export CSV/ });
    const href = new URL(csv.getAttribute('href')!, 'http://x');
    expect(href.pathname).toBe('/api/logs/audit.csv');
    expect(href.searchParams.get('action')).toBe('match.chosen');
    expect(href.searchParams.get('actorUserId')).toBe('u1');

    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Audit log' })).getAllByRole('row')).toHaveLength(4));
    const more = calls.filter((c) => c.path === '/api/logs/audit').at(-1)!;
    expect(new URL(more.url, 'http://x').searchParams.get('cursor')).toBe('next1');
    expect(new URL(more.url, 'http://x').searchParams.get('action')).toBe('match.chosen');
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('shows who did it', async () => {
    base();
    renderWithProviders(<Logs />, { route: '/logs?log=audit' });
    const audit = await screen.findByRole('table', { name: 'Audit log' });
    await waitFor(() => expect(within(audit).getAllByText('lead@example.org').length).toBeGreaterThan(0));
  });

  describe('tabs', () => {
    it('shows only Sync runs by default, wired as a tabpanel', async () => {
      base();
      renderWithProviders(<Logs />, { route: '/logs' });
      const runsTab = screen.getByRole('tab', { name: 'Sync runs' });
      const auditTab = screen.getByRole('tab', { name: 'Audit log' });
      expect(screen.getByRole('tablist', { name: 'Logs' })).toBeInTheDocument();
      expect(runsTab).toHaveAttribute('aria-selected', 'true');
      expect(auditTab).toHaveAttribute('aria-selected', 'false');
      expect(runsTab).toHaveAttribute('tabindex', '0');
      expect(auditTab).toHaveAttribute('tabindex', '-1');
      const panel = screen.getByRole('tabpanel');
      expect(panel).toHaveAttribute('aria-labelledby', runsTab.id);
      expect(runsTab).toHaveAttribute('aria-controls', panel.id);
      expect(await screen.findByRole('table', { name: 'Sync runs' })).toBeInTheDocument();
      expect(screen.queryByRole('table', { name: 'Audit log' })).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Action')).not.toBeInTheDocument();
    });

    it('switches to the audit list on click and hides the runs', async () => {
      base();
      renderWithProviders(<Logs />, { route: '/logs' });
      await screen.findByRole('table', { name: 'Sync runs' });
      await userEvent.click(screen.getByRole('tab', { name: 'Audit log' }));
      expect(await screen.findByRole('table', { name: 'Audit log' })).toBeInTheDocument();
      expect(screen.queryByRole('table', { name: 'Sync runs' })).not.toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Audit log' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', screen.getByRole('tab', { name: 'Audit log' }).id);
    });

    it('opens on Audit log when the URL says log=audit', async () => {
      base();
      renderWithProviders(<Logs />, { route: '/logs?log=audit' });
      expect(screen.getByRole('tab', { name: 'Audit log' })).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByRole('table', { name: 'Audit log' })).toBeInTheDocument();
    });

    it('puts log=audit in the URL, and drops it for Sync runs', async () => {
      base();
      renderWithProviders(
        <>
          <Logs />
          <Loc />
        </>,
        { route: '/logs' },
      );
      expect(screen.getByTestId('loc')).toHaveTextContent('/logs');
      await userEvent.click(screen.getByRole('tab', { name: 'Audit log' }));
      expect(screen.getByTestId('loc')).toHaveTextContent('/logs?log=audit');
      await userEvent.click(screen.getByRole('tab', { name: 'Sync runs' }));
      expect(screen.getByTestId('loc')).not.toHaveTextContent('log=');
    });

    it('keeps other query parameters when switching tabs', async () => {
      base();
      renderWithProviders(
        <>
          <Logs />
          <Loc />
        </>,
        { route: '/logs?foo=bar' },
      );
      await userEvent.click(screen.getByRole('tab', { name: 'Audit log' }));
      expect(screen.getByTestId('loc')).toHaveTextContent('/logs?foo=bar&log=audit');
      await userEvent.click(screen.getByRole('tab', { name: 'Sync runs' }));
      expect(screen.getByTestId('loc')).toHaveTextContent(/^\/logs\?foo=bar$/);
    });

    it('makes the tab panel focusable', async () => {
      base();
      renderWithProviders(<Logs />, { route: '/logs' });
      expect(screen.getByRole('tabpanel')).toHaveAttribute('tabindex', '0');
    });

    it('moves between tabs with the arrow keys, Home and End', async () => {
      base();
      renderWithProviders(<Logs />, { route: '/logs' });
      screen.getByRole('tab', { name: 'Sync runs' }).focus();
      await userEvent.keyboard('{ArrowRight}');
      expect(screen.getByRole('tab', { name: 'Audit log' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: 'Audit log' })).toHaveFocus();
      await userEvent.keyboard('{ArrowRight}');
      expect(screen.getByRole('tab', { name: 'Sync runs' })).toHaveAttribute('aria-selected', 'true');
      await userEvent.keyboard('{End}');
      expect(screen.getByRole('tab', { name: 'Audit log' })).toHaveFocus();
      await userEvent.keyboard('{Home}');
      expect(screen.getByRole('tab', { name: 'Sync runs' })).toHaveFocus();
      await userEvent.keyboard('{ArrowLeft}');
      expect(screen.getByRole('tab', { name: 'Audit log' })).toHaveAttribute('aria-selected', 'true');
    });
  });
});

describe('Logs: diagnostics', () => {
  it('copies the diagnostics text and links a prefilled issue', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mockApi({
      'GET /api/sync/runs': runs,
      'GET /api/diagnostics': { text: 'version 1.2.3 & more' },
    });
    renderWithProviders(<Logs />, { route: '/logs' });
    await userEvent.click(await screen.findByRole('button', { name: 'Copy diagnostics' }));
    expect(writeText).toHaveBeenCalledWith('version 1.2.3 & more');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open a GitHub issue with these details' })).toHaveAttribute(
      'href',
      `https://github.com/jmheist/pco-playlist-sync/issues/new?body=${encodeURIComponent('version 1.2.3 & more')}`,
    );
  });
});
