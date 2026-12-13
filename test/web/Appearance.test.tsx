import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_THEMES } from '../../src/shared/theme/builtins';
import type { ThemeEntry } from '../../src/shared/theme/model';
import { Appearance } from '../../src/web/pages/Appearance';
import { ThemeProvider } from '../../src/web/theme/ThemeProvider';
import { mockApi, renderWithProviders, reply, type Handler } from './helpers';

const custom: ThemeEntry = {
  id: 'youth',
  builtIn: false,
  theme: { ...BUILTIN_THEMES[0]!.theme, name: 'Youth Night' },
};
const list = (activeId = 'default', themes: ThemeEntry[] = [...BUILTIN_THEMES, custom]) => ({ activeId, themes });

function setup(extra: Record<string, Handler | object> = {}, themes?: ThemeEntry[]) {
  const calls = mockApi({
    'GET /api/themes': list('default', themes),
    'GET /api/theme': BUILTIN_THEMES[0]!,
    ...extra,
  });
  renderWithProviders(
    <ThemeProvider>
      <Appearance />
    </ThemeProvider>,
    { route: '/settings/appearance' },
  );
  return calls;
}

const card = (name: string) => screen.getByRole('heading', { name }).closest('li')!;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});

describe('Appearance', () => {
  it('lists the themes and marks the one in use', async () => {
    setup();
    await screen.findByRole('heading', { name: 'Youth Night' });
    expect(screen.getByRole('heading', { name: 'Theme' })).toBeInTheDocument();
    expect(within(card('Default')).getByText('In use')).toBeInTheDocument();
    expect(within(card('Default')).queryByText(/built in/i)).toBeNull();
    expect(within(card('Cornerstone Worship')).queryByText(/built in|yours|in use/i)).toBeNull();
    expect(within(card('Youth Night')).getByText('Yours')).toBeInTheDocument();
    expect(within(card('Default')).queryByRole('button', { name: 'Use this theme' })).toBeNull();
    expect(within(card('Cornerstone Worship')).queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(within(card('Youth Night')).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('announces success and marks the active card', async () => {
    setup({ 'PUT /api/theme': custom });
    await screen.findByRole('heading', { name: 'Youth Night' });
    expect(card('Default')).toHaveAttribute('aria-current', 'true');
    await userEvent.click(within(card('Youth Night')).getByRole('button', { name: 'Use this theme' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Theme in use: Youth Night.'));
  });

  it('shows the invalid-file text for a 413 from the server', async () => {
    setup({ 'POST /api/themes/import': reply(413, { code: 'FST_ERR_CTP_BODY_TOO_LARGE', error: 'big' }) });
    await screen.findByRole('heading', { name: 'Youth Night' });
    await userEvent.upload(screen.getByLabelText('Import a theme file…'), new File(['{}'], 'x.json', { type: 'application/json' }));
    expect(await screen.findByText(/isn’t a theme this app can read/)).toBeInTheDocument();
  });

  it('Use this theme sends PUT /api/theme with the id', async () => {
    const calls = setup({ 'PUT /api/theme': custom });
    await screen.findByRole('heading', { name: 'Youth Night' });
    await userEvent.click(within(card('Youth Night')).getByRole('button', { name: 'Use this theme' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ id: 'youth' }));
  });

  it('Delete asks first, then sends DELETE', async () => {
    const calls = setup({ 'DELETE /api/themes/youth': reply(204, undefined) });
    await screen.findByRole('heading', { name: 'Youth Night' });
    await userEvent.click(within(card('Youth Night')).getByRole('button', { name: 'Delete Youth Night' }));
    expect(screen.getByText('Delete this theme? If it’s in use, everyone sees the Default theme instead.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/themes/youth')).toBe(true));
  });

  it('imports a theme file by posting its parsed JSON', async () => {
    const calls = setup({ 'POST /api/themes/import': reply(201, custom) });
    await screen.findByRole('heading', { name: 'Youth Night' });
    const file = new File([JSON.stringify({ format: 'pco-playlist-sync-theme', version: 1 })], 'x.pco-theme.json', { type: 'application/json' });
    await userEvent.upload(screen.getByLabelText('Import a theme file…'), file);
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/api/themes/import')?.body).toEqual({ format: 'pco-playlist-sync-theme', version: 1 }),
    );
  });

  it('shows the invalid_theme_file text for a non-JSON file, without a request', async () => {
    const calls = setup();
    await screen.findByRole('heading', { name: 'Youth Night' });
    await userEvent.upload(screen.getByLabelText('Import a theme file…'), new File(['nope'], 'x.json', { type: 'application/json' }));
    expect(
      await screen.findByText('This file isn’t a theme this app can read. Choose a file exported from PCO Playlist Sync.'),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/themes/import')).toBe(false);
  });

  it('shows the limit text when the server answers 409', async () => {
    setup({ 'POST /api/themes/import': reply(409, { code: 'too_many_themes', error: 'x' }) });
    await screen.findByRole('heading', { name: 'Youth Night' });
    await userEvent.upload(screen.getByLabelText('Import a theme file…'), new File(['{}'], 'x.json', { type: 'application/json' }));
    expect(await screen.findByText('You have 20 themes, the most allowed. Delete one to add another.')).toBeInTheDocument();
  });

  it('disables Create and Import at 20 custom themes', async () => {
    const many = Array.from({ length: 20 }, (_, i): ThemeEntry => ({ ...custom, id: `t${i}`, theme: { ...custom.theme, name: `Mine ${i}` } }));
    setup({}, [...BUILTIN_THEMES, ...many]);
    await screen.findByRole('heading', { name: 'Mine 0' });
    expect(screen.getByRole('button', { name: 'Create a theme' })).toBeDisabled();
    expect(screen.getByLabelText('Import a theme file…')).toBeDisabled();
    expect(screen.getByText('You have 20 themes, the most allowed. Delete one to add another.')).toBeInTheDocument();
  });

  it('exports a theme as a download', async () => {
    setup();
    await screen.findByRole('heading', { name: 'Youth Night' });
    const url = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: url, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await userEvent.click(within(card('Youth Night')).getByRole('button', { name: 'Export' }));
    expect(url).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it('choosing Light stores pps.colorMode', async () => {
    setup();
    await screen.findByRole('heading', { name: 'Youth Night' });
    expect(screen.getByRole('radio', { name: 'Match my computer' })).toBeChecked();
    expect(screen.getByText('Only for this browser.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Light' }));
    expect(localStorage.getItem('pps.colorMode')).toBe('light');
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked();
  });

  it('adds no level-1 heading of its own (it sits inside Settings) with the creator open', async () => {
    setup();
    await screen.findByRole('heading', { name: 'Youth Night' });
    await userEvent.click(screen.getByRole('button', { name: 'Create a theme' }));
    expect(screen.getByRole('heading', { name: 'New theme' })).toBeInTheDocument();
    expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0);
  });
});
