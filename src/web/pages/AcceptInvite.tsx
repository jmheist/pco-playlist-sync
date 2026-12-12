import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, friendlyError } from '../api';
import { Brand } from '../components/Brand';
import { Footer } from '../components/Footer';
import { PasswordFields, passwordProblem } from '../components/PasswordFields';

export function AcceptInvite() {
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const invite = useQuery({ queryKey: ['invite', token], queryFn: () => api.checkInvite(token) });
  const accept = useMutation({
    mutationFn: () => api.acceptInvite(token, email.trim(), password),
    onSuccess: (user) => {
      qc.setQueryData(['me'], user);
      navigate('/', { replace: true });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const p = passwordProblem(password, confirm);
    setProblem(p);
    if (!p) accept.mutate();
  };

  let body;
  if (invite.isPending) body = <p className="muted">Checking the invite…</p>;
  else if (invite.isError)
    body = (
      <p className="error" role="alert">
        {friendlyError(invite.error)}
      </p>
    );
  else if (!invite.data.valid)
    body = (
      <>
        <p>This invite link has expired or was already used. Ask an admin to send you a new one.</p>
        <p>
          Already have an account? <Link to="/login">Sign in</Link>
        </p>
      </>
    );
  else
    body = (
      <form onSubmit={submit} noValidate>
        <p>You’ve been invited to help look after the worship playlists. Create your account to get started.</p>
        <div className="field">
          <label htmlFor="invite-email">Email</label>
          <input id="invite-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <PasswordFields password={password} confirm={confirm} onPassword={setPassword} onConfirm={setConfirm} />
        {(problem || accept.isError) && (
          <p className="error" role="alert">
            {problem ?? friendlyError(accept.error)}
          </p>
        )}
        <div className="actions">
          <button type="submit" className="primary" disabled={accept.isPending || !email.trim()}>
            {accept.isPending ? 'Creating…' : 'Create account'}
          </button>
        </div>
      </form>
    );

  return (
    <div className="auth-page">
      <div className="auth">
        <div className="auth-card">
          <Brand on="page" as="kicker" />
          <h1>Join as an admin</h1>
          {body}
        </div>
      </div>
      <Footer />
    </div>
  );
}
