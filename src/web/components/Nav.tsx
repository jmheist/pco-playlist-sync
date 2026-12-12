import { useQuery } from '@tanstack/react-query';
import { NavLink } from 'react-router';
import { api } from '../api';

export const REVIEW_POLL_MS = 60_000;

const LINKS = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/review', label: 'Needs review' },
  { to: '/playlists', label: 'Playlists' },
  { to: '/logs', label: 'Logs' },
  { to: '/users', label: 'Users' },
  { to: '/settings', label: 'Settings' },
];

export function Nav() {
  const review = useQuery({ queryKey: ['review-count'], queryFn: api.reviewCount, refetchInterval: REVIEW_POLL_MS });
  const count = review.data?.count ?? 0;
  return (
    <nav className="nav" aria-label="Main">
      <ul>
        {LINKS.map((l) => (
          <li key={l.to}>
            <NavLink to={l.to} end={l.end}>
              {l.label}
              {l.to === '/review' && count > 0 && (
                <span className="badge">
                  {count}
                  <span className="visually-hidden"> {count === 1 ? 'song' : 'songs'}</span>
                </span>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
