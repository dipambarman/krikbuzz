import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { scheduleBallCommentary } from './ai/commentary.js';
import { generateAndBroadcastInningsSummary } from './ai/inningsSummary.js';
import {
  computeInningsSummary,
  getMatchSummary,
  isLegalDelivery,
  mapBallRow,
  type BallRecord,
  type ExtrasType,
  type MatchRow,
  type MatchSummary,
} from './cricket.js';
import { lockPredictionsForOver, scoreOverPredictions } from './predictions.js';
import { matchCache } from './matchCache.js';
import { wsHub } from './wsHub.js';

const TEAM_A_BATTERS = [
  'R. Sharma',
  'S. Gill',
  'V. Kohli',
  'S. Yadav',
  'K. Rahul',
  'H. Pandya',
  'R. Jadeja',
  'A. Patel',
  'K. Yadav',
  'J. Bumrah',
  'M. Siraj',
];

const TEAM_B_BATTERS = [
  'T. Head',
  'M. Marsh',
  'S. Smith',
  'G. Maxwell',
  'M. Stoinis',
  'T. David',
  'J. Inglis',
  'P. Cummins',
  'M. Starc',
  'A. Zampa',
  'J. Hazlewood',
];

const TEAM_A_BOWLERS = ['J. Bumrah', 'M. Siraj', 'H. Pandya', 'A. Patel', 'K. Yadav'];
const TEAM_B_BOWLERS = ['M. Starc', 'J. Hazlewood', 'P. Cummins', 'A. Zampa', 'G. Maxwell'];

interface OutcomeTemplate {
  weight: number;
  runsOffBat: number;
  extrasType: ExtrasType;
  extrasRuns: number;
  isWicket: boolean;
  wicketType: string | null;
}

const OUTCOMES: OutcomeTemplate[] = [
  { weight: 24, runsOffBat: 0, extrasType: null, extrasRuns: 0, isWicket: false, wicketType: null },
  { weight: 30, runsOffBat: 1, extrasType: null, extrasRuns: 0, isWicket: false, wicketType: null },
  { weight: 12, runsOffBat: 2, extrasType: null, extrasRuns: 0, isWicket: false, wicketType: null },
  { weight: 3, runsOffBat: 3, extrasType: null, extrasRuns: 0, isWicket: false, wicketType: null },
  { weight: 14, runsOffBat: 4, extrasType: null, extrasRuns: 0, isWicket: false, wicketType: null },
  { weight: 6, runsOffBat: 6, extrasType: null, extrasRuns: 0, isWicket: false, wicketType: null },
  { weight: 4, runsOffBat: 0, extrasType: 'wide', extrasRuns: 1, isWicket: false, wicketType: null },
  { weight: 2, runsOffBat: 1, extrasType: 'noball', extrasRuns: 1, isWicket: false, wicketType: null },
  { weight: 2, runsOffBat: 0, extrasType: 'legbye', extrasRuns: 1, isWicket: false, wicketType: null },
  { weight: 3, runsOffBat: 0, extrasType: null, extrasRuns: 0, isWicket: true, wicketType: 'caught' },
];

const TOTAL_WEIGHT = OUTCOMES.reduce((sum, o) => sum + o.weight, 0);

function pickOutcome(): OutcomeTemplate {
  let r = Math.random() * TOTAL_WEIGHT;
  for (const outcome of OUTCOMES) {
    r -= outcome.weight;
    if (r <= 0) return outcome;
  }
  return OUTCOMES[1];
}

const matchLocks = new Map<string, Promise<unknown>>();

function withMatchLock<T>(matchId: string, fn: () => Promise<T>): Promise<T> {
  const prev = matchLocks.get(matchId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  matchLocks.set(matchId, next);
  return next;
}

async function pruneOldDemoBalls(matchId: string): Promise<void> {
  try {
    await pool.query(
      `DELETE FROM balls
       WHERE match_id = $1
         AND seq < (
           SELECT COALESCE(MIN(seq), 0)
           FROM (
             SELECT seq FROM balls
             WHERE match_id = $1
             ORDER BY seq DESC
             LIMIT $2
           ) AS recent
         )`,
      [matchId, env.demoRetentionBalls]
    );
  } catch (err) {
    console.error('Demo ball pruning failed:', err);
  }
}

export async function emitNextBall(
  matchId: string
): Promise<{ ball: BallRecord; summary: MatchSummary } | null> {
  return withMatchLock(matchId, async () => {
    const stateRes = await pool.query(
      `SELECT
         m.*,
         COALESCE(SUM(CASE WHEN b.cycle = m.current_cycle AND b.innings = m.current_innings AND b.is_legal THEN 1 ELSE 0 END), 0)::INT AS legal_balls,
         COALESCE(SUM(CASE WHEN b.cycle = m.current_cycle AND b.innings = m.current_innings AND b.is_wicket THEN 1 ELSE 0 END), 0)::INT AS wickets,
         COALESCE(SUM(CASE WHEN b.cycle = m.current_cycle AND b.innings = m.current_innings THEN b.runs_off_bat + b.extras_runs ELSE 0 END), 0)::INT AS runs,
         COALESCE(SUM(CASE WHEN b.cycle = m.current_cycle AND b.innings = 1 THEN b.runs_off_bat + b.extras_runs ELSE 0 END), 0)::INT AS inn1_runs
       FROM matches m
       LEFT JOIN balls b ON b.match_id = m.id AND b.cycle = m.current_cycle
       WHERE m.id = $1
       GROUP BY m.id`,
      [matchId]
    );

    if (stateRes.rows.length === 0) return null;

    const row = stateRes.rows[0];
    const match = row as MatchRow;
    const cycle = match.current_cycle;
    const innings = match.current_innings;

    const legalBallsBefore = Number(row.legal_balls ?? 0);
    const wicketsBefore = Number(row.wickets ?? 0);
    const runsBefore = Number(row.runs ?? 0);
    const inn1Runs = Number(row.inn1_runs ?? 0);

    const overNum = Math.floor(legalBallsBefore / 6) + 1;
    const legalInOverBefore = legalBallsBefore % 6;

    const batters = innings === 1 ? TEAM_A_BATTERS : TEAM_B_BATTERS;
    const bowlers = innings === 1 ? TEAM_B_BOWLERS : TEAM_A_BOWLERS;

    const strikerIdx = Math.min(batters.length - 1, wicketsBefore + (legalBallsBefore % 2));
    const batter = batters[strikerIdx];
    const bowler = bowlers[(overNum - 1) % bowlers.length];

    let outcome = pickOutcome();
    // Keep wicket types varied
    if (outcome.isWicket) {
      const wicketTypes = ['caught', 'bowled', 'lbw', 'caught behind'];
      outcome = {
        ...outcome,
        wicketType: wicketTypes[(legalBallsBefore + wicketsBefore) % wicketTypes.length],
      };
    }

    const isLegal = isLegalDelivery(outcome.extrasType);
    const ballInOver = isLegal ? legalInOverBefore + 1 : legalInOverBefore;

    const insertRes = await pool.query(
      `INSERT INTO balls (
         match_id, cycle, innings, over_num, ball_in_over,
         batter, bowler, runs_off_bat, extras_type, extras_runs,
         is_wicket, wicket_type, is_legal
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *`,
      [
        matchId,
        cycle,
        innings,
        overNum,
        ballInOver,
        batter,
        bowler,
        outcome.runsOffBat,
        outcome.extrasType,
        outcome.extrasRuns,
        outcome.isWicket,
        outcome.wicketType,
        isLegal,
      ]
    );

    const ball = mapBallRow(insertRes.rows[0]);

    // Update cache and deliver immediately to all connected WebSocket clients (< 1s)
    matchCache.recordBall(matchId, ball);
    wsHub.broadcastBall(ball);

    // Generate commentary asynchronously so it never blocks the live feed
    scheduleBallCommentary(ball);

    if (legalInOverBefore === 0) {
      await lockPredictionsForOver(matchId, cycle, innings, overNum);
    }

    const legalBallsAfter = legalBallsBefore + (isLegal ? 1 : 0);
    const wicketsAfter = wicketsBefore + (outcome.isWicket ? 1 : 0);
    const runsAfter = runsBefore + outcome.runsOffBat + outcome.extrasRuns;

    const targetScore = innings === 2 ? inn1Runs + 1 : null;

    const overCompleted = isLegal && legalBallsAfter % 6 === 0;
    const allOut = wicketsAfter >= 10;
    const targetChased = targetScore !== null && runsAfter >= targetScore;
    const inningsDone =
      (overCompleted && overNum >= match.overs_per_innings) || allOut || targetChased;

    if (overCompleted || inningsDone) {
      await scoreOverPredictions(matchId, cycle, innings, overNum);
    }

    if (inningsDone) {
      const innBallsRes = await pool.query(
        `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 ORDER BY seq ASC`,
        [matchId, cycle, innings]
      );
      const battingTeam = innings === 1 ? match.team_a : match.team_b;
      const bowlingTeam = innings === 1 ? match.team_b : match.team_a;
      const finishedSummary = computeInningsSummary(
        innings,
        battingTeam,
        bowlingTeam,
        innBallsRes.rows.map((r) => mapBallRow(r))
      );
      void generateAndBroadcastInningsSummary(matchId, cycle, finishedSummary);

      if (innings === 1) {
        await pool.query('UPDATE matches SET current_innings = 2 WHERE id = $1', [matchId]);
      } else {
        // Loop forever on demo: advance cycle while balls.seq stays strictly monotonic
        await pool.query(
          'UPDATE matches SET current_innings = 1, current_cycle = current_cycle + 1 WHERE id = $1',
          [matchId]
        );
      }
    }

    if (matchId === 'demo' && ball.seq % 100 === 0) {
      void pruneOldDemoBalls(matchId);
    }

    const summary = (await getMatchSummary(matchId))!;
    matchCache.setMatchSummary(matchId, summary);
    wsHub.broadcastEvent(matchId, { type: 'match_update', match: summary });

    return { ball, summary };
  });
}

let simulatorTimer: NodeJS.Timeout | null = null;

export function startDemoSimulator(): void {
  if (!env.enableSimulator || simulatorTimer) return;

  // Emit first ball promptly if demo has zero balls so live view is immediately active
  void (async () => {
    try {
      const res = await pool.query("SELECT COUNT(*)::INT AS c FROM balls WHERE match_id = 'demo'");
      if (Number(res.rows[0]?.c ?? 0) === 0) {
        await emitNextBall('demo');
      }
    } catch (err) {
      console.error('Initial demo ball error:', err);
    }
  })();

  simulatorTimer = setInterval(() => {
    void emitNextBall('demo').catch((err) => {
      console.error('Demo simulator tick error:', err);
    });
  }, env.simulatorIntervalMs);
}

export function stopDemoSimulator(): void {
  if (simulatorTimer) {
    clearInterval(simulatorTimer);
    simulatorTimer = null;
  }
}
