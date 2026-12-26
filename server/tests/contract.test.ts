import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { initSchema, pool } from '../src/db/pool.js';
import { seedDatabase } from '../src/db/seed.js';
import { resetRateLimits } from '../src/middleware/rateLimit.js';
import { matchCache } from '../src/services/matchCache.js';
import { emitNextBall } from '../src/services/simulator.js';
import { wsHub } from '../src/services/wsHub.js';

let server: http.Server;
let baseUrl = '';
let wsBaseUrl = '';
let dbAvailable = false;

async function jsonFetch(path: string, options: RequestInit = {}, token?: string) {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

before(async () => {
  try {
    await pool.query('SELECT 1');
    dbAvailable = true;
  } catch (err) {
    console.warn(
      'Skipping integration contract tests (PostgreSQL unreachable at DATABASE_URL):',
      (err as Error).message
    );
    return;
  }

  await initSchema();
  await seedDatabase();
  await matchCache.warmAllMatches();
  resetRateLimits();

  const app = createApp();
  server = http.createServer(app);
  wsHub.attach(server);

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', 1024, () => resolve());
  });
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
});

const openSockets = new Set<WebSocket>();

function trackSocket(ws: WebSocket): WebSocket {
  openSockets.add(ws);
  ws.on('close', () => openSockets.delete(ws));
  return ws;
}

after(async () => {
  for (const ws of openSockets) {
    ws.terminate();
  }
  openSockets.clear();
  if (dbAvailable) {
    wsHub.close();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  // Wait briefly for any fire-and-forget commentary DB update before closing pool
  await new Promise((r) => setTimeout(r, 300));
  await pool.end();
});

test('full API contract, 500-client WS fan-out, HTTP burst, reconnect replay, predictions, chat & AI Q&A', async (t) => {
  if (!dbAvailable) {
    t.skip('PostgreSQL is not reachable at DATABASE_URL');
    return;
  }

  // 1. Health check
  const health = await jsonFetch('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { status: 'ok' });

  // 2. Auth signup (role injection ignored) & duplicate rejection
  const uniqueSuffix = Date.now();
  const fanEmail = `fan_${uniqueSuffix}@example.com`;
  const fan2Email = `fan2_${uniqueSuffix}@example.com`;

  const signup1 = await jsonFetch('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      email: fanEmail,
      password: 'Password123!',
      name: 'Contract Fan',
      role: 'admin',
    }),
  });
  assert.equal(signup1.status, 201);
  assert.ok(signup1.body.token);
  assert.equal(signup1.body.user.role, 'fan');
  const fanToken = signup1.body.token as string;

  const dupSignup = await jsonFetch('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail, password: 'Password123!', name: 'Dup' }),
  });
  assert.equal(dupSignup.status, 409);

  const signup2 = await jsonFetch('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: fan2Email, password: 'Password123!', name: 'Second Fan' }),
  });
  assert.equal(signup2.status, 201);
  const fan2Token = signup2.body.token as string;

  // 3. Login as seeded admin & role check on /simulate
  const adminLogin = await jsonFetch('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: env.adminEmail, password: env.adminPassword }),
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.body.user.role, 'admin');
  const adminToken = adminLogin.body.token as string;

  const unauthSim = await jsonFetch('/api/matches/demo/simulate', { method: 'POST' });
  assert.equal(unauthSim.status, 401);

  const fanSim = await jsonFetch('/api/matches/demo/simulate', { method: 'POST' }, fanToken);
  assert.equal(fanSim.status, 403);

  const adminSim = await jsonFetch('/api/matches/demo/simulate', { method: 'POST' }, adminToken);
  assert.equal(adminSim.status, 200);
  assert.ok(adminSim.body.ball?.seq > 0);

  const meValid = await jsonFetch('/api/auth/me', {}, adminToken);
  assert.equal(meValid.status, 200);
  assert.equal(meValid.body.user.role, 'admin');

  const meTampered = await jsonFetch('/api/auth/me', {}, `${adminToken}tamper`);
  assert.equal(meTampered.status, 401);

  // 4. GET /api/matches and /balls?since=
  const matchesRes = await jsonFetch('/api/matches');
  assert.equal(matchesRes.status, 200);
  const demoMatch = (matchesRes.body.matches as Array<{ id: string }>).find((m) => m.id === 'demo');
  assert.ok(demoMatch);

  const ballsBefore = await jsonFetch('/api/matches/demo/balls?since=0');
  assert.equal(ballsBefore.status, 200);
  const latestSeq = ballsBefore.body.balls.at(-1).seq as number;

  // 5. 500 concurrent WebSocket clients + concurrent HTTP burst (served cleanly within < 1 second)
  const clientCount = 500;
  const sockets: WebSocket[] = [];
  const receivedPromises: Array<Promise<{ seq: number; receivedAt: number }>> = [];
  const wsTimeouts: NodeJS.Timeout[] = [];

  for (let batchStart = 0; batchStart < clientCount; batchStart += 50) {
    const batchOpenPromises: Array<Promise<void>> = [];
    const batchEnd = Math.min(clientCount, batchStart + 50);
    for (let i = batchStart; i < batchEnd; i += 1) {
      const ws = trackSocket(new WebSocket(`${wsBaseUrl}/ws?matchId=demo`));
      sockets.push(ws);
      batchOpenPromises.push(
        new Promise<void>((resolve, reject) => {
          ws.once('open', () => resolve());
          ws.once('error', reject);
        })
      );
      receivedPromises.push(
        new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error(`Client ${i} timed out`)), 10000);
          wsTimeouts.push(timeout);
          ws.on('message', (raw) => {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'ball' && msg.seq > latestSeq) {
              clearTimeout(timeout);
              resolve({ seq: msg.seq, receivedAt: Date.now() });
            }
          });
        })
      );
    }
    await Promise.all(batchOpenPromises);
  }

  // Concurrent HTTP read burst while all 500 WS clients are connected live
  const httpBurst = await Promise.all(
    Array.from({ length: 150 }, (_, idx) => {
      const path =
        idx % 3 === 0
          ? '/api/matches'
          : idx % 3 === 1
            ? `/api/matches/demo/balls?since=${Math.max(0, latestSeq - 10)}`
            : '/api/matches/demo/leaderboard';
      return jsonFetch(path);
    })
  );
  for (const r of httpBurst) {
    assert.equal(r.status, 200);
  }

  const simFor500 = await jsonFetch('/api/matches/demo/simulate', { method: 'POST' }, adminToken);
  assert.equal(simFor500.status, 200);
  const targetSeq = simFor500.body.ball.seq as number;

  const deliveries = await Promise.all(receivedPromises);
  for (const t of wsTimeouts) clearTimeout(t);
  const recvTimes = deliveries.map((d) => d.receivedAt);
  const fanOutSpreadMs = Math.max(...recvTimes) - Math.min(...recvTimes);
  for (const d of deliveries) {
    assert.equal(d.seq, targetSeq);
  }
  assert.ok(fanOutSpreadMs < 1000, `Expected <1000ms WS fan-out spread across 500 clients, got ${fanOutSpreadMs}ms`);
  for (const ws of sockets) ws.close();

  // 6. Reconnect replay with since=<seq> + concurrent live ball (no gaps, no duplicates)
  const missed1 = await emitNextBall('demo');
  const missed2 = await emitNextBall('demo');
  assert.ok(missed1 && missed2);

  const replayedSeqs: number[] = [];
  const replayWs = trackSocket(new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=${targetSeq}`));

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Replay WS timed out')), 4000);
    replayWs.on('open', () => {
      // Trigger a concurrent live ball while replay is running/draining
      void emitNextBall('demo');
    });
    replayWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ball') {
        replayedSeqs.push(msg.seq);
        if (replayedSeqs.length >= 3) {
          clearTimeout(timeout);
          resolve();
        }
      }
    });
    replayWs.on('error', reject);
  });
  replayWs.close();

  assert.equal(new Set(replayedSeqs).size, replayedSeqs.length, 'Duplicate seq detected on replay');
  for (let i = 1; i < replayedSeqs.length; i += 1) {
    assert.ok(replayedSeqs[i] > replayedSeqs[i - 1], 'Replay seq not strictly increasing');
  }
  assert.ok(replayedSeqs.includes(missed1.ball.seq));
  assert.ok(replayedSeqs.includes(missed2.ball.seq));

  // 7. Predictions: submit, duplicate rejection, lock when over starts, scoring & leaderboard
  const matchInfo = await jsonFetch('/api/matches/demo');
  const openTarget = matchInfo.body.match.openPredictionTarget as { innings: number; over: number };

  const predOk = await jsonFetch(
    '/api/matches/demo/predictions',
    {
      method: 'POST',
      body: JSON.stringify({ innings: openTarget.innings, over: openTarget.over, bucket: '6-10' }),
    },
    fanToken
  );
  assert.equal(predOk.status, 201);

  const predDup = await jsonFetch(
    '/api/matches/demo/predictions',
    {
      method: 'POST',
      body: JSON.stringify({ innings: openTarget.innings, over: openTarget.over, bucket: '0-5' }),
    },
    fanToken
  );
  assert.equal(predDup.status, 409);

  // Advance simulation until that predicted over starts and completes
  for (let step = 0; step < 14; step += 1) {
    const res = await jsonFetch('/api/matches/demo/simulate', { method: 'POST' }, adminToken);
    if (res.body.ball.innings === openTarget.innings && res.body.ball.over === openTarget.over) {
      // Once the over has started, fan2 trying to predict it must be rejected as locked
      const lockedAttempt = await jsonFetch(
        '/api/matches/demo/predictions',
        {
          method: 'POST',
          body: JSON.stringify({ innings: openTarget.innings, over: openTarget.over, bucket: '11+' }),
        },
        fan2Token
      );
      assert.equal(lockedAttempt.status, 409);
    }
    const checkBoard = await jsonFetch('/api/matches/demo/leaderboard');
    const meOnBoard = (checkBoard.body.leaderboard as Array<{ name: string }>).find(
      (e) => e.name === 'Contract Fan'
    );
    if (meOnBoard) break;
  }

  const leaderboardRes = await jsonFetch('/api/matches/demo/leaderboard');
  assert.equal(leaderboardRes.status, 200);
  assert.ok(Array.isArray(leaderboardRes.body.leaderboard));
  assert.ok(leaderboardRes.body.leaderboard.length >= 1);

  // 8. Chat moderation (422) & rate limit (5 per 10s -> 429)
  const abuseChat = await jsonFetch(
    '/api/matches/demo/chat',
    { method: 'POST', body: JSON.stringify({ text: 'You are an idiot!' }) },
    fan2Token
  );
  assert.equal(abuseChat.status, 422);

  for (let i = 0; i < 5; i += 1) {
    const okChat = await jsonFetch(
      '/api/matches/demo/chat',
      { method: 'POST', body: JSON.stringify({ text: `Great shot #${i + 1}!` }) },
      fanToken
    );
    assert.equal(okChat.status, 201);
  }
  const limitedChat = await jsonFetch(
    '/api/matches/demo/chat',
    { method: 'POST', body: JSON.stringify({ text: 'Sixth message should hit 429' }) },
    fanToken
  );
  assert.equal(limitedChat.status, 429);

  // 9. Ask the match (grounded answer + out-of-scope refusal)
  const askTop = await jsonFetch(
    '/api/matches/demo/ask',
    { method: 'POST', body: JSON.stringify({ question: 'Who is the top scorer?' }) },
    fanToken
  );
  assert.equal(askTop.status, 200);
  assert.equal(typeof askTop.body.answer, 'string');
  assert.ok(askTop.body.answer.length > 5);

  const askWeather = await jsonFetch(
    '/api/matches/demo/ask',
    { method: 'POST', body: JSON.stringify({ question: 'What is the weather forecast?' }) },
    fanToken
  );
  assert.equal(askWeather.status, 200);
  assert.match(askWeather.body.answer, /don't have that data/i);
});
