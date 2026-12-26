import type { BallRecord, MatchSummary, User } from '../types';

interface ScoreboardProps {
  match: MatchSummary | null;
  balls: BallRecord[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  user: User | null;
  onSimulate: () => void;
  simulating: boolean;
}

function ballChipLabel(ball: BallRecord): { label: string; tone: string } {
  if (ball.isWicket) return { label: 'W', tone: 'chip-wicket' };
  if (ball.extrasType === 'wide') return { label: `Wd+${ball.extrasRuns}`, tone: 'chip-extra' };
  if (ball.extrasType === 'noball') return { label: `Nb+${ball.totalRuns}`, tone: 'chip-extra' };
  if (ball.runsOffBat === 6) return { label: '6', tone: 'chip-six' };
  if (ball.runsOffBat === 4) return { label: '4', tone: 'chip-four' };
  return { label: String(ball.totalRuns), tone: 'chip-run' };
}

export function Scoreboard({
  match,
  balls,
  loading,
  error,
  onRetry,
  user,
  onSimulate,
  simulating,
}: ScoreboardProps) {
  if (loading) {
    return (
      <section className="card scoreboard-card" aria-label="Live scoreboard">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-score" />
        <div className="skeleton skeleton-row" />
      </section>
    );
  }

  if (error) {
    return (
      <section className="card scoreboard-card" aria-label="Live scoreboard">
        <div className="state-box state-error" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn-secondary" onClick={onRetry}>
            Retry
          </button>
        </div>
      </section>
    );
  }

  if (!match) {
    return (
      <section className="card scoreboard-card" aria-label="Live scoreboard">
        <div className="state-box">
          <p>No active match found.</p>
        </div>
      </section>
    );
  }

  const activeInnings =
    match.innings.find((i) => i.innings === match.currentInnings) ?? match.innings[0];
  const firstInnings = match.innings[0];
  const recentBalls = balls
    .filter((b) => b.cycle === match.currentCycle && b.innings === match.currentInnings)
    .slice(-10);

  const liveAnnouncement = `${activeInnings.battingTeam} ${activeInnings.runs} for ${activeInnings.wickets} in ${activeInnings.overs} overs, run rate ${activeInnings.runRate}`;

  return (
    <section className="card scoreboard-card" aria-label="Live scoreboard">
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      <div className="score-top-row">
        <div>
          <span className="eyebrow">
            Match #{match.id.toUpperCase()} · Cycle {match.currentCycle} · Innings {match.currentInnings}/{2}
          </span>
          <h2 className="match-title">
            {match.teamA} <span className="vs">vs</span> {match.teamB}
          </h2>
        </div>

        {user?.role === 'admin' && (
          <button
            type="button"
            className="btn btn-accent"
            onClick={onSimulate}
            disabled={simulating}
          >
            {simulating ? 'Bowling…' : '+ Simulate Ball'}
          </button>
        )}
      </div>

      <div className="score-hero">
        <div className="score-main">
          <span className="batting-team">{activeInnings.battingTeam}</span>
          <div className="score-digits">
            <span className="runs-wickets">
              {activeInnings.runs}/{activeInnings.wickets}
            </span>
            <span className="overs-tag">
              ({activeInnings.overs} / {match.oversPerInnings} ov)
            </span>
          </div>
        </div>

        <div className="score-metrics">
          <div className="metric">
            <span className="metric-label">CRR</span>
            <span className="metric-value">{activeInnings.runRate.toFixed(2)}</span>
          </div>
          {match.target !== null && (
            <div className="metric">
              <span className="metric-label">Target</span>
              <span className="metric-value">{match.target}</span>
            </div>
          )}
          <div className="metric">
            <span className="metric-label">4s / 6s</span>
            <span className="metric-value">
              {activeInnings.fours} / {activeInnings.sixes}
            </span>
          </div>
        </div>
      </div>

      {match.currentInnings === 2 && firstInnings && (
        <p className="chase-note">
          {firstInnings.battingTeam} posted {firstInnings.runs}/{firstInnings.wickets} ({firstInnings.overs} ov) · Need{' '}
          {Math.max(0, (match.target ?? 0) - activeInnings.runs)} more runs
        </p>
      )}

      <div className="recent-ribbon" aria-label="Recent deliveries">
        <span className="ribbon-label">This spell:</span>
        {recentBalls.length === 0 ? (
          <span className="muted">Waiting for first ball…</span>
        ) : (
          <div className="chips-row">
            {recentBalls.map((b) => {
              const { label, tone } = ballChipLabel(b);
              return (
                <span key={b.seq} className={`ball-chip ${tone}`} title={`Seq #${b.seq}`}>
                  {label}
                </span>
              );
            })}
          </div>
        )}
      </div>

      {activeInnings.batters.length > 0 && (
        <div className="mini-tables">
          <div className="mini-table-wrap">
            <h3>Batters</h3>
            <table className="stats-table">
              <thead>
                <tr>
                  <th scope="col">Batter</th>
                  <th scope="col">R</th>
                  <th scope="col">B</th>
                  <th scope="col">4s/6s</th>
                  <th scope="col">SR</th>
                </tr>
              </thead>
              <tbody>
                {activeInnings.batters.slice(-4).map((b) => (
                  <tr key={b.name}>
                    <td>
                      {b.name} {b.out ? <span className="out-tag">({b.dismissal})</span> : '*'}
                    </td>
                    <td>{b.runs}</td>
                    <td>{b.balls}</td>
                    <td>
                      {b.fours}/{b.sixes}
                    </td>
                    <td>{b.strikeRate}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mini-table-wrap">
            <h3>Bowlers</h3>
            <table className="stats-table">
              <thead>
                <tr>
                  <th scope="col">Bowler</th>
                  <th scope="col">O</th>
                  <th scope="col">R</th>
                  <th scope="col">W</th>
                  <th scope="col">Econ</th>
                </tr>
              </thead>
              <tbody>
                {activeInnings.bowlers.slice(-3).map((bw) => (
                  <tr key={bw.name}>
                    <td>{bw.name}</td>
                    <td>{bw.overs}</td>
                    <td>{bw.runsConceded}</td>
                    <td>{bw.wickets}</td>
                    <td>{bw.economy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
