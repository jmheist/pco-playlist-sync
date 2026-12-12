import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_THEMES } from '../../src/shared/theme/builtins';
import type { ThemeEntry } from '../../src/shared/theme/model';
import { blankTheme, ThemeEditor } from '../../src/web/pages/ThemeEditor';
import { mockApi, renderWithProviders } from './helpers';

vi.mock('../../src/web/theme/fonts', () => ({ loadThemeFonts: () => Promise.resolve() }));

const base = BUILTIN_THEMES[0]!.theme;
const saved: ThemeEntry = { id: 'mine', builtIn: false, theme: { ...base, name: 'My theme' } };

function setup(id: string | null = null, routes: Record<string, object> = {}) {
  const onDone = vi.fn();
  const calls = mockApi({
    'POST /api/themes': saved,
    'PUT /api/themes/mine': saved,
    'PUT /api/theme': saved,
    ...routes,
  });
  renderWithProviders(<ThemeEditor initial={blankTheme(base)} id={id} onDone={onDone} />);
  return { calls, onDone };
}

const sample = () => screen.getByTestId('theme-sample');
const setHex = async (label: string, value: string) => {
  const f = screen.getByLabelText(label);
  await userEvent.clear(f);
  await userEvent.type(f, value);
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});

describe('ThemeEditor', () => {
  it('starts a new theme from Default, named My theme, with no overrides and no dark palette', () => {
    setup();
    expect(screen.getByRole('heading', { name: 'New theme' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('My theme');
    expect(screen.getByLabelText('Work out the dark version for me')).toBeChecked();
  });

  it('updates the preview when the accent changes, and rejects a bad hex', async () => {
    setup();
    await setHex('Accent', '#7a2e3a');
    expect(sample().style.getPropertyValue('--primary')).toBe('#7a2e3a');
    await userEvent.clear(screen.getByLabelText('Accent'));
    await userEvent.type(screen.getByLabelText('Accent'), '#12');
    expect(screen.getByText('Use a colour like #1f6b57.')).toBeInTheDocument();
    expect(sample().style.getPropertyValue('--primary')).toBe('#7a2e3a');
  });

  it('warns about low contrast but keeps Save enabled', async () => {
    setup();
    await setHex('Background', '#ffffff');
    await setHex('Accent', '#ffffff');
    expect(screen.getByRole('status')).toHaveTextContent('The accent line is hard to read against the page on the light version');
    expect(screen.getByRole('button', { name: 'Save theme' })).toBeEnabled();
  });

  it('refuses a logo over 256 KB without making a request', async () => {
    const { calls } = setup();
    const file = new File([new Uint8Array(300_000)], 'big.png', { type: 'image/png' });
    await userEvent.upload(screen.getByLabelText('Logo for light backgrounds'), file);
    expect(screen.getByText('That image is over 256 KB. Choose a smaller one.')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('refuses a logo of another type', async () => {
    setup();
    const file = new File(['<p>hi</p>'], 'x.html', { type: 'text/html' });
    await userEvent.upload(screen.getByLabelText('Logo for dark backgrounds (optional)'), file, { applyAccept: false });
    expect(screen.getByText('Choose a PNG, JPEG, WebP or SVG image.')).toBeInTheDocument();
  });

  it('shows a chosen logo as an image and removes it', async () => {
    setup();
    await userEvent.upload(screen.getByLabelText('Logo for light backgrounds'), new File(['<svg/>'], 'l.svg', { type: 'image/svg+xml' }));
    const img = await screen.findByRole('img');
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/);
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('Reset on an override puts back the derived value', async () => {
    setup();
    const kicker = screen.getByLabelText('Kicker (light)');
    const derived = (kicker as HTMLInputElement).value;
    expect(screen.getByRole('button', { name: 'Reset Kicker (light)' })).toBeDisabled();
    fireEvent.change(kicker, { target: { value: '#7a2e3a' } });
    expect(kicker).toHaveValue('#7a2e3a');
    await userEvent.click(screen.getByRole('button', { name: 'Reset Kicker (light)' }));
    expect(kicker).toHaveValue(derived);
  });

  it('warns about a dark accent that is too dim once the dark version is set by hand', async () => {
    setup();
    await userEvent.click(screen.getByText('Fine-tune every colour'));
    await userEvent.click(screen.getByLabelText('Work out the dark version for me'));
    await setHex('Dark background', '#100e0f');
    fireEvent.change(screen.getByLabelText('Kicker (dark)'), { target: { value: '#7a2e3a' } });
    expect(screen.getByRole('status')).toHaveTextContent(
      'on the dark version (2.0 : 1). Try a lighter accent, or set the dark accent under Fine-tune.',
    );
    expect(screen.getByRole('button', { name: 'Save theme' })).toBeEnabled();
  });

  it('keeps the preview out of the accessibility tree', () => {
    setup();
    expect(sample()).toHaveAttribute('aria-hidden', 'true');
    expect(sample()).toHaveAttribute('inert');
    expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Sync' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Preview' })).toBeInTheDocument();
  });

  it('refuses an empty logo file', async () => {
    setup();
    await userEvent.upload(screen.getByLabelText('Logo for light backgrounds'), new File([], 'e.png', { type: 'image/png' }));
    expect(screen.getByText('Choose a PNG, JPEG, WebP or SVG image.')).toBeInTheDocument();
  });

  it('disables Export while the name is empty', async () => {
    setup();
    await userEvent.clear(screen.getByLabelText('Name'));
    expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
  });

  it('disables Save when the name is empty', async () => {
    setup();
    await userEvent.clear(screen.getByLabelText('Name'));
    expect(screen.getByRole('button', { name: 'Save theme' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Use this theme' })).toBeDisabled();
  });

  it('posts a new theme as ThemeData only', async () => {
    const { calls, onDone } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Save theme' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/themes')!;
    const body = post.body as Record<string, unknown>;
    expect(body).toEqual(blankTheme(base));
    expect(body).not.toHaveProperty('id');
    expect(body).not.toHaveProperty('format');
    expect(body).not.toHaveProperty('version');
  });

  it('puts an existing theme', async () => {
    const { calls, onDone } = setup('mine');
    expect(screen.getByRole('heading', { name: 'Edit “My theme”' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save theme' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls.map((c) => `${c.method} ${c.path}`)).toContain('PUT /api/themes/mine');
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/themes')).toBe(false);
  });

  it('Use this theme saves, then activates, in order', async () => {
    const { calls, onDone } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Use this theme' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const writes = calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
    expect(writes).toEqual(['POST /api/themes', 'PUT /api/theme']);
    expect(calls.find((c) => c.path === '/api/theme' && c.method === 'PUT')!.body).toEqual({ id: 'mine' });
  });

  it('shows a server error and stays open', async () => {
    const { onDone } = setup(null, { 'POST /api/themes': { __status: 409, body: { code: 'too_many_themes', error: 'x' } } });
    await userEvent.click(screen.getByRole('button', { name: 'Save theme' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You have 20 themes');
    expect(onDone).not.toHaveBeenCalled();
  });
});
