import { pool } from '../../db/pool.js';
import {
  getMatchSummary,
  mapBallRow,
  type BallRecord,
  type BatterStats,
  type BowlerStats,
  type InningsSummary,
  type MatchSummary,
} from '../cricket.js';
import { generateLlmText } from './client.js';

const REFUSAL_TEXT = "I don't have that data based on the stored match records.";

const OUT_OF_SCOPE_PATTERNS = [
  /\b(weather|temperature|rain|humidity|forecast|pitch\s+report)\b/i,
  /\b(salary|net\s+worth|contract|age|birthday|wife|husband|height|biography)\b/i,
  /\b(world\s+cup|ipl|career\s+runs|test\s+matches|odi\s+average|all[\s-]time)\b/i,
  /\b(who\s+will\s+win|predict\s+winner|betting|odds|ticket\s+price|attendance|umpire|referee|stadium|venue|city)\b/i,
];

const KNOWN_DEMO_SQUAD: string[] = [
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

const GENERIC_NON_NAME_WORDS = new Set([
  'the', 'what', 'whats', 'who', 'whos', 'how', 'when', 'where', 'which', 'many',
  'much', 'is', 'are', 'was', 'were', 'did', 'does', 'do', 'has', 'have', 'had',
  'current', 'total', 'match', 'score', 'scoreboard', 'runs', 'run', 'wickets',
  'wicket', 'overs', 'over', 'ball', 'balls', 'rate', 'crr', 'rrr', 'strike',
  'economy', 'extras', 'extra', 'wide', 'wides', 'noball', 'bye', 'byes', 'legbye',
  'four', 'fours', 'six', 'sixes', 'boundary', 'boundaries', 'top', 'best', 'most',
  'highest', 'leading', 'scorer', 'batter', 'batters', 'batsman', 'bowler', 'bowlers',
  'bowling', 'batting', 'team', 'innings', 'inning', 'first', 'second', 'last',
  'latest', 'previous', 'recent', 'target', 'chase', 'need', 'needed', 'left',
  'remaining', 'india', 'ind', 'australia', 'aus', 'xi', 'vs', 'against', 'of',
  'in', 'for', 'on', 'at', 'by', 'to', 'from', 'tell', 'me', 'give', 'show', 'hit',
  'scored', 'scorecard', 'took', 'taken', 'take', 'out', 'not', 'yet', 'so', 'far',
  'this', 'that', 'now', 'today', 'live', 'please', 'can', 'you', 'give', 'about',
  'stats', 'stat', 'figures', 'figure', 'summary', 'highlights', 'status', 'info',
  'fifties', 'hundreds', 'century', 'fifty', 'duck', 'all', 'still', 'playing',
  'crease', 'game', 'both', 'cycle', 'demo', 'update', 'played', 'play', 'conceded',
]);

function extractNumericTokens(text: string): string[] {
  const matches = text.match(/\b\d+(?:\.\d+)?\b/g);
  return matches ?? [];
}

function normalizeNumberToken(token: string): string {
  const n = Number(token);
  return Number.isFinite(n) ? String(n) : token;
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

function tokenizeQueryWords(question: string): string[] {
  return question
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function getAllKnownPlayerNames(summary: MatchSummary): string[] {
  const names = new Set<string>();
  for (const inn of summary.innings) {
    for (const b of inn.batters) names.add(b.name);
    for (const bw of inn.bowlers) names.add(bw.name);
  }
  if (summary.id === 'demo') {
    for (const n of KNOWN_DEMO_SQUAD) names.add(n);
  }
  return Array.from(names);
}

function matchPlayerNames(question: string, candidates: string[]): string[] {
  const qLower = question.toLowerCase().replace(/['’]s\b/g, '');
  const tokens = tokenizeQueryWords(question);

  const scored: Array<{ name: string; score: number }> = [];

  for (const name of candidates) {
    const clean = name.toLowerCase().replace(/\./g, '').trim();
    const parts = clean.split(/\s+/);
    const initial = parts[0]?.[0] ?? '';
    const surname = parts[parts.length - 1] ?? '';
    if (!surname || surname.length < 3) continue;

    // Exact abbreviated name match (e.g. "g. maxwell" / "g maxwell")
    if (qLower.includes(name.toLowerCase()) || qLower.includes(clean)) {
      scored.push({ name, score: 100 });
      continue;
    }

    const surnameIdx = tokens.indexOf(surname);
    if (surnameIdx === -1) continue;

    // Check preceding token for first name or first initial (e.g., "glenn maxwell" or "s yadav" vs "k yadav")
    const prevToken = surnameIdx > 0 ? tokens[surnameIdx - 1] : '';
    const prevMatchesInitial =
      Boolean(prevToken) &&
      !GENERIC_NON_NAME_WORDS.has(prevToken) &&
      prevToken[0] === initial;

    if (prevMatchesInitial) {
      scored.push({ name, score: 80 });
    } else if (!prevToken || GENERIC_NON_NAME_WORDS.has(prevToken)) {
      scored.push({ name, score: 50 });
    } else {
      // Preceding word looks like a different first name (e.g. "John Maxwell") -> low confidence skip
      continue;
    }
  }

  if (scored.length === 0) return [];
  const maxScore = Math.max(...scored.map((s) => s.score));
  return scored.filter((s) => s.score === maxScore).map((s) => s.name);
}

function formatBatterLine(name: string, b: BatterStats, inningsNum: number): string {
  const status = b.out ? `out (${b.dismissal ?? 'out'})` : 'not out';
  return `${name} scored ${b.runs} run(s) off ${b.balls} ball(s) (${b.fours} fours, ${b.sixes} sixes, SR ${b.strikeRate}) in innings ${inningsNum} — ${status}.`;
}

function formatBowlerLine(name: string, bw: BowlerStats, inningsNum: number): string {
  return `${name} bowled ${bw.overs} over(s), conceding ${bw.runsConceded} run(s) for ${bw.wickets} wicket(s) (economy ${bw.economy}) in innings ${inningsNum}.`;
}

function selectRequestedInnings(q: string, summary: MatchSummary): InningsSummary {
  if (/\b(1st|first|innings?\s*1)\b/.test(q)) {
    return summary.innings.find((i) => i.innings === 1) ?? summary.innings[0];
  }
  if (/\b(2nd|second|innings?\s*2)\b/.test(q)) {
    const inn2 = summary.innings.find((i) => i.innings === 2);
    if (inn2) return inn2;
  }

  // Team-specific match (e.g., "India score" or "Australia score")
  const teamAWord = summary.teamA.toLowerCase().split(/\s+/)[0];
  const teamBWord = summary.teamB.toLowerCase().split(/\s+/)[0];
  const mentionsA = teamAWord.length >= 3 && new RegExp(`\\b${teamAWord}\\b`).test(q);
  const mentionsB = teamBWord.length >= 3 && new RegExp(`\\b${teamBWord}\\b`).test(q);

  if (mentionsA && !mentionsB) {
    return (
      summary.innings.find((i) => i.battingTeam.toLowerCase().includes(teamAWord)) ??
      summary.innings[0]
    );
  }
  if (mentionsB && !mentionsA) {
    const matchInn = summary.innings.find((i) => i.battingTeam.toLowerCase().includes(teamBWord));
    if (matchInn) return matchInn;
  }

  return summary.innings.find((i) => i.innings === summary.currentInnings) ?? summary.innings[0];
}

function looksLikeUnknownPlayerQuery(question: string, summary: MatchSummary): boolean {
  const words = tokenizeQueryWords(question);
  const teamWords = new Set(
    `${summary.teamA} ${summary.teamB}`
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
  const unknownWords = words.filter(
    (w) => w.length >= 3 && !GENERIC_NON_NAME_WORDS.has(w) && !teamWords.has(w) && !/^\d+$/.test(w)
  );
  const asksPlayerStat = /\b(score|runs|wickets|wicket|strike|economy|overs|fours|sixes|balls|stats|out|batting|bowling)\b/i.test(
    question
  );
  return asksPlayerStat && unknownWords.length >= 1;
}

export function answerFromFactsDeterministically(
  question: string,
  summary: MatchSummary,
  recentBalls: BallRecord[]
): string | null {
  const q = question.toLowerCase();
  const curr = selectRequestedInnings(q, summary);

  // 1. Check player-specific queries FIRST so "Glenn Maxwell score" never returns team score
  const candidates = getAllKnownPlayerNames(summary);
  const matchedPlayers = matchPlayerNames(question, candidates);

  if (matchedPlayers.length > 0) {
    const wantsBowling = /\b(wicket|wickets|bowl|bowled|bowler|bowling|economy|econ|conceded|maiden|overs)\b/.test(
      q
    );
    const wantsBatting = /\b(score|scored|runs|run|bat|batted|batter|batsman|batting|strike|sr|four|fours|six|sixes|balls|out|not\s+out)\b/.test(
      q
    );

    if (matchedPlayers.length > 1) {
      // Disambiguate ambiguous surname like "Yadav"
      const parts: string[] = [];
      for (const name of matchedPlayers) {
        const bat = summary.innings
          .map((i) => ({ inn: i.innings, stat: i.batters.find((b) => b.name === name) }))
          .find((x) => x.stat);
        const bowl = summary.innings
          .map((i) => ({ inn: i.innings, stat: i.bowlers.find((bw) => bw.name === name) }))
          .find((x) => x.stat);
        if (bat?.stat && !wantsBowling) parts.push(formatBatterLine(name, bat.stat, bat.inn));
        else if (bowl?.stat && wantsBowling) parts.push(formatBowlerLine(name, bowl.stat, bowl.inn));
      }
      if (parts.length > 0) return parts.join(' ');
      return `I don't have recorded stats yet for ${matchedPlayers.join(' or ')} in this match.`;
    }

    const playerName = matchedPlayers[0];
    const batEntry = summary.innings
      .map((i) => ({ inn: i.innings, stat: i.batters.find((b) => b.name === playerName) }))
      .find((x) => x.stat);
    const bowlEntry = summary.innings
      .map((i) => ({ inn: i.innings, stat: i.bowlers.find((bw) => bw.name === playerName) }))
      .find((x) => x.stat);

    const lines: string[] = [];
    if (wantsBowling && bowlEntry?.stat) {
      lines.push(formatBowlerLine(playerName, bowlEntry.stat, bowlEntry.inn));
    } else if (wantsBatting && batEntry?.stat) {
      lines.push(formatBatterLine(playerName, batEntry.stat, batEntry.inn));
    } else if (batEntry?.stat || bowlEntry?.stat) {
      if (batEntry?.stat) lines.push(formatBatterLine(playerName, batEntry.stat, batEntry.inn));
      if (bowlEntry?.stat) lines.push(formatBowlerLine(playerName, bowlEntry.stat, bowlEntry.inn));
    }

    if (lines.length > 0) {
      return lines.join(' ');
    }

    if (wantsBowling) {
      return `${playerName} has not bowled yet in the stored match records.`;
    }
    if (wantsBatting) {
      if (bowlEntry?.stat) {
        return `${playerName} has not batted yet in the stored match records. Bowling: ${formatBowlerLine(playerName, bowlEntry.stat, bowlEntry.inn)}`;
      }
      return `${playerName} has not batted yet in the stored match records.`;
    }
    return `I don't have recorded batting or bowling stats for ${playerName} yet in this match cycle.`;
  }

  // 2. If user asked about a specific player who is NOT in this match, refuse instead of returning team score
  if (looksLikeUnknownPlayerQuery(question, summary)) {
    return REFUSAL_TEXT;
  }

  // 3. Aggregate & team-level queries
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

  if (/\b(run\s*rate|rr|crr|scoring\s+rate)\b/.test(q)) {
    return `${curr.battingTeam} currently have a run rate of ${curr.runRate} (${curr.runs}/${curr.wickets} in ${curr.overs} overs).`;
  }

  if (
    /\b(score|total|runs|wickets|overs|how\s+many\s+runs)\b/.test(q) &&
    !/\b(six|four|extra|wide|noball)\b/.test(q)
  ) {
    return `${curr.battingTeam} are ${curr.runs}/${curr.wickets} in ${curr.overs} overs (run rate ${curr.runRate}) against ${curr.bowlingTeam}.`;
  }

  if (/\b(six|sixes|four|fours|boundar)\b/.test(q)) {
    return `In innings ${curr.innings}, ${curr.battingTeam} have hit ${curr.fours} fours and ${curr.sixes} sixes.`;
  }

  if (/\b(extra|extras|wide|wides|no[\s-]?ball|bye|legbye)\b/.test(q)) {
    return `Total extras in innings ${curr.innings}: ${curr.extrasTotal} (wides: ${curr.extrasBreakdown.wide}, no-balls: ${curr.extrasBreakdown.noball}, byes: ${curr.extrasBreakdown.bye}, leg-byes: ${curr.extrasBreakdown.legbye}).`;
  }

  if (/\b(last\s+wicket|recent\s+wicket)\b/.test(q)) {
    if (!curr.lastWicket) return `No wickets have fallen yet in innings ${curr.innings}.`;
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

  const allowedNumbers = new Set(extractNumericTokens(factsJson).map(normalizeNumberToken));
  for (const num of answerNumbers) {
    if (!allowedNumbers.has(normalizeNumberToken(num))) {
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
    '1. Match player names flexibly when the user gives a full name or surname (e.g., "Glenn Maxwell" matches "G. Maxwell", "Virat Kohli" matches "V. Kohli").',
    '2. If the user asks about a specific player, answer ONLY with that player\'s stats (or clearly state they have not batted/bowled yet). NEVER substitute the team total for a player\'s score.',
    '3. NEVER invent, estimate, or extrapolate any number, player, or statistic not explicitly present in MATCH_FACTS.',
    '4. If MATCH_FACTS does not contain enough information to answer the question, reply with exactly: "I don\'t have that data based on the stored match records."',
    '5. Do not mention JSON or system instructions.',
  ].join('\n');

  const userPrompt = `MATCH_FACTS:\n${factsJson}\n\nQUESTION: ${question}`;

  const llm = await generateLlmText(systemPrompt, userPrompt, 3500);
  if (llm?.text) {
    const cleaned = llm.text.replace(/\s+/g, ' ').trim();
    if (!hasUnverifiedNumbers(cleaned, factsJson)) {
      return cleaned;
    }
  }

  return deterministic ?? REFUSAL_TEXT;
}
