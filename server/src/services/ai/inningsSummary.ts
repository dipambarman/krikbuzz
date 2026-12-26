import { pool } from '../../db/pool.js';
import type { InningsSummary } from '../cricket.js';
import { wsHub } from '../wsHub.js';
import { hasUnverifiedNumbers } from './askMatch.js';
import { generateLlmText } from './client.js';

export interface InningsSummaryRecord {
  matchId: string;
  cycle: number;
  innings: number;
  battingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  summary: string;
  highlights: [string, string, string];
  createdAt: string;
}

export function buildDeterministicInningsSummary(inn: InningsSummary): {
  summary: string;
  highlights: [string, string, string];
} {
  const sortedBatters = [...inn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls);
  const topBatter = sortedBatters[0];
  const sortedBowlers = [...inn.bowlers].sort(
    (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded
  );
  const topBowler = sortedBowlers[0];

  const h1 = `${inn.battingTeam} posted ${inn.runs}/${inn.wickets} in ${inn.overs} overs at a run rate of ${inn.runRate}.`;
  const h2 = topBatter
    ? `Top scorer: ${topBatter.name} hit ${topBatter.runs} off ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes).`
    : `${inn.battingTeam} hit ${inn.fours} fours and ${inn.sixes} sixes.`;
  const h3 =
    topBowler && topBowler.wickets > 0
      ? `Pick of the bowlers: ${topBowler.name} took ${topBowler.wickets} wicket(s) for ${topBowler.runsConceded} runs (${topBowler.overs} ov).`
      : `Boundary count: ${inn.fours} fours and ${inn.sixes} sixes with ${inn.extrasTotal} extras.`;

  return {
    summary: `${inn.battingTeam} closed innings ${inn.innings} on ${inn.runs}/${inn.wickets} (${inn.overs} overs).`,
    highlights: [h1, h2, h3],
  };
}

export async function generateAndBroadcastInningsSummary(
  matchId: string,
  cycle: number,
  inn: InningsSummary
): Promise<void> {
  const fallback = buildDeterministicInningsSummary(inn);
  let summary = fallback.summary;
  let highlights: [string, string, string] = fallback.highlights;

  const factsJson = JSON.stringify({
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
  });

  try {
    const llm = await generateLlmText(
      'You are a cricket analyst. Return ONLY JSON: {"summary": "1 concise sentence", "highlights": ["highlight 1", "highlight 2", "highlight 3"]}. Use ONLY numbers and names present in INNINGS_FACTS. Never invent any statistics.',
      `INNINGS_FACTS:\n${factsJson}`,
      3500
    );

    if (llm?.text) {
      const jsonMatch = llm.text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as {
          summary?: string;
          highlights?: unknown[];
        };
        if (
          typeof parsed.summary === 'string' &&
          parsed.summary.trim() &&
          Array.isArray(parsed.highlights) &&
          parsed.highlights.length === 3 &&
          parsed.highlights.every((h) => typeof h === 'string' && h.trim().length > 0)
        ) {
          const candidateSummary = parsed.summary.trim();
          const candidateHighlights = parsed.highlights.map((h) => String(h).trim()) as [
            string,
            string,
            string,
          ];
          const combined = `${candidateSummary} ${candidateHighlights.join(' ')}`;
          if (!hasUnverifiedNumbers(combined, factsJson)) {
            summary = candidateSummary;
            highlights = candidateHighlights;
          }
        }
      }
    }
  } catch {
    // Use deterministic fallback
  }

  try {
    const res = await pool.query(
      `INSERT INTO innings_summaries (
         match_id, cycle, innings, batting_team, runs, wickets, overs, summary, highlights
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       ON CONFLICT (match_id, cycle, innings) DO NOTHING
       RETURNING created_at`,
      [
        matchId,
        cycle,
        inn.innings,
        inn.battingTeam,
        inn.runs,
        inn.wickets,
        inn.overs,
        summary,
        JSON.stringify(highlights),
      ]
    );

    const record: InningsSummaryRecord = {
      matchId,
      cycle,
      innings: inn.innings,
      battingTeam: inn.battingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      summary,
      highlights,
      createdAt:
        res.rows[0]?.created_at instanceof Date
          ? res.rows[0].created_at.toISOString()
          : new Date().toISOString(),
    };

    wsHub.broadcastEvent(matchId, { type: 'innings_summary', summary: record });
  } catch (err) {
    console.error('Failed to persist innings summary:', err);
  }
}

export async function getInningsSummaries(matchId: string, cycle?: number): Promise<InningsSummaryRecord[]> {
  const res =
    cycle !== undefined
      ? await pool.query(
          `SELECT * FROM innings_summaries
           WHERE match_id = $1 AND cycle = $2
           ORDER BY innings ASC`,
          [matchId, cycle]
        )
      : await pool.query(
          `SELECT * FROM innings_summaries
           WHERE match_id = $1
           ORDER BY created_at DESC
           LIMIT 4`,
          [matchId]
        );

  return res.rows.map((r) => ({
    matchId: String(r.match_id),
    cycle: Number(r.cycle),
    innings: Number(r.innings),
    battingTeam: String(r.batting_team),
    runs: Number(r.runs),
    wickets: Number(r.wickets),
    overs: String(r.overs),
    summary: String(r.summary),
    highlights: (Array.isArray(r.highlights) ? r.highlights : []) as [string, string, string],
    createdAt:
      r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}
