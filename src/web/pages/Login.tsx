import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, friendlyError } from '../api';
import { Brand } from '../components/Brand';
import { Footer } from '../components/Footer';

/** Only same-app paths, never another origin ("//host") or back to /login. */
export function safeNext(next: string | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\') || next.startsWith('/login')) return '/';
  return next;
}

export function Login() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const status = useQuery({ queryKey: ['setup-status'], queryFn: api.setupStatus });
  const login = useMutation({
    mutationFn: () => api.login(email.trim(), password),
    onSuccess: (user) => {
      qc.setQueryData(['me'], user);
      navigate(safeNext(params.get('next')), { replace: true });
    },
  });

  if (status.data?.needsOwner) return <Navigate to="/setup" replace />;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate();
  };

  return (
    <div className="auth-page">
      <div className="auth">
        <form className="auth-card" onSubmit={submit} noValidate>
          <Brand on="page" as="kicker" />
          <h1>Sign in</h1>
          <div className="field">
            <label htmlFor="login-email">Email</label>
            <input id="login-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {login.isError && (
            <p className="error" role="alert">
              {friendlyError(login.error)}
            </p>
          )}
          <div className="actions">
            <button type="submit" className="primary" disabled={login.isPending || !email.trim() || !password}>
              {login.isPending ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
          <p className="muted small">Forgot your password? Ask the owner to reset it from Settings, on the People tab.</p>
        </form>
      </div>
      <Footer />
    </div>
  );
}
