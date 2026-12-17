import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from '../../src/web/browser';
import { restartPolling, Settings } from '../../src/web/pages/Settings';
import { BUILTIN_THEMES } from '../../src/shared/theme/builtins';
import { admin, owner } from './fixtures';
import { mockApi, renderWithProviders, reply, type Handler } from './helpers';
import { Route, Routes, useLocation } from 'react-router';

function Loc() {
  const l = useLocation();
  return <p data-testid="loc">{l.pathname + l.search + l.hash}</p>;
}

const settings = {
  syncIntervalMinutes: 60,
  matchThreshold: 0.75,
  closeCallMargin: 0.05,
  logRetentionDays: 365,
  orgTimeZone: 'America/Chicago',
  updateChannel: 'stable',
  skipWords: ['Wedding'],
  setupComplete: true,
};
const backups = [
  { file: 'app-2026-12-08.db', appVersion: '1.2.0', schemaVersion: 3, createdAt: '2026-12-08T03:00:00.000Z', sizeBytes: 524_288 },
];
const KEY = 'pps_abcd1234efgh5678ijkl9012mnop3456';

function base(extra: Record<string, unknown> = {}, me: typeof owner | typeof admin = owner) {
  return mockApi({
    'GET /api/auth/me': me,
    'GET /api/settings': settings,
    'GET /api/connections': {
      pco: { connected: true, orgName: 'Cornerstone', needsReconnect: false, versionUnsupported: false, tokenPageUrl: 'https://example.com/t' },
      spotify: {
        appConfigured: true,
        connected: true,
        displayName: 'Worship',
        clientId: 'cid',
        needsReconnect: false,
        premiumRequired: false,
        redirectUri: 'http://127.0.0.1:3000/cb',
        mode: 'paste',
      },
    },
    'GET /api/api-keys': [],
    'GET /api/backups': backups,
    'GET /api/updates': { current: '1.2.0', channel: 'stable', update: null },
    'GET /api/themes': { activeId: 'default', themes: BUILTIN_THEMES },
    'GET /api/theme': BUILTIN_THEMES[0]!,
    'GET /api/users': [{ ...me, createdAt: '2026-12-01T00:00:00.000Z', lastLoginAt: null }],
    'GET /api/sync/runs': [],
    'GET /api/logs/audit': { items: [], nextCursor: null },
    ...extra,
  } as Record<string, Handler | object>);
}

beforeEach(() => {
  restartPolling.intervalMs = 5;
});

describe('Settings: stale Spotify error', () => {
  it('leaving the Connections tab removes spotifyError and keeps other params', async () => {
    base();
    renderWithProviders(
      <>
        <Settings />
        <Loc />
      </>,
      { route: '/settings?tab=connections&spotifyError=failed&x=1' },
    );
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'People' }));
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent('/settings?tab=people&x=1'));
    expect(screen.getByTestId('loc').textContent).not.toContain('spotifyError');
  });
});

describe('Settings: skip words', () => {
  it('shows the field with its help, and saving sends skipWords', async () => {
    const calls = base({ 'PATCH /api/settings': { ...settings, skipWords: ['Wedding', 'Funeral'] } });
    renderWithProviders(<Settings />, { route: '/settings' });
    const input = await screen.findByLabelText('Skip plans in every playlist whose title contains');
    expect(input).toHaveAttribute('id', 'skip-words');
    expect(
      screen.getByText("Applies to every setlist and songbook. To skip words in just one playlist, add them on that playlist's Edit form."),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Wedding' })).toBeInTheDocument();
    await userEvent.type(input, 'Funeral{Enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ skipWords: ['Wedding', 'Funeral'] }));
  });

  it('shows a skip_words_invalid error under the field', async () => {
    base({ 'PATCH /api/settings': reply(400, { code: 'skip_words_invalid', error: 'Too many skip words.' }) });
    renderWithProviders(<Settings />, { route: '/settings#skip-words' });
    const input = await screen.findByLabelText('Skip plans in every playlist whose title contains');
    await waitFor(() => expect(input).toHaveFocus());
    await userEvent.type(input, 'Funeral{Enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    const err = await screen.findByText('Too many skip words.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(err).toHaveAttribute('id', 'skip-words-err');
  });

  it('removes a chip with its button', async () => {
    const calls = base({ 'PATCH /api/settings': { ...settings, skipWords: [] } });
    renderWithProviders(<Settings />, { route: '/settings' });
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Wedding' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ skipWords: [] }));
  });
});

describe('Settings: change password', () => {
  const fill = async (current: string, next: string, confirm = next) => {
    const form = (await screen.findByRole('heading', { name: 'Change your password' })).closest('section')!;
    await userEvent.type(within(form).getByLabelText('Current password'), current);
    await userEvent.type(within(form).getByLabelText('New password'), next);
    await userEvent.type(within(form).getByLabelText('Confirm password'), confirm);
    return form;
  };

  it('sends the current and new password, then confirms and clears the form', async () => {
    const calls = base({ 'POST /api/auth/password': { __status: 204, body: undefined } });
    renderWithProviders(<Settings />, { route: '/settings?tab=people' });
    const form = await fill('old password here', 'a brand new passphrase');
    await userEvent.click(within(form).getByRole('button', { name: 'Change password' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/auth/password')).toBe(true));
    expect(calls.find((c) => c.path === '/api/auth/password')!.body).toEqual({
      currentPassword: 'old password here',
      newPassword: 'a brand new passphrase',
    });
    expect(await within(form).findByRole('status')).toHaveTextContent(/Password changed/);
    expect(within(form).getByLabelText('Current password')).toHaveValue('');
  });

  it('does not send a new password that is too short or does not match', async () => {
    const calls = base();
    renderWithProviders(<Settings />, { route: '/settings?tab=people' });
    const form = await fill('old password here', 'a brand new passphrase', 'something else entirely');
    await userEvent.click(within(form).getByRole('button', { name: 'Change password' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(/don’t match/);
    expect(calls.some((c) => c.path === '/api/auth/password')).toBe(false);
  });

  it('shows a friendly error for a wrong current password', async () => {
    base({ 'POST /api/auth/password': { __status: 403, body: { code: 'wrong_password', error: 'The current password is incorrect' } } });
    renderWithProviders(<Settings />, { route: '/settings?tab=people' });
    const form = await fill('not it at all', 'a brand new passphrase');
    await userEvent.click(within(form).getByRole('button', { name: 'Change password' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(/current password is incorrect/i);
  });
});

describe('Settings', () => {
  it('saves only the changed fields', async () => {
    const calls = base({ 'PATCH /api/settings': { ...settings, syncIntervalMinutes: 30 } });
    renderWithProviders(<Settings />, { route: '/settings' });
    const interval = await screen.findByLabelText(/Sync every/);
    await waitFor(() => expect(interval).toHaveValue(60));
    await userEvent.clear(interval);
    await userEvent.type(interval, '30');
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ syncIntervalMinutes: 30 });
    expect(await screen.findByRole('status')).toHaveTextContent('Settings saved.');
  });

  it('shows the server’s field errors from a 400', async () => {
    base({
      'PATCH /api/settings': reply(400, {
        code: 'invalid_request',
        error: 'The request is invalid',
        issues: [{ path: 'syncIntervalMinutes', message: 'Too small: expected number to be >=15' }],
      }),
    });
    renderWithProviders(<Settings />, { route: '/settings' });
    const interval = await screen.findByLabelText(/Sync every/);
    await waitFor(() => expect(interval).toHaveValue(60));
    await userEvent.clear(interval);
    await userEvent.type(interval, '5');
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Too small: expected number to be >=15')).toBeInTheDocument();
    expect(interval).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows a new API key once, then only its masked prefix', async () => {
    let keys: unknown[] = [];
    const calls = base({
      'GET /api/api-keys': () => keys,
      'POST /api/api-keys': () => {
        keys = [{ id: 'k1', name: 'Companion', prefix: 'pps_abcd', createdAt: '2026-12-09T12:00:00.000Z', lastUsedAt: null, revokedAt: null }];
        return reply(201, { id: 'k1', name: 'Companion', prefix: 'pps_abcd', key: KEY });
      },
    });
    renderWithProviders(<Settings />, { route: '/settings?tab=connections' });
    await userEvent.type(await screen.findByLabelText('Key name'), 'Companion');
    await userEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText(KEY)).toBeInTheDocument();
    expect(screen.getByText(/shown only once/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'Companion' });
    await userEvent.click(screen.getByRole('button', { name: 'I’ve copied it' }));
    expect(screen.queryByText(KEY)).not.toBeInTheDocument();
    const row = (await screen.findByText('Companion')).closest('tr')!;
    expect(within(row).getByText(/^pps_abcd…$/)).toBeInTheDocument();
    expect(row.textContent).not.toContain(KEY);
  });

  it('keeps a new API key (and its secret) when you switch tabs and come back', async () => {
    base({ 'POST /api/api-keys': () => reply(201, { id: 'k1', name: 'Companion', prefix: 'pps_abcd', key: KEY }) });
    renderWithProviders(<Settings />, { route: '/settings?tab=connections' });
    await userEvent.type(await screen.findByLabelText('Key name'), 'Companion');
    await userEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText(KEY)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'People' }));
    expect(screen.queryByText(KEY)).not.toBeVisible();
    await userEvent.click(screen.getByRole('tab', { name: 'Connections' }));
    expect(screen.getByText(KEY)).toBeVisible();
  });

  it('hides restore from admins', async () => {
    base({}, admin);
    renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
    expect(await screen.findByText('app-2026-12-08.db')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument();
  });

  it('restores a backup after explicit confirmation, waits for the restart, then reloads', async () => {
    const reload = vi.spyOn(browser, 'reload').mockImplementation(() => {});
    let healthCalls = 0;
    const calls = base({
      'POST /api/backups/app-2026-12-08.db/restore': reply(202, { restoring: 'app-2026-12-08.db', restarting: true }),
      'GET /api/health': () => (++healthCalls < 3 ? reply(503, { code: 'restarting', error: 'x' }) : { status: 'ok', version: '1.2.0' }),
    });
    renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
    await userEvent.click(await screen.findByRole('button', { name: /Restore app-2026-12-08.db/ }));
    const go = screen.getByRole('button', { name: 'Restore this backup' });
    expect(go).toBeDisabled();
    await userEvent.click(screen.getByLabelText(/replaces all current data/));
    await userEvent.click(go);
    expect(await screen.findByText(/Restarting…/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ confirm: true });
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(healthCalls).toBeGreaterThanOrEqual(3);
  });

  it('offers the backup download to the owner only, with a note about the keys', async () => {
    base();
    renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
    const link = await screen.findByRole('link', { name: 'Download backup' });
    expect(link).toHaveAttribute('href', '/api/backups/download');
    expect(screen.getByText(/doesn’t include the Planning Center or Spotify keys/)).toBeInTheDocument();
  });

  it('hides download and restore-from-file from admins', async () => {
    base({}, admin);
    renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
    expect(await screen.findByText('app-2026-12-08.db')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Download backup' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore from a file…' })).not.toBeInTheDocument();
  });

  it('uploads a chosen file, asks for confirmation, then restores it', async () => {
    vi.spyOn(browser, 'reload').mockImplementation(() => {});
    const calls = base({
      'POST /api/backups/upload': reply(201, { file: 'uploaded-2026-12-15.db' }),
      'POST /api/backups/uploaded-2026-12-15.db/restore': reply(202, { restoring: 'uploaded-2026-12-15.db', restarting: true }),
      'GET /api/health': { status: 'ok', version: '1.2.0' },
    });
    renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
    await screen.findByText('app-2026-12-08.db');
    const file = new File(['SQLite format 3\0'], 'my-backup.db', { type: 'application/octet-stream' });
    await userEvent.upload(screen.getByLabelText('Restore from a file…'), file);
    expect(await screen.findByText('Restore the uploaded file?')).toBeInTheDocument();
    const upload = calls.find((c) => c.path === '/api/backups/upload')!;
    expect(upload.method).toBe('POST');
    expect(upload.headers['content-type']).toBe('application/octet-stream');
    expect(upload.rawBody).toBe(file);
    expect(calls.some((c) => c.path.endsWith('/restore'))).toBe(false);
    await userEvent.click(screen.getByLabelText(/replaces all current data/));
    await userEvent.click(screen.getByRole('button', { name: 'Restore this backup' }));
    expect(await screen.findByText(/Restarting…/)).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/api/backups/uploaded-2026-12-15.db/restore')!.body).toEqual({ confirm: true });
  });

  it('shows the server message when the file is from a newer version', async () => {
    const calls = base({
      'POST /api/backups/upload': reply(409, { code: 'backup_too_new', error: 'This backup is from a newer version of the app. Update this install first.' }),
    });
    renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
    await screen.findByText('app-2026-12-08.db');
    await userEvent.upload(screen.getByLabelText('Restore from a file…'), new File(['x'], 'b.db'));
    expect(await screen.findByRole('alert')).toHaveTextContent('This backup is from a newer version of the app. Update this install first.');
    expect(calls.some((c) => c.path.endsWith('/restore'))).toBe(false);
  });

  it('refreshes the backups list after an upload and clears the old error when a new upload starts', async () => {
    let uploads = 0;
    const calls = base({
      'POST /api/backups/upload': () => {
        uploads += 1;
        if (uploads === 1) return reply(400, { code: 'not_a_backup', error: 'That file is not a backup from this app.' });
        return { file: 'uploaded-2026-12-15.db' };
      },
    });
    renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
    await screen.findByText('app-2026-12-08.db');
    const listCalls = () => calls.filter((c) => c.method === 'GET' && c.path === '/api/backups').length;
    const input = screen.getByLabelText('Restore from a file…');
    await userEvent.upload(input, new File(['x'], 'a.db'));
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is not a backup from this app.');
    const before = listCalls();
    await userEvent.upload(input, new File(['y'], 'b.db'));
    expect(await screen.findByText('Restore the uploaded file?')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
  });

  it('shows the version and an available update on the Backups and version tab', async () => {
    base({
      'GET /api/updates': { current: '1.2.0', channel: 'stable', update: { latest: '1.3.0', newer: true, notesUrl: 'https://github.com/x/y/releases/tag/v1.3.0' } },
    });
    renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
    expect(await screen.findByText(/1\.3\.0 is available/)).toBeInTheDocument();
    const section = screen.getByRole('tabpanel');
    expect(within(section).getByRole('heading', { name: 'Backups' })).toBeInTheDocument();
    expect(within(section).getByRole('heading', { name: 'Version and updates' })).toBeInTheDocument();
    // 1.2.0 shows twice on this tab: the backup's app version and the running version.
    expect(within(section).getAllByText('1.2.0')).toHaveLength(2);
    expect(screen.getByRole('link', { name: /Release notes/ })).toHaveAttribute('href', 'https://github.com/x/y/releases/tag/v1.3.0');
  });
});

describe('Settings: tabs', () => {
  const names = ['Sync', 'Connections', 'People', 'Appearance', 'Backups and version', 'Logs'];

  it('lists the tabs in order, opens Sync and matching, and renders only that panel', async () => {
    base();
    renderWithProviders(<Settings />, { route: '/settings' });
    expect(screen.getByRole('tablist', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(names);
    expect(screen.getByRole('tab', { name: 'Sync' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByLabelText('Skip plans in every playlist whose title contains')).toBeInTheDocument();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('tabindex', '0');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Sync and matching']);
    expect(screen.queryByRole('heading', { name: 'API keys' })).not.toBeInTheDocument();
  });

  it('keeps every panel with its own id; inactive ones are hidden and each tab controls its own', async () => {
    base();
    renderWithProviders(<Settings />, { route: '/settings?tab=connections' });
    const panels = Array.from(document.querySelectorAll('[role="tabpanel"]'));
    expect(panels).toHaveLength(6);
    expect(new Set(panels.map((p) => p.id)).size).toBe(6);
    for (const tab of screen.getAllByRole('tab')) {
      const panel = document.getElementById(tab.getAttribute('aria-controls')!)!;
      expect(panel.getAttribute('aria-labelledby')).toBe(tab.id);
      expect(panel.hidden).toBe(tab.getAttribute('aria-selected') !== 'true');
    }
    await screen.findByLabelText('Key name');
  });

  it('scrolls the selected tab into view when it first appears', () => {
    base();
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    try {
      renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
      expect(spy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
      expect(spy.mock.contexts[0]).toBe(screen.getByRole('tab', { name: 'Backups and version' }));
    } finally {
      // @ts-expect-error jsdom has no scrollIntoView
      delete Element.prototype.scrollIntoView;
    }
  });

  it('opens the tab named in the address', async () => {
    base();
    renderWithProviders(<Settings />, { route: '/settings?tab=connections' });
    expect(screen.getByRole('tab', { name: 'Connections' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByLabelText('Key name')).toBeInTheDocument();
    expect(screen.queryByLabelText('Skip plans in every playlist whose title contains')).not.toBeInTheDocument();
  });

  it('shows the theme picker right in the Appearance tab, with no link to another page', async () => {
    base();
    renderWithProviders(<Settings />, { route: '/settings?tab=appearance' });
    const panel = screen.getByRole('tabpanel');
    expect(await within(panel).findByRole('heading', { name: 'Cornerstone Worship' })).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Theme' })).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Create a theme' })).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Light or dark' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Change the appearance' })).toBeNull();
  });

  it('lists the team in the People tab, with the invite link and the password form', async () => {
    base();
    renderWithProviders(<Settings />, { route: '/settings?tab=people' });
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByRole('heading', { name: 'Users', level: 2 })).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Change your password', level: 2 })).toBeInTheDocument();
    expect(await within(panel).findByText(owner.email)).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Create invite link' })).toBeInTheDocument();
  });

  it('shows the Logs tab with its own Sync runs and Audit log tabs, kept in the log parameter', async () => {
    base();
    renderWithProviders(
      <>
        <Settings />
        <Loc />
      </>,
      { route: '/settings?tab=logs' },
    );
    const panel = screen.getByRole('tabpanel', { name: 'Logs' });
    expect(within(panel).getByRole('heading', { name: 'Logs', level: 2 })).toBeInTheDocument();
    expect(within(panel).getByRole('tab', { name: 'Sync runs' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(within(panel).getByRole('tab', { name: 'Audit log' }));
    expect(await within(panel).findByText('No entries match.')).toBeInTheDocument();
    expect(screen.getByTestId('loc')).toHaveTextContent('/settings?tab=logs&log=audit');
    expect(screen.getByRole('tab', { name: 'Logs' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('tab', { name: 'People' }));
    expect(screen.getByTestId('loc')).toHaveTextContent(/^\/settings\?tab=people$/);
  });

  it.each([
    ['keys', '/settings?tab=connections&x=1'],
    ['password', '/settings?tab=people&x=1'],
    ['users', '/settings?tab=people&x=1'],
  ])('sends the old tab=%s address to the tab that holds it now', async (old, to) => {
    base();
    renderWithProviders(
      <Routes>
        <Route
          path="/settings"
          element={
            <>
              <Settings />
              <Loc />
            </>
          }
        />
      </Routes>,
      { route: `/settings?tab=${old}&x=1` },
    );
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe(to));
  });

  it('falls back to Sync and matching for an unknown tab', async () => {
    base();
    renderWithProviders(<Settings />, { route: '/settings?tab=nope' });
    expect(screen.getByRole('tab', { name: 'Sync' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByLabelText('Skip plans in every playlist whose title contains')).toBeInTheDocument();
  });

  it('moves between tabs with the arrow keys, Home and End', async () => {
    base();
    renderWithProviders(<Settings />, { route: '/settings' });
    screen.getByRole('tab', { name: 'Sync' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Connections' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Connections' })).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Logs' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Sync' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Logs' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: 'Sync' })).toHaveFocus();
  });

  it('puts the tab in the address and leaves none for the first tab', async () => {
    base();
    renderWithProviders(
      <>
        <Settings />
        <Loc />
      </>,
      { route: '/settings' },
    );
    await userEvent.click(screen.getByRole('tab', { name: 'Backups and version' }));
    expect(screen.getByTestId('loc')).toHaveTextContent('/settings?tab=backups');
    await userEvent.click(screen.getByRole('tab', { name: 'Sync' }));
    expect(screen.getByTestId('loc')).toHaveTextContent(/^\/settings$/);
  });

  it('still focuses the skip-words field at /settings#skip-words', async () => {
    base();
    renderWithProviders(<Settings />, { route: '/settings#skip-words' });
    const input = await screen.findByLabelText('Skip plans in every playlist whose title contains');
    await waitFor(() => expect(input).toHaveFocus());
  });
});

describe('Settings: usage reporting', () => {
  const rep = (o: Record<string, unknown> = {}) => ({ enabled: true, noticeSeen: true, forcedOff: false, lastSentAt: null, lastBody: null, ...o });
  const open = () => renderWithProviders(<Settings />, { route: '/settings?tab=backups#usage-reporting' });

  it('the switch turns reporting off', async () => {
    const calls = base({ 'GET /api/reporting': rep(), 'PATCH /api/reporting': rep({ enabled: false }) });
    open();
    const sw = await screen.findByRole('switch', { name: 'Send anonymous usage counts' });
    expect(sw).toBeChecked();
    expect(screen.getByRole('heading', { name: 'Usage reporting' }).closest('section')).toHaveAttribute('id', 'usage-reporting');
    await userEvent.click(sw);
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ enabled: false }));
  });

  it('says nothing has been sent yet', async () => {
    base({ 'GET /api/reporting': rep() });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Show the last report' }));
    expect(screen.getByText('Nothing has been sent yet.')).toBeInTheDocument();
  });

  it('shows the last report as sent', async () => {
    base({ 'GET /api/reporting': rep({ lastSentAt: Date.UTC(2026, 11, 9, 12), lastBody: { v: 1, marker: 'xyz' } }) });
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Show the last report' }));
    expect(await screen.findByText(/"marker": "xyz"/)).toBeInTheDocument();
    expect(screen.getByText(/^Sent /)).toBeInTheDocument();
  });

  it('replaces the switch with a note when forced off', async () => {
    base({ 'GET /api/reporting': rep({ forcedOff: true }) });
    open();
    expect(await screen.findByText('Usage reporting is turned off for this install (REPORTING=off).')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });
});

describe('Settings: usage reporting notice', () => {
  const state = (o: Record<string, unknown> = {}) => ({ enabled: true, noticeSeen: false, forcedOff: false, lastSentAt: null, lastBody: null, ...o });
  const NOTICE = /sends anonymous usage counts once a day/;

  it('shows the notice above the tabs, with a link to the section', async () => {
    base({ 'GET /api/reporting': state() });
    renderWithProviders(<Settings />, { route: '/settings?tab=connections' });
    expect(await screen.findByText(NOTICE)).toHaveTextContent('No names, songs or plans are sent.');
    expect(screen.getByRole('link', { name: 'What’s sent?' })).toHaveAttribute('href', '/settings?tab=backups#usage-reporting');
  });

  it('is hidden once seen, and when forced off', async () => {
    base({ 'GET /api/reporting': state({ noticeSeen: true }) });
    const first = renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
    await screen.findByRole('heading', { name: 'Usage reporting' });
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    first.unmount();
    base({ 'GET /api/reporting': state({ forcedOff: true }) });
    renderWithProviders(<Settings />, { route: '/settings?tab=backups' });
    await screen.findByText(/turned off for this install/);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('OK marks the notice seen', async () => {
    const calls = base({ 'GET /api/reporting': state(), 'PATCH /api/reporting': state({ noticeSeen: true }) });
    renderWithProviders(<Settings />);
    await screen.findByText(NOTICE);
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ noticeSeen: true }));
  });

  it('Turn off disables reporting and marks the notice seen', async () => {
    const calls = base({ 'GET /api/reporting': state(), 'PATCH /api/reporting': state({ enabled: false, noticeSeen: true }) });
    renderWithProviders(<Settings />);
    await screen.findByText(NOTICE);
    await userEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ enabled: false, noticeSeen: true }));
  });
});
