import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, friendlyError, type UserRow } from '../api';
import { PageHeader } from '../components/PageHeader';
import { ConfirmAction } from '../components/ConfirmAction';
import { CopyText } from '../components/CopyText';
import { formatDate, formatDateTime } from '../format';

function Invite() {
  const create = useMutation({ mutationFn: api.createInvite });
  return (
    <section className="panel" aria-labelledby="invite-h">
      <h2 id="invite-h">Invite someone</h2>
      <p className="muted">
        The link makes a new admin account. Send it however you like (text, email). It works once and expires after 7 days.
      </p>
      <div className="actions">
        <button type="button" className="primary" onClick={() => create.mutate()} disabled={create.isPending}>
          {create.isPending ? 'Creating…' : 'Create invite link'}
        </button>
      </div>
      {create.isError && (
        <p className="error" role="alert">
          {friendlyError(create.error)}
        </p>
      )}
      {create.data && (
        <div className="reveal">
          <p>
            <CopyText text={create.data.url} />
          </p>
          <p className="muted small">Expires {formatDateTime(create.data.expiresAt)}.</p>
        </div>
      )}
    </section>
  );
}

function UserActions({ user, onMessage }: { user: UserRow; onMessage: (m: { text: string; error?: boolean }) => void }) {
  const qc = useQueryClient();
  const [temp, setTemp] = useState<string | null>(null);
  const done = () => void qc.invalidateQueries({ queryKey: ['users'] });
  const onError = (e: unknown) => onMessage({ text: friendlyError(e), error: true });
  const remove = useMutation({
    mutationFn: () => api.removeUser(user.id),
    onSuccess: () => {
      onMessage({ text: `${user.email} was removed.` });
      done();
    },
    onError,
  });
  const transfer = useMutation({
    mutationFn: () => api.transferOwnership(user.id),
    onSuccess: () => {
      onMessage({ text: `${user.email} is now the owner. You are an admin.` });
      void qc.invalidateQueries({ queryKey: ['me'] });
      done();
    },
    onError,
  });
  const reset = useMutation({
    mutationFn: () => api.resetPassword(user.id),
    onSuccess: (r) => setTemp(r.tempPassword),
    onError,
  });

  if (temp) {
    return (
      <div className="reveal">
        <p className="small">
          Temporary password for {user.email}. It is shown only once; pass it on privately. They can change it in Settings → Change password after signing in.
        </p>
        <CopyText text={temp} />
        <div className="actions">
          <button type="button" className="secondary" onClick={() => setTemp(null)}>
            Done
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="row-actions">
      <ConfirmAction
        label="Reset password"
        ariaLabel={`Reset password for ${user.email}`}
        question="Sign them out and make a temporary password?"
        confirmLabel="Yes, reset"
        onConfirm={() => reset.mutate()}
        busy={reset.isPending}
      />
      <ConfirmAction
        label="Make owner"
        ariaLabel={`Make owner: ${user.email}`}
        question="Hand ownership over? You become an admin."
        confirmLabel="Yes, make owner"
        onConfirm={() => transfer.mutate()}
        busy={transfer.isPending}
      />
      <ConfirmAction
        label="Remove"
        ariaLabel={`Remove ${user.email}`}
        question="Remove this admin?"
        confirmLabel="Yes, remove"
        onConfirm={() => remove.mutate()}
        busy={remove.isPending}
        danger
      />
    </div>
  );
}

export function Users() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const users = useQuery({ queryKey: ['users'], queryFn: api.users });
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const isOwner = me.data?.role === 'owner';

  return (
    <>
      <PageHeader
        kicker="Team"
        title="Users"
        lede="Everyone here can manage playlists and settings. Only the owner can remove people, reset passwords or hand over ownership."
      />
      {message && (
        <p className={message.error ? 'error' : 'ok'} role={message.error ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}
      {users.isPending && <p className="muted">Loading…</p>}
      {users.isError && (
        <p className="error" role="alert">
          {friendlyError(users.error)}
        </p>
      )}
      {users.isSuccess && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Added</th>
                <th scope="col">Last sign-in</th>
                {isOwner && (
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {users.data.map((u) => (
                <tr key={u.id}>
                  <td>
                    {u.email}
                    {u.id === me.data?.id && <span className="muted small"> (you)</span>}
                  </td>
                  <td>{u.role === 'owner' ? <span className="tag tag-gold">Owner</span> : 'Admin'}</td>
                  <td>{formatDate(u.createdAt)}</td>
                  <td>{formatDateTime(u.lastLoginAt)}</td>
                  {isOwner && <td>{u.role !== 'owner' && u.id !== me.data?.id && <UserActions user={u} onMessage={setMessage} />}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Invite />
    </>
  );
}
