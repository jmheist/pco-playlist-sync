import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api';

/** The one-time notice about anonymous usage counts, shown at the top of Settings until an admin answers it. */
export function ReportingNotice() {
  const qc = useQueryClient();
  const reporting = useQuery({ queryKey: ['reporting'], queryFn: api.reporting });
  const save = useMutation({
    mutationFn: api.setReporting,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reporting'] }),
  });
  if (!reporting.data || reporting.data.forcedOff || reporting.data.noticeSeen) return null;
  return (
    <div className="banner banner-note">
      <p>
        This version sends anonymous usage counts once a day to help improve the app. No names, songs or plans are sent.{' '}
        <Link to="/settings?tab=backups#usage-reporting">What’s sent?</Link>
      </p>
      <span className="actions">
        <button type="button" className="secondary" disabled={save.isPending} onClick={() => save.mutate({ noticeSeen: true })}>
          OK
        </button>
        <button type="button" className="secondary" disabled={save.isPending} onClick={() => save.mutate({ enabled: false, noticeSeen: true })}>
          Turn off
        </button>
      </span>
    </div>
  );
}
