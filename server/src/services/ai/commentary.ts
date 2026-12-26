import { pool } from '../../db/pool.js';
import type { BallRecord } from '../cricket.js';
import { matchCache } from '../matchCache.js';
import { wsHub } from '../wsHub.js';
import { generateLlmText } from './client.js';

export function generateFallbackCommentary(ball: BallRecord): string {
  const overLabel = `${ball.over - 1}.${ball.ballInOver}`;

  if (ball.isWicket) {
    const type = ball.wicketType ? ` (${ball.wicketType})` : '';
    return `${overLabel} WICKET! ${ball.bowler} strikes — ${ball.batter} departs${type}!`;
  }

  if (ball.extrasType === 'wide') {
    return `${overLabel} Wide ball from ${ball.bowler}, ${ball.extrasRuns} extra run${ball.extrasRuns > 1 ? 's' : ''} added.`;
  }

  if (ball.extrasType === 'noball') {
    return `${overLabel} No-ball by ${ball.bowler}! ${ball.batter} takes ${ball.runsOffBat} off the bat plus ${ball.extrasRuns} extra.`;
  }

  if (ball.extrasType === 'bye' || ball.extrasType === 'legbye') {
    return `${overLabel} ${ball.extrasRuns} ${ball.extrasType}${ball.extrasRuns > 1 ? 's' : ''} off ${ball.bowler}'s delivery.`;
  }

  if (ball.runsOffBat === 6) {
    return `${overLabel} MAXIMUM! ${ball.batter} launches ${ball.bowler} for a huge SIX!`;
  }
  if (ball.runsOffBat === 4) {
    return `${overLabel} FOUR! Crisp stroke by ${ball.batter} off ${ball.bowler} races to the boundary.`;
  }
  if (ball.runsOffBat === 0) {
    return `${overLabel} Dot ball — tidy delivery from ${ball.bowler}, ${ball.batter} defends solidly.`;
  }

  return `${overLabel} ${ball.batter} nudges ${ball.bowler} for ${ball.runsOffBat} run${ball.runsOffBat > 1 ? 's' : ''}.`;
}

let lastCommentaryLlmAt = 0;
const COMMENTARY_MIN_INTERVAL_MS = 12_000;

function shouldCallLlmForCommentary(ball: BallRecord): boolean {
  if (ball.isWicket || ball.runsOffBat === 6 || ball.runsOffBat === 4) {
    return true;
  }
  const now = Date.now();
  if (now - lastCommentaryLlmAt >= COMMENTARY_MIN_INTERVAL_MS) {
    return true;
  }
  return false;
}

export function scheduleBallCommentary(ball: BallRecord): void {
  void (async () => {
    let commentary = '';

    if (shouldCallLlmForCommentary(ball)) {
      lastCommentaryLlmAt = Date.now();
      const systemPrompt =
        'You are a crisp live cricket commentator. Write exactly ONE vivid single-line commentary sentence based ONLY on the JSON delivery data provided. Never invent match totals, team names, scores, or statistics not present in the input.';
      const userPrompt = JSON.stringify({
        over: ball.over,
        ballInOver: ball.ballInOver,
        batter: ball.batter,
        bowler: ball.bowler,
        runsOffBat: ball.runsOffBat,
        extrasType: ball.extrasType,
        extrasRuns: ball.extrasRuns,
        isWicket: ball.isWicket,
        wicketType: ball.wicketType,
        isLegal: ball.isLegal,
      });

      try {
        const llm = await generateLlmText(systemPrompt, userPrompt);
        if (llm?.text) {
          commentary = llm.text.replace(/\s+/g, ' ').trim();
        }
      } catch {
        // Fallback below
      }
    }

    if (!commentary) {
      commentary = generateFallbackCommentary(ball);
    }

    try {
      await pool.query('UPDATE balls SET commentary = $1 WHERE seq = $2', [commentary, ball.seq]);
      matchCache.updateBallCommentary(ball.matchId, ball.seq, commentary);
    } catch (err) {
      console.error('Failed to persist commentary for seq', ball.seq, err);
    }

    wsHub.broadcastEvent(ball.matchId, {
      type: 'commentary',
      seq: ball.seq,
      matchId: ball.matchId,
      commentary,
    });
  })();
}
