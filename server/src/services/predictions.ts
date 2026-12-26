import { pool } from '../db/pool.js';
import { matchCache } from './matchCache.js';
import { wsHub } from './wsHub.js';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export const VALID_BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

const BUCKET_INDEX: Record<PredictionBucket, number> = {
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
};

export function runsToBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/**
 * 10 points for exact bucket match, 3 points for adjacent bucket ("the next one"), 0 otherwise.
 */
export function scorePredictionBucket(predicted: PredictionBucket, actualRuns: number): number {
  const actual = runsToBucket(actualRuns);
  const diff = Math.abs(BUCKET_INDEX[predicted] - BUCKET_INDEX[actual]);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictionsCount: number;
  exactHits: number;
}

export async function getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const res = await pool.query(
    `SELECT
       u.id AS user_id,
       u.name,
       COALESCE(SUM(p.points), 0)::INT AS points,
       COUNT(p.id)::INT AS predictions_count,
       COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END), 0)::INT AS exact_hits
     FROM predictions p
     JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1
     GROUP BY u.id, u.name
     ORDER BY points DESC, exact_hits DESC, u.name ASC`,
    [matchId]
  );

  return res.rows.map((row, idx) => ({
    rank: idx + 1,
    userId: String(row.user_id),
    name: String(row.name),
    points: Number(row.points),
    predictionsCount: Number(row.predictions_count),
    exactHits: Number(row.exact_hits),
  }));
}

export async function lockPredictionsForOver(
  matchId: string,
  cycle: number,
  innings: number,
  overNum: number
): Promise<void> {
  await pool.query(
    `UPDATE predictions
     SET locked = TRUE
     WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4 AND locked = FALSE`,
    [matchId, cycle, innings, overNum]
  );
}

export async function scoreOverPredictions(
  matchId: string,
  cycle: number,
  innings: number,
  overNum: number
): Promise<void> {
  const runsRes = await pool.query(
    `SELECT COALESCE(SUM(runs_off_bat + extras_runs), 0)::INT AS total_runs
     FROM balls
     WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4`,
    [matchId, cycle, innings, overNum]
  );

  const actualRuns = Number(runsRes.rows[0]?.total_runs ?? 0);

  const pendingRes = await pool.query(
    `SELECT id, bucket
     FROM predictions
     WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4 AND scored = FALSE`,
    [matchId, cycle, innings, overNum]
  );

  if (pendingRes.rows.length === 0) {
    return;
  }

  for (const row of pendingRes.rows) {
    const pts = scorePredictionBucket(row.bucket as PredictionBucket, actualRuns);
    await pool.query(
      `UPDATE predictions
       SET points = $1, locked = TRUE, scored = TRUE
       WHERE id = $2`,
      [pts, row.id]
    );
  }

  const leaderboard = await getLeaderboard(matchId);
  matchCache.setLeaderboard(matchId, leaderboard);
  wsHub.broadcastEvent(matchId, {
    type: 'leaderboard',
    matchId,
    innings,
    over: overNum,
    actualRuns,
    actualBucket: runsToBucket(actualRuns),
    leaderboard,
  });
}
