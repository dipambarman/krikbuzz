import { Router } from 'express';
import { pool } from '../db/pool.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { chatRateLimit } from '../middleware/rateLimit.js';
import { askMatchQuestion } from '../services/ai/askMatch.js';
import { getInningsSummaries } from '../services/ai/inningsSummary.js';
import { moderateChatMessage } from '../services/ai/moderation.js';
import {
  getMatchRow,
  getMatchSummary,
  listMatchesWithSummaries,
  mapBallRow,
} from '../services/cricket.js';
import {
  getLeaderboard,
  VALID_BUCKETS,
  type PredictionBucket,
} from '../services/predictions.js';
import { matchCache, type CachedChatMessage } from '../services/matchCache.js';
import { emitNextBall } from '../services/simulator.js';
import { wsHub } from '../services/wsHub.js';

export const matchesRouter = Router();

function paramId(req: { params: Record<string, string | string[]> }): string {
  const raw = req.params.id;
  return Array.isArray(raw) ? raw[0] : raw;
}

matchesRouter.get('/', async (_req, res) => {
  try {
    const matches = await matchCache.warmAllMatches();
    res.json({ matches });
  } catch (err) {
    console.error('List matches error:', err);
    res.status(500).json({ error: 'Failed to load matches' });
  }
});

matchesRouter.get('/:id', async (req, res) => {
  const matchId = paramId(req);
  try {
    const cached = await matchCache.getMatchSummaryCached(matchId);
    const summary = cached ?? (await getMatchSummary(matchId));
    if (!summary) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    res.json({ match: summary });
  } catch (err) {
    console.error('Get match error:', err);
    res.status(500).json({ error: 'Failed to load match' });
  }
});

matchesRouter.get('/:id/summaries', async (req, res) => {
  try {
    const match = await getMatchRow(paramId(req));
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const summaries = await getInningsSummaries(match.id);
    res.json({ summaries });
  } catch (err) {
    console.error('Get summaries error:', err);
    res.status(500).json({ error: 'Failed to load innings summaries' });
  }
});

matchesRouter.get('/:id/balls', async (req, res) => {
  const matchId = paramId(req);
  const sinceRaw = req.query.since;

  let since = 0;
  if (sinceRaw !== undefined && sinceRaw !== '') {
    since = Number(sinceRaw);
    if (!Number.isInteger(since) || since < 0) {
      res.status(400).json({ error: 'since must be a non-negative integer' });
      return;
    }
  }

  try {
    const matchExists =
      (await matchCache.getMatchSummaryCached(matchId)) ?? (await getMatchRow(matchId));
    if (!matchExists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const balls = await matchCache.getBallsSince(matchId, since);
    res.json({ balls });
  } catch (err) {
    console.error('Get balls error:', err);
    res.status(500).json({ error: 'Failed to load balls' });
  }
});

matchesRouter.post('/:id/predictions', requireAuth, async (req, res) => {
  const matchId = paramId(req);
  const innings = Number(req.body?.innings);
  const over = Number(req.body?.over);
  const bucket = req.body?.bucket as PredictionBucket;

  if (!Number.isInteger(innings) || innings < 1 || innings > 2) {
    res.status(400).json({ error: 'innings must be 1 or 2' });
    return;
  }
  if (!Number.isInteger(over) || over < 1) {
    res.status(400).json({ error: 'over must be a positive integer' });
    return;
  }
  if (!VALID_BUCKETS.includes(bucket)) {
    res.status(400).json({ error: 'bucket must be one of: 0-5, 6-10, 11+' });
    return;
  }

  try {
    const match = await getMatchRow(matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    if (over > match.overs_per_innings) {
      res.status(400).json({ error: `over cannot exceed ${match.overs_per_innings}` });
      return;
    }

    if (innings < match.current_innings) {
      res.status(409).json({ error: 'Predictions for a finished innings are locked' });
      return;
    }

    // Atomic over-lock check + insert: eliminates race if a ball starts the over concurrently
    const insertRes = await pool.query(
      `INSERT INTO predictions (user_id, match_id, cycle, innings, over_num, bucket)
       SELECT $1, $2, $3, $4, $5, $6
       WHERE NOT EXISTS (
         SELECT 1 FROM balls
         WHERE match_id = $2 AND cycle = $3 AND innings = $4 AND over_num = $5
       )
       RETURNING id, user_id, match_id, cycle, innings, over_num, bucket, points, locked, scored, created_at`,
      [req.user!.id, matchId, match.current_cycle, innings, over, bucket]
    );

    if (insertRes.rows.length === 0) {
      res.status(409).json({ error: 'Predictions for this over are locked' });
      return;
    }

    const row = insertRes.rows[0];
    res.status(201).json({
      prediction: {
        id: row.id,
        userId: row.user_id,
        matchId: row.match_id,
        cycle: row.cycle,
        innings: row.innings,
        over: row.over_num,
        bucket: row.bucket,
        points: row.points,
        locked: row.locked,
        scored: row.scored,
        createdAt: row.created_at,
      },
    });
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === '23505') {
      res.status(409).json({ error: 'Only one prediction per fan per over is allowed' });
      return;
    }
    if (pgErr.code === '23503') {
      res.status(401).json({ error: 'User session is no longer valid; please log in again' });
      return;
    }
    console.error('Create prediction error:', err);
    res.status(500).json({ error: 'Failed to save prediction' });
  }
});

matchesRouter.get('/:id/predictions/me', requireAuth, async (req, res) => {
  try {
    const match = await getMatchRow(paramId(req));
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const result = await pool.query(
      `SELECT id, innings, over_num, bucket, points, locked, scored, created_at
       FROM predictions
       WHERE match_id = $1 AND user_id = $2 AND cycle = $3
       ORDER BY innings ASC, over_num ASC`,
      [match.id, req.user!.id, match.current_cycle]
    );

    res.json({
      predictions: result.rows.map((r) => ({
        id: r.id,
        innings: r.innings,
        over: r.over_num,
        bucket: r.bucket,
        points: r.points,
        locked: r.locked,
        scored: r.scored,
        createdAt: r.created_at,
      })),
    });
  } catch (err) {
    console.error('Get user predictions error:', err);
    res.status(500).json({ error: 'Failed to load predictions' });
  }
});

matchesRouter.get('/:id/leaderboard', async (req, res) => {
  const matchId = paramId(req);
  try {
    const matchExists =
      (await matchCache.getMatchSummaryCached(matchId)) ?? (await getMatchRow(matchId));
    if (!matchExists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const leaderboard = await matchCache.getLeaderboardCached(matchId, getLeaderboard);
    res.json({ leaderboard });
  } catch (err) {
    console.error('Leaderboard error:', err);
    res.status(500).json({ error: 'Failed to load leaderboard' });
  }
});

matchesRouter.get('/:id/chat', async (req, res) => {
  const matchId = paramId(req);
  try {
    const matchExists =
      (await matchCache.getMatchSummaryCached(matchId)) ?? (await getMatchRow(matchId));
    if (!matchExists) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const messages = await matchCache.getChatCached(matchId, async (id) => {
      const result = await pool.query(
        `SELECT id, match_id, user_id, user_name, text, created_at
         FROM chat_messages
         WHERE match_id = $1
         ORDER BY created_at DESC
         LIMIT 50`,
        [id]
      );
      return result.rows.reverse().map(
        (r): CachedChatMessage => ({
          id: String(r.id),
          matchId: String(r.match_id),
          userId: String(r.user_id),
          userName: String(r.user_name),
          text: String(r.text),
          createdAt:
            r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        })
      );
    });

    res.json({ messages });
  } catch (err) {
    console.error('Get chat error:', err);
    res.status(500).json({ error: 'Failed to load chat messages' });
  }
});

matchesRouter.post('/:id/chat', requireAuth, chatRateLimit, async (req, res) => {
  const matchId = paramId(req);
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';

  if (!text) {
    res.status(400).json({ error: 'Chat message text is required' });
    return;
  }
  if (text.length > 500) {
    res.status(400).json({ error: 'Chat message cannot exceed 500 characters' });
    return;
  }

  try {
    const match = await getMatchRow(matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const moderation = await moderateChatMessage(text);
    if (!moderation.allowed) {
      const statusCode = moderation.serviceUnavailable ? 503 : 422;
      res.status(statusCode).json({
        error: 'Message blocked by moderation',
        reason: moderation.reason ?? 'Abusive or inappropriate content',
      });
      return;
    }

    const insertRes = await pool.query(
      `INSERT INTO chat_messages (match_id, user_id, user_name, text)
       VALUES ($1, $2, $3, $4)
       RETURNING id, match_id, user_id, user_name, text, created_at`,
      [matchId, req.user!.id, req.user!.name, text]
    );

    const row = insertRes.rows[0];
    const message = {
      id: row.id,
      matchId: row.match_id,
      userId: row.user_id,
      userName: row.user_name,
      text: row.text,
      createdAt:
        row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };

    matchCache.appendChatMessage(matchId, message);
    wsHub.broadcastEvent(matchId, { type: 'chat', message });
    res.status(201).json({ message });
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === '23503') {
      res.status(401).json({ error: 'User session is no longer valid; please log in again' });
      return;
    }
    console.error('Post chat error:', err);
    res.status(500).json({ error: 'Failed to send chat message' });
  }
});

matchesRouter.post('/:id/ask', requireAuth, async (req, res) => {
  const matchId = paramId(req);
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';

  if (!question) {
    res.status(400).json({ error: 'Question is required' });
    return;
  }
  if (question.length > 300) {
    res.status(400).json({ error: 'Question cannot exceed 300 characters' });
    return;
  }

  try {
    const match = await getMatchRow(matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const answer = await askMatchQuestion(matchId, question);
    res.json({ answer });
  } catch (err) {
    console.error('Ask match error:', err);
    res.status(500).json({ error: 'Failed to answer match question' });
  }
});

matchesRouter.post('/:id/simulate', requireAuth, requireAdmin, async (req, res) => {
  const matchId = paramId(req);
  const countRaw = req.body?.count;
  const count = countRaw === undefined ? 1 : Math.min(20, Math.max(1, Number(countRaw)));

  if (!Number.isInteger(count)) {
    res.status(400).json({ error: 'count must be an integer between 1 and 20' });
    return;
  }

  try {
    const match = await getMatchRow(matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const emitted = [];
    let latestSummary = null;
    for (let i = 0; i < count; i += 1) {
      const result = await emitNextBall(matchId);
      if (result) {
        emitted.push(result.ball);
        latestSummary = result.summary;
      }
    }

    res.json({
      ball: emitted[emitted.length - 1] ?? null,
      balls: emitted,
      match: latestSummary,
    });
  } catch (err) {
    console.error('Simulate error:', err);
    res.status(500).json({ error: 'Failed to advance simulation' });
  }
});
