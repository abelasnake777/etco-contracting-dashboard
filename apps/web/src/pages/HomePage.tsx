import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type {
  ActivityRow,
  FlagRow,
  PresenceRow,
  RecordSummary,
  ReportFilters,
  ReportResult,
} from '@etco/shared';
import { api } from '../api';
import { useAuth } from '../auth';
import { errMsg, LIVE_MS, useServices } from '../data';
import { ChartBlock, PeriodPicker, SummaryTiles } from '../components/report';
import { OnlineList } from '../components/WhosOnline';
import { Alert, Card, fmtDateTime } from '../components/ui';

interface Dashboard {
  result: ReportResult;
  online: PresenceRow[];
  flags: FlagRow[];
  notes: {
    id: string;
    recordId: string;
    recordCode: string;
    recordName: string;
    fieldLabel: string | null;
    body: string;
    authorName: string;
    createdAt: string;
  }[];
  activity: ActivityRow[];
  incomplete: RecordSummary[];
}

/** Home dashboard (Decision 43): figures, charts, activity, who's online, flags/notes, incomplete records. */
export function HomePage() {
  const { me } = useAuth();
  const { data: services = [] } = useServices();
  const [filters, setFilters] = useState<ReportFilters>({});
  const q = useQuery({
    queryKey: ['dashboard', filters],
    queryFn: () =>
      api<Dashboard>('/api/dashboard', { method: 'POST', body: filters, background: true }),
    refetchInterval: LIVE_MS,
    placeholderData: (prev) => prev,
  });
  const d = q.data;
  const order = services.map((s) => s.id);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-primary-strong">
            Welcome, {me?.user.fullName.split(' ')[0]}
          </h1>
          <p className="text-sm text-muted">
            Logistics Contracting Section · WFP Ethiopia{' '}
            {d?.result.periodLabel ? `· ${d.result.periodLabel}` : ''}
          </p>
        </div>
        <PeriodPicker f={filters} onChange={setFilters} />
      </div>
      {q.isError && <Alert tone="danger">{errMsg(q.error)}</Alert>}
      {d && (
        <>
          <SummaryTiles r={d.result} />
          <div className="grid grid-cols-2 gap-6">
            <Card title="Contract value per service area">
              <ChartBlock
                r={d.result}
                dataset="valueByService"
                chart="donut"
                serviceOrder={order}
              />
            </Card>
            <Card title="EOIs and RFQs launched">
              <ChartBlock
                r={d.result}
                dataset="launchesByMonth"
                chart="line"
                serviceOrder={order}
              />
            </Card>
            <Card title="Contractual measures by type">
              <ChartBlock r={d.result} dataset="measuresByType" chart="bar" serviceOrder={order} />
            </Card>
            <Card title="Records per service">
              <ChartBlock
                r={d.result}
                dataset="recordsByService"
                chart="bar"
                serviceOrder={order}
              />
            </Card>
          </div>
          <div className="grid grid-cols-3 gap-6">
            <Card title={`Who's online (${d.online.length})`}>
              <OnlineList rows={d.online} myId={me?.user.id} />
            </Card>
            <Card title={`Open flags (${d.flags.length})`}>
              <ul className="space-y-2 text-sm">
                {d.flags.map((f) => (
                  <li key={f.id}>
                    <Link to={`/records/${f.recordId}`} className="hover:underline">
                      <b>⚑ {f.label}</b> · <span className="font-mono text-xs">{f.recordCode}</span>
                    </Link>
                    {f.fieldLabel && <span className="text-xs text-muted"> · {f.fieldLabel}</span>}
                    <div className="text-xs text-muted">
                      {f.raisedBy} · {fmtDateTime(f.raisedAt)}
                    </div>
                  </li>
                ))}
                {!d.flags.length && <li className="text-muted">No open flags.</li>}
              </ul>
            </Card>
            <Card title="Recent notes">
              <ul className="space-y-2 text-sm">
                {d.notes.map((n) => (
                  <li key={n.id}>
                    <Link to={`/records/${n.recordId}`} className="line-clamp-2 hover:underline">
                      {n.body}
                    </Link>
                    <div className="text-xs text-muted">
                      {n.authorName} · <span className="font-mono">{n.recordCode}</span> ·{' '}
                      {fmtDateTime(n.createdAt)}
                    </div>
                  </li>
                ))}
                {!d.notes.length && <li className="text-muted">No notes yet.</li>}
              </ul>
            </Card>
          </div>
          <div className="grid grid-cols-2 gap-6">
            <Card title="Recent activity">
              <ul className="space-y-1.5 text-sm">
                {d.activity.map((a) => (
                  <li key={a.id} className="flex gap-2">
                    <span className="w-36 shrink-0 text-xs text-muted">{fmtDateTime(a.at)}</span>
                    <span>
                      <b>{a.userName}</b>{' '}
                      {a.link ? (
                        <Link to={a.link} className="hover:underline">
                          {a.summary}
                        </Link>
                      ) : (
                        a.summary
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              <Link
                to="/activity"
                className="mt-3 inline-block text-sm text-primary hover:underline"
              >
                All activity →
              </Link>
            </Card>
            <Card title="Incomplete records">
              <ul className="space-y-1.5 text-sm">
                {d.incomplete.map((r) => (
                  <li key={r.id}>
                    <Link to={`/records/${r.id}`} className="hover:underline">
                      <span className="font-mono text-xs">{r.code}</span> {r.name}
                    </Link>
                    <span className="text-xs text-muted">
                      {' '}
                      · {r.serviceName} · {r.updatedBy ?? '—'}
                    </span>
                  </li>
                ))}
                {!d.incomplete.length && <li className="text-muted">Everything is complete.</li>}
              </ul>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
