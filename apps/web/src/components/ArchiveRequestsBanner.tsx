import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { errMsg, useArchiveRequests } from '../data';
import { Alert, Button } from './ui';

/**
 * Archiving a field that holds data needs every active member's approval (Decision 18).
 * Pending requests show to everyone until decided.
 */
export function ArchiveRequestsBanner() {
  const { data = [] } = useArchiveRequests();
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  if (!data.length) return null;

  async function vote(id: string, approve: boolean) {
    setErr(null);
    try {
      await api(`/api/archive-requests/${id}/vote`, { method: 'POST', body: { approve } });
    } catch (e) {
      setErr(errMsg(e));
    }
    void qc.invalidateQueries({ queryKey: ['archive-requests'] });
    void qc.invalidateQueries({ queryKey: ['service'] });
  }

  return (
    <div className="space-y-2 px-6 pt-3">
      {data.map((r) => (
        <div
          key={r.id}
          className="flex items-center gap-4 rounded-lg border border-warn/40 bg-warn/10 px-4 py-2 text-sm"
        >
          <div className="flex-1">
            <b>{r.requestedBy}</b> wants to archive the field <b>“{r.fieldLabel}”</b> (
            {r.serviceName} › {r.processName}), which holds data.
            {r.reason && (
              <>
                {' '}
                Reason: <i>{r.reason}</i>.
              </>
            )}
            <div className="text-xs text-muted">
              {r.votes
                .map(
                  (v) =>
                    `${v.userName}: ${v.approve === null ? 'waiting' : v.approve ? 'approved' : 'rejected'}`,
                )
                .join(' · ')}
            </div>
          </div>
          {r.myVote === null ? (
            <>
              <Button onClick={() => void vote(r.id, true)}>Approve</Button>
              <Button variant="secondary" onClick={() => void vote(r.id, false)}>
                Reject
              </Button>
            </>
          ) : (
            <span className="text-xs text-muted">
              You {r.myVote ? 'approved' : 'rejected'}. Waiting for the others.
            </span>
          )}
        </div>
      ))}
      {err && <Alert tone="danger">{err}</Alert>}
    </div>
  );
}
