import { pool } from '../db/pool.js';

export type ExtrasType = 'wide' | 'noball' | 'bye' | 'legbye' | null;

export interface BallRecord {
  seq: number;
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  batter: string;
  bowler: string;
  runsOffBat: number;
  extrasType: ExtrasType;
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  wicketType: string | null;
  isLegal: boolean;
  commentary: string | null;
  createdAt: string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: string | null;
  strikeRate: number;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  economy: number;
}

export interface InningsSummary {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  fours: number;
  sixes: number;
  extrasTotal: number;
  extrasBreakdown: {
    wide: number;
    noball: number;
    bye: number;
    legbye: number;
  };
  batters: BatterStats[];
  bowlers: BowlerStats[];
  lastWicket: { batter: string; wicketType: string | null; over: string } | null;
}

export interface MatchRow {
  id: string;
  team_a: string;
  team_b: string;
  status: 'live' | 'upcoming' | 'completed';
  current_innings: number;
  current_cycle: number;
  overs_per_innings: number;
}

export interface MatchSummary {
  id: string;
  teamA: string;
  teamB: string;
  status: 'live' | 'upcoming' | 'completed';
  currentInnings: number;
  currentCycle: number;
  oversPerInnings: number;
  currentOver: number;
  openPredictionTarget: { innings: number; over: number };
  latestSeq: number;
  target: number | null;
  innings: InningsSummary[];
  topScorer: { name: string; runs: number; balls: number; innings: number } | null;
  topBowler: { name: string; wickets: number; runsConceded: number; overs: string; innings: number } | null;
}

export function isLegalDelivery(extrasType: ExtrasType): boolean {
  return extrasType !== 'wide' && extrasType !== 'noball';
}

export function formatOvers(legalBalls: number): string {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

export function calculateRunRate(totalRuns: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number((totalRuns / (legalBalls / 6)).toFixed(2));
}

export function mapBallRow(row: Record<string, unknown>): BallRecord {
  const runsOffBat = Number(row.runs_off_bat ?? 0);
  const extrasRuns = Number(row.extras_runs ?? 0);
  return {
    seq: Number(row.seq),
    matchId: String(row.match_id),
    cycle: Number(row.cycle ?? 1),
    innings: Number(row.innings),
    over: Number(row.over_num),
    ballInOver: Number(row.ball_in_over),
    batter: String(row.batter),
    bowler: String(row.bowler),
    runsOffBat,
    extrasType: (row.extras_type as ExtrasType) ?? null,
    extrasRuns,
    totalRuns: runsOffBat + extrasRuns,
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type ? String(row.wicket_type) : null,
    isLegal: Boolean(row.is_legal),
    commentary: row.commentary ? String(row.commentary) : null,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at ?? new Date().toISOString()),
  };
}

export function computeInningsSummary(
  innings: number,
  battingTeam: string,
  bowlingTeam: string,
  balls: BallRecord[]
): InningsSummary {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let fours = 0;
  let sixes = 0;
  let extrasTotal = 0;
  const extrasBreakdown = { wide: 0, noball: 0, bye: 0, legbye: 0 };

  const batterMap = new Map<string, BatterStats>();
  const bowlerMap = new Map<string, BowlerStats>();
  let lastWicket: { batter: string; wicketType: string | null; over: string } | null = null;

  for (const ball of balls) {
    runs += ball.runsOffBat + ball.extrasRuns;
    extrasTotal += ball.extrasRuns;
    if (ball.extrasType && ball.extrasType in extrasBreakdown) {
      extrasBreakdown[ball.extrasType] += ball.extrasRuns;
    }
    if (ball.isLegal) {
      legalBalls += 1;
    }
    if (ball.runsOffBat === 4) fours += 1;
    if (ball.runsOffBat === 6) sixes += 1;

    // Batter stats (wides do not count as balls faced by batter; no-balls do)
    let batter = batterMap.get(ball.batter);
    if (!batter) {
      batter = {
        name: ball.batter,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: null,
        strikeRate: 0,
      };
      batterMap.set(ball.batter, batter);
    }
    batter.runs += ball.runsOffBat;
    if (ball.extrasType !== 'wide') {
      batter.balls += 1;
    }
    if (ball.runsOffBat === 4) batter.fours += 1;
    if (ball.runsOffBat === 6) batter.sixes += 1;
    batter.strikeRate = batter.balls > 0 ? Number(((batter.runs / batter.balls) * 100).toFixed(1)) : 0;

    // Bowler stats (byes and leg-byes are not charged against bowler)
    let bowler = bowlerMap.get(ball.bowler);
    if (!bowler) {
      bowler = {
        name: ball.bowler,
        legalBalls: 0,
        overs: '0.0',
        runsConceded: 0,
        wickets: 0,
        economy: 0,
      };
      bowlerMap.set(ball.bowler, bowler);
    }
    if (ball.isLegal) {
      bowler.legalBalls += 1;
    }
    const bowlerExtras =
      ball.extrasType === 'wide' || ball.extrasType === 'noball' ? ball.extrasRuns : 0;
    bowler.runsConceded += ball.runsOffBat + bowlerExtras;
    bowler.overs = formatOvers(bowler.legalBalls);
    bowler.economy = calculateRunRate(bowler.runsConceded, bowler.legalBalls);

    if (ball.isWicket) {
      wickets += 1;
      batter.out = true;
      batter.dismissal = ball.wicketType ?? 'out';
      if (ball.wicketType !== 'run out') {
        bowler.wickets += 1;
      }
      lastWicket = {
        batter: ball.batter,
        wicketType: ball.wicketType,
        over: formatOvers(legalBalls),
      };
    }
  }

  return {
    innings,
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(runs, legalBalls),
    fours,
    sixes,
    extrasTotal,
    extrasBreakdown,
    batters: Array.from(batterMap.values()),
    bowlers: Array.from(bowlerMap.values()),
    lastWicket,
  };
}

export function buildMatchSummary(match: MatchRow, cycleBalls: BallRecord[]): MatchSummary {
  const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
  const inn2Balls = cycleBalls.filter((b) => b.innings === 2);

  const innings: InningsSummary[] = [
    computeInningsSummary(1, match.team_a, match.team_b, inn1Balls),
  ];
  if (match.current_innings >= 2 || inn2Balls.length > 0) {
    innings.push(computeInningsSummary(2, match.team_b, match.team_a, inn2Balls));
  }

  const activeBalls = match.current_innings === 2 ? inn2Balls : inn1Balls;
  const activeSummary = innings.find((i) => i.innings === match.current_innings) ?? innings[0];
  const completedOversInCurrent = Math.floor(activeSummary.legalBalls / 6);
  const currentOver = Math.min(match.overs_per_innings, completedOversInCurrent + 1);
  const hasCurrentOverStarted = activeBalls.some((b) => b.over === currentOver);

  let openTarget = { innings: match.current_innings, over: currentOver };
  if (hasCurrentOverStarted) {
    if (currentOver < match.overs_per_innings) {
      openTarget = { innings: match.current_innings, over: currentOver + 1 };
    } else if (match.current_innings === 1) {
      openTarget = { innings: 2, over: 1 };
    } else {
      openTarget = { innings: 1, over: 1 };
    }
  }

  let topScorer: MatchSummary['topScorer'] = null;
  let topBowler: MatchSummary['topBowler'] = null;

  for (const inn of innings) {
    for (const b of inn.batters) {
      if (!topScorer || b.runs > topScorer.runs || (b.runs === topScorer.runs && b.balls < topScorer.balls)) {
        topScorer = { name: b.name, runs: b.runs, balls: b.balls, innings: inn.innings };
      }
    }
    for (const bw of inn.bowlers) {
      if (
        !topBowler ||
        bw.wickets > topBowler.wickets ||
        (bw.wickets === topBowler.wickets && bw.runsConceded < topBowler.runsConceded)
      ) {
        topBowler = {
          name: bw.name,
          wickets: bw.wickets,
          runsConceded: bw.runsConceded,
          overs: bw.overs,
          innings: inn.innings,
        };
      }
    }
  }

  const latestSeq = cycleBalls.length > 0 ? cycleBalls[cycleBalls.length - 1].seq : 0;
  const target = match.current_innings >= 2 ? innings[0].runs + 1 : null;

  return {
    id: match.id,
    teamA: match.team_a,
    teamB: match.team_b,
    status: match.status,
    currentInnings: match.current_innings,
    currentCycle: match.current_cycle,
    oversPerInnings: match.overs_per_innings,
    currentOver,
    openPredictionTarget: openTarget,
    latestSeq,
    target,
    innings,
    topScorer,
    topBowler,
  };
}

export async function getMatchRow(matchId: string): Promise<MatchRow | null> {
  const res = await pool.query('SELECT * FROM matches WHERE id = $1', [matchId]);
  if (res.rows.length === 0) return null;
  return res.rows[0] as MatchRow;
}

export async function getMatchSummary(matchId: string): Promise<MatchSummary | null> {
  const match = await getMatchRow(matchId);
  if (!match) return null;

  const ballsRes = await pool.query(
    `SELECT * FROM balls
     WHERE match_id = $1 AND cycle = $2
     ORDER BY seq ASC`,
    [match.id, match.current_cycle]
  );

  const cycleBalls = ballsRes.rows.map((r) => mapBallRow(r));
  const summary = buildMatchSummary(match, cycleBalls);
  // Ensure latestSeq reflects global max seq for this match even if current cycle just started
  if (summary.latestSeq === 0) {
    const seqRes = await pool.query(
      'SELECT COALESCE(MAX(seq), 0) AS max_seq FROM balls WHERE match_id = $1',
      [match.id]
    );
    summary.latestSeq = Number(seqRes.rows[0].max_seq ?? 0);
  }
  return summary;
}

export async function listMatchesWithSummaries(): Promise<MatchSummary[]> {
  const res = await pool.query('SELECT * FROM matches ORDER BY created_at ASC');
  const summaries: MatchSummary[] = [];
  for (const row of res.rows) {
    const match = row as MatchRow;
    const ballsRes = await pool.query(
      `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
      [match.id, match.current_cycle]
    );
    const summary = buildMatchSummary(match, ballsRes.rows.map((r) => mapBallRow(r)));
    if (summary.latestSeq === 0) {
      const seqRes = await pool.query(
        'SELECT COALESCE(MAX(seq), 0) AS max_seq FROM balls WHERE match_id = $1',
        [match.id]
      );
      summary.latestSeq = Number(seqRes.rows[0].max_seq ?? 0);
    }
    summaries.push(summary);
  }
  return summaries;
}
