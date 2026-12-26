import type { BallRecord, InningsSummaryRecord } from '../types';

interface BallFeedProps {
  balls: BallRecord[];
  summaries: InningsSummaryRecord[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

function outcomeBadge(ball: BallRecord): { text: string; className: string } {
  if (ball.isWicket) return { text: 'W', className: 'badge-wicket' };
  if (ball.extrasType === 'wide') return { text: 'WD', className: 'badge-extra' };
  if (ball.extrasType === 'noball') return { text: 'NB', className: 'badge-extra' };
  if (ball.runsOffBat === 6) return { text: '6', className: 'badge-six' };
  if (ball.runsOffBat === 4) return { text: '4', className: 'badge-four' };
  return { text: String(ball.totalRuns), className: 'badge-normal' };
}

export function BallFeed({ balls, summaries, loading, error, onRetry }: BallFeedProps) {
  if (loading) {
    return (
      <div className="panel-body">
        <div className="skeleton skeleton-row" />
        <div className="skeleton skeleton-row" />
        <div className="skeleton skeleton-row" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="state-box state-error" role="alert">
        <p>{error}</p>
        <button type="button" className="btn btn-secondary" onClick={onRetry}>
          Retry
        </button>
      </div>
    );
  }

  if (balls.length === 0) {
    return (
      <div className="state-box">
        <p>No deliveries recorded yet. Live balls will stream here automatically.</p>
      </div>
    );
  }

  const ordered = [...balls].sort((a, b) => b.seq - a.seq);
  const latestSummary = summaries[0] ?? null;

  return (
    <div className="panel-stack">
      {latestSummary && (
        <aside className="innings-summary-card" aria-label="AI innings summary">
          <div className="summary-head">
            <span className="pill">AI Innings {latestSummary.innings} Summary</span>
            <span className="muted">
              {latestSummary.battingTeam} {latestSummary.runs}/{latestSummary.wickets} ({latestSummary.overs} ov)
            </span>
          </div>
          <p className="summary-lead">{latestSummary.summary}</p>
          <ul className="summary-highlights">
            {latestSummary.highlights.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </aside>
      )}

      <ul className="ball-feed-list" aria-label="Ball by ball commentary">
        {ordered.map((ball) => {
          const badge = outcomeBadge(ball);
          const overLabel = `${ball.over - 1}.${ball.ballInOver}`;
          return (
            <li key={ball.seq} className="ball-item">
              <div className="ball-item-meta">
                <span className="over-pill">{overLabel}</span>
                <span className={`outcome-badge ${badge.className}`}>{badge.text}</span>
                <span className="seq-pill">#{ball.seq}</span>
              </div>
              <div className="ball-item-content">
                <div className="ball-actors">
                  <strong>{ball.bowler}</strong> to <strong>{ball.batter}</strong>
                  {ball.extrasType ? ` (${ball.extrasType})` : ''}
                </div>
                <p className="ball-commentary">
                  {ball.commentary ?? (
                    <span className="muted italic">Generating AI commentary…</span>
                  )}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
