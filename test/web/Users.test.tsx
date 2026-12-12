import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Users } from '../../src/web/pages/Users';
import { admin, owner } from './fixtures';
import { mockApi, renderWithProviders } from './helpers';

const users = [
  { ...owner, createdAt: '2026-12-01T10:00:00.000Z', lastLoginAt: '2026-12-09T10:00:00.000Z' },
  { ...admin, createdAt: '2026-12-02T10:00:00.000Z', lastLoginAt: null },
  { id: 'u3', email: 'drums@example.org', role: 'admin', createdAt: '2026-12-03T10:00:00.000Z', lastLoginAt: null },
];

const OWNER_ONLY = [/^Remove/, /^Make owner/, /^Reset password/];

describe('Users', () => {
  it('hides owner-only actions from admins', async () => {
    mockApi({ 'GET /api/auth/me': admin, 'GET /api/users': users });
    renderWithProviders(<Users />, { route: '/users' });
    expect(await screen.findByText('drums@example.org')).toBeInTheDocument();
    for (const name of OWNER_ONLY) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    // Admins can still invite.
    expect(screen.getByRole('button', { name: 'Create invite link' })).toBeInTheDocument();
  });

  it('shows owner-only actions to the owner, never on the owner’s own row', async () => {
    mockApi({ 'GET /api/auth/me': owner, 'GET /api/users': users });
    renderWithProviders(<Users />, { route: '/users' });
    const ownerRow = (await screen.findByText('lead@example.org')).closest('tr')!;
    expect(within(ownerRow).queryAllByRole('button')).toHaveLength(0);
    const adminRow = screen.getByText('keys@example.org').closest('tr')!;
    for (const name of OWNER_ONLY) expect(within(adminRow).getByRole('button', { name })).toBeInTheDocument();
  });

  it('removes an admin after confirmation', async () => {
    const calls = mockApi({ 'GET /api/auth/me': owner, 'GET /api/users': users, 'DELETE /api/users/u2': { __status: 204, body: undefined } });
    renderWithProviders(<Users />, { route: '/users' });
    const row = (await screen.findByText('keys@example.org')).closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: /^Remove/ }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await userEvent.click(within(row).getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/users/u2')).toBe(true));
  });

  it('shows a temporary password once after a reset', async () => {
    mockApi({ 'GET /api/auth/me': owner, 'GET /api/users': users, 'POST /api/users/u2/reset-password': { tempPassword: 'temp-pass-123456' } });
    renderWithProviders(<Users />, { route: '/users' });
    const row = (await screen.findByText('keys@example.org')).closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: /^Reset password/ }));
    await userEvent.click(within(row).getByRole('button', { name: 'Yes, reset' }));
    expect(await screen.findByText('temp-pass-123456')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('temp-pass-123456')).not.toBeInTheDocument();
  });

  it('creates an invite and shows a copyable link', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    mockApi({
      'GET /api/auth/me': admin,
      'GET /api/users': users,
      'POST /api/users/invites': { __status: 201, body: { url: 'http://app.local:8888/invite/tok', expiresAt: '2026-12-16T12:00:00.000Z' } },
    });
    renderWithProviders(<Users />, { route: '/users' });
    await userEvent.click(await screen.findByRole('button', { name: 'Create invite link' }));
    expect(await screen.findByText('http://app.local:8888/invite/tok')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('http://app.local:8888/invite/tok');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });
});
