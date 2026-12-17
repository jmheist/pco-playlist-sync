import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, type ReactNode } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router';
import { api, ApiError, friendlyError, setUnauthorizedHandler } from './api';
import { Brand } from './components/Brand';
import { Footer } from './components/Footer';
import { Nav } from './components/Nav';
import { PageHeader } from './components/PageHeader';
import { AcceptInvite } from './pages/AcceptInvite';
import { Login } from './pages/Login';
import { Playlists } from './pages/Playlists';
import { PlaylistSongs } from './pages/PlaylistSongs';
import { Review } from './pages/Review';
import { Settings } from './pages/Settings';
import { Setup } from './pages/Setup';

const isPublicPath = (p: string) => p === '/login' || p.startsWith('/invite/');

/** Any 401 from the API (an ended session) sends the visitor to /login, then back. */
function UnauthorizedRedirect() {
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const here = useRef(location);
  here.current = location;
  useEffect(() => {
    setUnauthorizedHandler(() => {
      const { pathname, search } = here.current;
      if (isPublicPath(pathname)) return;
      qc.removeQueries({ queryKey: ['me'] });
      navigate(`/login?next=${encodeURIComponent(pathname + search)}`, { replace: true });
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate, qc]);
  return null;
}

/** Signed-in pages: the owner must exist, setup must be finished, and the visitor signed in. */
function RequireAuth({ children }: { children: ReactNode }) {
  const status = useQuery({ queryKey: ['setup-status'], queryFn: api.setupStatus });
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: status.data?.needsOwner === false });
  if (status.isError) return <FullPageError error={status.error} />;
  if (!status.data) return <Loading />;
  if (status.data.needsOwner) return <Navigate to="/setup" replace />;
  if (me.isError) return me.error instanceof ApiError && me.error.status === 401 ? <Loading /> : <FullPageError error={me.error} />;
  if (!me.data) return <Loading />;
  if (!status.data.setupComplete) return <Navigate to="/setup" replace />;
  return children;
}

function Loading() {
  return <p className="page-loading muted">Loading…</p>;
}

function FullPageError({ error }: { error: unknown }) {
  return (
    <div className="auth">
      <p className="error" role="alert">
        {friendlyError(error)}
      </p>
    </div>
  );
}

function Shell() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const logout = useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      qc.clear();
      navigate('/login', { replace: true });
    },
  });
  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <Link to="/" className="brand">
          <Brand on="topBar" />
        </Link>
        <Nav />
        <div className="account">
          <span className="account-email">{me.data?.email}</span>
          <button type="button" className="link" onClick={() => logout.mutate()} disabled={logout.isPending}>
            Sign out
          </button>
        </div>
      </header>
      <main id="main" className="page" tabIndex={-1}>
        <Outlet />
      </main>
      <Footer />
    </div>
  );
}

/** Logs used to be its own page: `/logs?tab=audit` still opens the audit log, now a tab of Settings. */
function OldLogsAddress() {
  const tab = new URLSearchParams(useLocation().search).get('tab');
  return <Navigate to={tab === 'audit' ? '/settings?tab=logs&log=audit' : '/settings?tab=logs'} replace />;
}

/** The playlists used to have their own page: `/playlists#mapping-<id>` still lands on that card. */
function OldPlaylistsAddress() {
  const { hash } = useLocation();
  return <Navigate to={`/${hash}`} replace />;
}

function NotFound() {
  return (
    <>
      <PageHeader kicker="Not found" title="Page not found" />
      <p>
        There’s nothing at this address. <Link to="/">Go to your playlists</Link>
      </p>
    </>
  );
}

export function App() {
  return (
    <>
      <UnauthorizedRedirect />
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/invite/:token" element={<AcceptInvite />} />
        <Route path="/setup" element={<Setup />} />
        <Route
          element={
            <RequireAuth>
              <Shell />
            </RequireAuth>
          }
        >
          <Route index element={<Playlists />} />
          <Route path="review" element={<Review />} />
          <Route path="playlists" element={<OldPlaylistsAddress />} />
          <Route path="playlists/:id/songs" element={<PlaylistSongs />} />
          <Route path="logs" element={<OldLogsAddress />} />
          <Route path="users" element={<Navigate to="/settings?tab=people" replace />} />
          <Route path="settings" element={<Settings />} />
          <Route path="settings/appearance" element={<Navigate to="/settings?tab=appearance" replace />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </>
  );
}
