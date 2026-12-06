import { useAuth } from '../auth';
import { Card, fmtDateTime } from '../components/ui';

export function HomePage() {
  const { me } = useAuth();
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Welcome, {me?.user.fullName}</h1>
        <p className="text-sm text-muted">Logged in since {fmtDateTime(me?.session.loginAt)}</p>
      </div>
      <Card title="Dashboard">
        <p className="text-sm text-muted">
          Headline figures, charts, recent activity, who's online and open flags will appear here as
          the next phases are built (records in Phase 3, collaboration in Phase 4, reports in Phase
          5).
        </p>
      </Card>
    </div>
  );
}
