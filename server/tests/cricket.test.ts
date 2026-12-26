import assert from 'node:assert/strict';
import test from 'node:test';
import {
  answerFromFactsDeterministically,
  hasUnverifiedNumbers,
} from '../src/services/ai/askMatch.js';
import { generateFallbackCommentary } from '../src/services/ai/commentary.js';
import { checkKeywordModeration } from '../src/services/ai/moderation.js';
import { buildDeterministicInningsSummary } from '../src/services/ai/inningsSummary.js';
import { WsHub } from '../src/services/wsHub.js';
import {
  buildMatchSummary,
  calculateRunRate,
  computeInningsSummary,
  formatOvers,
  isLegalDelivery,
  type BallRecord,
  type MatchRow,
} from '../src/services/cricket.js';
import { runsToBucket, scorePredictionBucket } from '../src/services/predictions.js';

function makeBall(overrides: Partial<BallRecord> & { seq: number }): BallRecord {
  return {
    matchId: 'demo',
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    batter: 'V. Kohli',
    bowler: 'M. Starc',
    runsOffBat: 0,
    extrasType: null,
    extrasRuns: 0,
    totalRuns: (overrides.runsOffBat ?? 0) + (overrides.extrasRuns ?? 0),
    isWicket: false,
    wicketType: null,
    isLegal: true,
    commentary: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

test('legal-ball counting and overs math ignore wides and noballs', () => {
  assert.equal(isLegalDelivery(null), true);
  assert.equal(isLegalDelivery('bye'), true);
  assert.equal(isLegalDelivery('legbye'), true);
  assert.equal(isLegalDelivery('wide'), false);
  assert.equal(isLegalDelivery('noball'), false);

  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(14), '2.2');
});

test('run rate calculation handles zero legal balls and extras accurately', () => {
  assert.equal(calculateRunRate(5, 0), 0);
  assert.equal(calculateRunRate(12, 6), 12);
  assert.equal(calculateRunRate(15, 9), 10);

  const balls: BallRecord[] = [
    makeBall({ seq: 1, runsOffBat: 4, ballInOver: 1 }),
    makeBall({ seq: 2, extrasType: 'wide', extrasRuns: 1, isLegal: false, ballInOver: 1 }),
    makeBall({ seq: 3, runsOffBat: 6, extrasType: 'noball', extrasRuns: 1, isLegal: false, ballInOver: 1 }),
    makeBall({ seq: 4, runsOffBat: 1, ballInOver: 2 }),
    makeBall({ seq: 5, extrasType: 'legbye', extrasRuns: 1, ballInOver: 3 }),
  ];

  const summary = computeInningsSummary(1, 'India XI', 'Australia XI', balls);
  assert.equal(summary.runs, 14);
  assert.equal(summary.legalBalls, 3);
  assert.equal(summary.overs, '0.3');
  assert.equal(summary.runRate, 28);
  assert.equal(summary.fours, 1);
  assert.equal(summary.sixes, 1);
  assert.equal(summary.extrasTotal, 3);
});

test('prediction bucket mapping and adjacent scoring rules (10 / 3 / 0)', () => {
  assert.equal(runsToBucket(0), '0-5');
  assert.equal(runsToBucket(5), '0-5');
  assert.equal(runsToBucket(6), '6-10');
  assert.equal(runsToBucket(10), '6-10');
  assert.equal(runsToBucket(11), '11+');

  assert.equal(scorePredictionBucket('0-5', 4), 10);
  assert.equal(scorePredictionBucket('0-5', 8), 3);
  assert.equal(scorePredictionBucket('0-5', 14), 0);

  assert.equal(scorePredictionBucket('6-10', 8), 10);
  assert.equal(scorePredictionBucket('6-10', 2), 3);
  assert.equal(scorePredictionBucket('6-10', 12), 3);

  assert.equal(scorePredictionBucket('11+', 15), 10);
  assert.equal(scorePredictionBucket('11+', 7), 3);
  assert.equal(scorePredictionBucket('11+', 3), 0);
});

test('AI grounded Q&A numeric guardrails detect invented statistics', () => {
  const matchRow: MatchRow = {
    id: 'demo',
    team_a: 'India XI',
    team_b: 'Australia XI',
    status: 'live',
    current_innings: 1,
    current_cycle: 1,
    overs_per_innings: 5,
  };
  const balls: BallRecord[] = [
    makeBall({ seq: 1, runsOffBat: 4, ballInOver: 1 }),
    makeBall({ seq: 2, runsOffBat: 6, ballInOver: 2 }),
  ];
  const summary = buildMatchSummary(matchRow, balls);
  const factsJson = JSON.stringify(summary);

  assert.equal(hasUnverifiedNumbers('V. Kohli has 10 runs off 2 balls.', factsJson), false);
  assert.equal(hasUnverifiedNumbers('V. Kohli has strike rate 500.0.', factsJson), false);
  assert.equal(hasUnverifiedNumbers('V. Kohli has 99 runs off 2 balls.', factsJson), true);

  const det = answerFromFactsDeterministically('Who is the top scorer?', summary, balls);
  assert.ok(det && det.includes('V. Kohli') && det.includes('10'));
});

test('Ask the Match handles player-specific, team-specific, and unknown-player queries accurately', () => {
  const matchRow: MatchRow = {
    id: 'demo',
    team_a: 'India XI',
    team_b: 'Australia XI',
    status: 'live',
    current_innings: 2,
    current_cycle: 1,
    overs_per_innings: 50,
  };
  const balls: BallRecord[] = [
    makeBall({ seq: 1, innings: 1, batter: 'V. Kohli', bowler: 'M. Starc', runsOffBat: 4, ballInOver: 1 }),
    makeBall({ seq: 2, innings: 1, batter: 'V. Kohli', bowler: 'M. Starc', runsOffBat: 6, ballInOver: 2 }),
    makeBall({
      seq: 3,
      innings: 2,
      batter: 'G. Maxwell',
      bowler: 'J. Bumrah',
      runsOffBat: 6,
      ballInOver: 1,
    }),
    makeBall({
      seq: 4,
      innings: 2,
      batter: 'G. Maxwell',
      bowler: 'J. Bumrah',
      runsOffBat: 4,
      isWicket: true,
      wicketType: 'bowled',
      ballInOver: 2,
    }),
  ];
  const summary = buildMatchSummary(matchRow, balls);

  const maxwellScore = answerFromFactsDeterministically('Glenn Maxwell score', summary, balls);
  assert.ok(maxwellScore && maxwellScore.includes('G. Maxwell') && maxwellScore.includes('10 run(s)'));

  const smithScore = answerFromFactsDeterministically('Steve Smith score', summary, balls);
  assert.ok(smithScore && smithScore.includes('S. Smith') && smithScore.includes('has not batted yet'));

  const bumrahWickets = answerFromFactsDeterministically('Jasprit Bumrah wickets', summary, balls);
  assert.ok(bumrahWickets && bumrahWickets.includes('J. Bumrah') && bumrahWickets.includes('1 wicket(s)'));

  const indiaScore = answerFromFactsDeterministically('India score', summary, balls);
  assert.ok(indiaScore && indiaScore.includes('India XI') && indiaScore.includes('10/0'));

  const unknownPlayer = answerFromFactsDeterministically('MS Dhoni score', summary, balls);
  assert.ok(unknownPlayer && /don't have that data/i.test(unknownPlayer));
});

test('keyword moderation blocks abuse and commentary fallback stays crisp', () => {
  assert.equal(checkKeywordModeration('What a six by Kohli!'), null);
  assert.equal(checkKeywordModeration('You are an idiot')?.allowed, false);

  const line = generateFallbackCommentary(
    makeBall({ seq: 7, runsOffBat: 6, batter: 'S. Yadav', bowler: 'P. Cummins', over: 2, ballInOver: 1 })
  );
  assert.ok(line.includes('S. Yadav') && line.includes('P. Cummins') && line.includes('SIX'));
});

test('G2 AI innings summary fallback builds 3 grounded highlights', () => {
  const balls: BallRecord[] = [
    makeBall({ seq: 1, runsOffBat: 4, batter: 'V. Kohli', bowler: 'M. Starc', ballInOver: 1 }),
    makeBall({ seq: 2, runsOffBat: 6, batter: 'V. Kohli', bowler: 'M. Starc', ballInOver: 2 }),
    makeBall({
      seq: 3,
      runsOffBat: 0,
      isWicket: true,
      wicketType: 'bowled',
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      ballInOver: 3,
    }),
  ];
  const inn = computeInningsSummary(1, 'India XI', 'Australia XI', balls);
  const { summary, highlights } = buildDeterministicInningsSummary(inn);
  assert.ok(summary.includes('10/1'));
  assert.equal(highlights.length, 3);
  assert.ok(highlights[1].includes('V. Kohli'));
  assert.ok(highlights[2].includes('M. Starc'));
});

test('G1 WsHub pub/sub transport relays broadcasts across two hub instances without self-echo', () => {
  const hubA = new WsHub();
  const hubB = new WsHub();

  const relayedToB: string[] = [];
  hubA.setPubSubTransport({
    publish: (_channel, raw) => {
      // Simulate Redis delivering to both instances; hubA must ignore its own origin
      hubA.handlePubSubMessage(raw);
      hubB.handlePubSubMessage(raw);
      relayedToB.push(raw);
    },
  });

  const ball = makeBall({ seq: 42, runsOffBat: 4 });
  hubA.broadcastBall(ball);
  assert.equal(relayedToB.length, 1);
  const parsed = JSON.parse(relayedToB[0]);
  assert.equal(parsed.matchId, 'demo');
  assert.equal(parsed.seq, 42);
  hubA.close();
  hubB.close();
});
