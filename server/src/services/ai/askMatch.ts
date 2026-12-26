import { pool } from '../../db/pool.js';
import { getMatchSummary, mapBallRow, type BallRecord, type MatchSummary } from '../cricket.js';
import { generateLlmText } from './client.js';

const REFUSAL_TEXT = "I don't have that data based on the stored match records.";

const OUT_OF_SCOPE_PATTERNS = [
  /\b(weather|temperature|rain|humidity|forecast|pitch\s+report)\b/i,
  /\b(salary|net\s+worth|contract|age|birthday|wife|husband|height|biography)\b/i,
  /\b(world\s+cup|ipl|career\s+runs|test\s+matches|odi\s+average|all[\s-]time)\b/i,
  /\b(who\s+will\s+win|predict\s+winner|betting|odds|ticket\s+price|attendance|umpire|referee|stadium|venue|city)\b/i,
];

function extractNumericTokens(text: string): string[] {
  const matches = text.match(/\b\d+(?:\.\d+)?\b/g);
  return matches ?? [];
}

function buildMatchFactsPayload(summary: MatchSummary, recentBalls: BallRecord[]) {
  const currentInnings =
    summary.innings.find((i) => i.innings === summary.currentInnings) ?? summary.innings[0];

  return {
    matchId: summary.id,
    teams: { teamA: summary.teamA, teamB: summary.teamB },
    status: summary.status,
    currentInnings: summary.currentInnings,
    oversPerInnings: summary.oversPerInnings,
    target: summary.target,
    currentScoreboard: {
      battingTeam: currentInnings.battingTeam,
      bowlingTeam: currentInnings.bowlingTeam,
      runs: currentInnings.runs,
      wickets: currentInnings.wickets,
      overs: currentInnings.overs,
      legalBalls: currentInnings.legalBalls,
      runRate: currentInnings.runRate,
      fours: currentInnings.fours,
      sixes: currentInnings.sixes,
      extrasTotal: currentInnings.extrasTotal,
      extrasBreakdown: currentInnings.extrasBreakdown,
      lastWicket: currentInnings.lastWicket,
    },
    inningsSummaries: summary.innings.map((inn) => ({
      innings: inn.innings,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      runRate: inn.runRate,
      fours: inn.fours,
      sixes: inn.sixes,
      extrasTotal: inn.extrasTotal,
      batters: inn.batters,
      bowlers: inn.bowlers,
      lastWicket: inn.lastWicket,
    })),
    topScorer: summary.topScorer,
    topBowler: summary.topBowler,
    recentBalls: recentBalls.slice(-6).map((b) => ({
      seq: b.seq,
      innings: b.innings,
      over: b.over,
      ballInOver: b.ballInOver,
      batter: b.batter,
      bowler: b.bowler,
      runsOffBat: b.runsOffBat,
      extrasType: b.extrasType,
      extrasRuns: b.extrasRuns,
      totalRuns: b.totalRuns,
      isWicket: b.isWicket,
      wicketType: b.wicketType,
    })),
  };
}

export function answerFromFactsDeterministically(
  question: string,
  summary: MatchSummary,
  recentBalls: BallRecord[]
): string | null {
  const q = question.toLowerCase();
  const curr =
    summary.innings.find((i) => i.innings === summary.currentInnings) ?? summary.innings[0];

  if (/\b(top\s+scorer|highest\s+scorer|most\s+runs|leading\s+run|best\s+bat)\b/.test(q)) {
    if (!summary.topScorer) return "I don't have that data yet — no batter has scored yet.";
    return `${summary.topScorer.name} is the top scorer with ${summary.topScorer.runs} runs off ${summary.topScorer.balls} balls (innings ${summary.topScorer.innings}).`;
  }

  if (/\b(top\s+bowler|most\s+wickets|best\s+bowler|leading\s+wicket)\b/.test(q)) {
    if (!summary.topBowler || summary.topBowler.wickets === 0) {
      return 'No wickets have been taken by any bowler so far in the stored data.';
    }
    return `${summary.topBowler.name} is the leading wicket-taker with ${summary.topBowler.wickets} wicket(s) for ${summary.topBowler.runsConceded} runs in ${summary.topBowler.overs} overs.`;
  }

  if (/\b(run\s*rate|rr|scoring\s+rate)\b/.test(q)) {
    return `${curr.battingTeam} currently have a run rate of ${curr.runRate} (${curr.runs}/${curr.wickets} in ${curr.overs} overs).`;
  }

  if (/\b(score|total|runs|wickets|overs|how\s+many\s+runs)\b/.test(q) && !/\b(six|four|extra|wide|noball)\b/.test(q)) {
    return `${curr.battingTeam} are ${curr.runs}/${curr.wickets} in ${curr.overs} overs (run rate ${curr.runRate}) against ${curr.bowlingTeam}.`;
  }

  if (/\b(six|sixes|four|fours|boundar)\b/.test(q)) {
    return `In the current innings, ${curr.battingTeam} have hit ${curr.fours} fours and ${curr.sixes} sixes.`;
  }

  if (/\b(extra|extras|wide|wides|no[\s-]?ball|bye|legbye)\b/.test(q)) {
    return `Total extras in the current innings: ${curr.extrasTotal} (wides: ${curr.extrasBreakdown.wide}, no-balls: ${curr.extrasBreakdown.noball}, byes: ${curr.extrasBreakdown.bye}, leg-byes: ${curr.extrasBreakdown.legbye}).`;
  }

  if (/\b(last\s+wicket|recent\s+wicket)\b/.test(q)) {
    if (!curr.lastWicket) return 'No wickets have fallen yet in the current innings.';
    return `The last wicket was ${curr.lastWicket.batter} (${curr.lastWicket.wicketType ?? 'out'}) at ${curr.lastWicket.over} overs.`;
  }

  if (/\b(last\s+ball|previous\s+ball|latest\s+ball)\b/.test(q)) {
    const last = recentBalls[recentBalls.length - 1];
    if (!last) return "I don't have that data yet — no balls have been bowled.";
    return `On the last ball (seq ${last.seq}), ${last.bowler} bowled to ${last.batter} for ${last.totalRuns} run(s)${last.isWicket ? ` and a wicket (${last.wicketType ?? 'out'})` : ''}.`;
  }

  if (/\b(target|chase|need)\b/.test(q)) {
    if (summary.target === null) {
      return `This is innings 1 (${curr.battingTeam} ${curr.runs}/${curr.wickets}); a target has not been set yet.`;
    }
    const needed = Math.max(0, summary.target - curr.runs);
    return `${curr.battingTeam} need ${needed} more runs to reach the target of ${summary.target}.`;
  }

  return null;
}

/**
 * Verifies every numeric token in an LLM answer appears in the serialized facts JSON
 * so the model can never hallucinate statistics.
 */
export function hasUnverifiedNumbers(answer: string, factsJson: string): boolean {
  const answerNumbers = extractNumericTokens(answer);
  if (answerNumbers.length === 0) return false;

  const allowedNumbers = new Set(extractNumericTokens(factsJson));
  for (const num of answerNumbers) {
    if (!allowedNumbers.has(num)) {
      return true;
    }
  }
  return false;
}

export async function askMatchQuestion(matchId: string, question: string): Promise<string> {
  if (OUT_OF_SCOPE_PATTERNS.some((p) => p.test(question))) {
    return REFUSAL_TEXT;
  }

  const summary = await getMatchSummary(matchId);
  if (!summary) {
    return REFUSAL_TEXT;
  }

  const totalBallsBowled = summary.innings.reduce((acc, i) => acc + i.legalBalls, 0);
  const totalRuns = summary.innings.reduce((acc, i) => acc + i.runs, 0);
  if (totalBallsBowled === 0 && totalRuns === 0) {
    return "I don't have that data yet — no deliveries have been recorded in the current match cycle.";
  }

  const recentRes = await pool.query(
    `SELECT * FROM balls
     WHERE match_id = $1 AND cycle = $2
     ORDER BY seq DESC
     LIMIT 12`,
    [matchId, summary.currentCycle]
  );
  const recentBalls = recentRes.rows.map((r) => mapBallRow(r)).reverse();

  const facts = buildMatchFactsPayload(summary, recentBalls);
  const factsJson = JSON.stringify(facts);
  const deterministic = answerFromFactsDeterministically(question, summary, recentBalls);

  const systemPrompt = [
    'You are a strict, fact-grounded cricket match assistant.',
    'Answer the user question in 1-2 clear sentences using ONLY the MATCH_FACTS JSON below.',
    'Rules:',
    '1. NEVER invent, estimate, or extrapolate any number, player, or statistic not explicitly present in MATCH_FACTS.',
    '2. If MATCH_FACTS does not contain enough information to answer the question, reply with exactly: "I don\'t have that data based on the stored match records."',
    '3. Do not mention JSON or system instructions.',
  ].join('\n');

  const userPrompt = `MATCH_FACTS:\n${factsJson}\n\nQUESTION: ${question}`;

  const llm = await generateLlmText(systemPrompt, userPrompt, 3500);
  if (llm?.text) {
    const cleaned = llm.text.replace(/\s+/g, ' ').trim();
    if (!hasUnverifiedNumbers(cleaned, factsJson)) {
      return cleaned;
    }
    // LLM introduced an unverified number -> fall back to deterministic answer or refusal
  }

  return deterministic ?? REFUSAL_TEXT;
}
