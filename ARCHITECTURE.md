# Krikbuzz Live — Architecture & Engineering Decisions

## 1. System Overview

Krikbuzz Live runs as a single long-lived Node.js process (`Express` + `ws`) backed by PostgreSQL:
- **Source of truth**: PostgreSQL stores users, matches, sequenced deliveries (`balls`), predictions, and chat messages.
- **500+ User In-Memory Cache & Single-Flight Warmup**: `matchCache` (`server/src/services/matchCache.ts`) caches the active match summary, latest 2,000 deliveries, leaderboard, and recent chat in RAM with single-flight promise deduplication. Reads (`/api/matches`, `/balls?since`, `/leaderboard`, `/chat`, and WS replay covered by the buffer) serve in `< 1ms` without hammering PostgreSQL during connection spikes.
- **Atomic Over-Lock & Auth Hardening**: `POST /predictions` uses an atomic `INSERT ... SELECT ... WHERE NOT EXISTS (SELECT 1 FROM balls ...)` so concurrent balls cannot race past over locking. JWTs pin `HS256` and `requireAdmin` double-checks `users.role` in PostgreSQL.
- **Monotonic sequence**: `balls.seq` uses a PostgreSQL `BIGINT` sequence (`balls_seq`) that strictly increments across innings and `demo` loop restarts and never resets.
- **Sub-second fan-out**: When a ball is created, it is persisted once, serialized to JSON **once**, and broadcast synchronously in memory to all connected WebSocket clients in that match room (with `512 KB` slow-consumer backpressure protection) before async AI commentary is triggered.

---

## 2. How a Reconnecting Fan Gets Missed Balls (Without Gaps or Duplicates)

A naive reconnect implementation ("query DB for `seq > since`, send rows, then subscribe to live broadcasts") has a classic race condition: any live ball created *during* the async DB query is either missed or delivered before the replay finishes.

`WsHub` (`server/src/services/wsHub.ts`) eliminates this race:

1. **Register & Buffer First**: On `upgrade` to `/ws?matchId=<id>&since=<seq>`, the socket is immediately added to the match room in `state = 'replaying'` with a per-client `buffer = []` **before** querying PostgreSQL.
2. **Buffer Live Events During Replay**: While `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC` is in flight, `broadcastBall()` pushes incoming live balls (`{ seq, payload }`) into `client.buffer` instead of writing to the socket.
3. **Send Replay & Track High-Water Mark**: Every replayed DB row is sent in order while tracking `maxReplayedSeq`.
4. **Deduplicate & Drain Synchronously**: Once replay completes, `client.buffer` is drained synchronously in the single Node.js event-loop tick: any buffered ball with `seq <= maxReplayedSeq` is dropped (deduplication), any `seq > maxReplayedSeq` is sent in order, and `client.state` switches to `'live'`.
5. **Client Backoff**: The React hook (`client/src/ws/useMatchSocket.ts`) tracks `lastSeenSeqRef`, listens to browser `online`/`offline` events, and reconnects with exponential backoff (`500ms * 2^attempt`, capped at `10s` + jitter).

---

## 3. How We Stop the AI From Inventing Stats

### Ball-by-Ball Commentary
- **Non-blocking**: Commentary never sits on the critical path of `broadcastBall()`. It runs asynchronously via `scheduleBallCommentary(ball)`, persists to `balls.commentary`, and emits `{ type: "commentary", seq, commentary }` afterwards.
- **Single-ball scope**: The LLM prompt receives **only** the single delivery JSON (`batter`, `bowler`, `runsOffBat`, `extrasType`, `isWicket`, etc.), never match totals or career stats.
- **Timeout & fallback**: A `2500ms` `AbortController` timeout falls back immediately to `generateFallbackCommentary(ball)`.

### "Ask the Match" Grounded Q&A
Implemented in `server/src/services/ai/askMatch.ts` with three defense layers:
1. **Out-of-Scope Pre-Gate**: Questions asking for external/unstored data (weather, pitch report, salaries, career averages, betting odds, umpires) are immediately refused (`"I don't have that data based on the stored match records."`) without calling the LLM.
2. **Deterministic Fact Aggregation**: Backend code computes exact scores, wickets, overs, run rate, boundaries, extras, top scorer, top bowler, and recent balls directly from PostgreSQL and passes only that JSON payload to the LLM.
3. **Post-Generation Numeric Guardrail**: `hasUnverifiedNumbers()` extracts every numeric token from the LLM response and verifies each one exists in the `MATCH_FACTS` JSON. If the LLM fabricates any number, the response is discarded and replaced by the deterministic fact responder or refusal.

---

## 4. What Breaks First at 100,000 Concurrent Fans (and Scaling Path)

At **100,000 concurrent fans** on a single Node.js instance, bottlenecks fail in this order:

1. **OS File Descriptors & Socket Memory (~20k–65k connections)**:
   - Default Linux `ulimit -n` (often 1024–4096) and per-socket TLS/TCP/WS buffers (~10–30 KB/conn → 1–3 GB RAM) exhaust before CPU does.
2. **Single-Thread Fan-Out Loop Latency**:
   - Calling `ws.send()` synchronously across 100,000 sockets for every ball blocks the Node.js event loop (`~100ms–500ms+` per broadcast), causing backpressure, slow-consumer buffer bloat, and missed `< 1s` SLAs under bursty chat/commentary events.
3. **Reconnect Storm on PostgreSQL**:
   - If a deploy or network blip drops 100,000 clients simultaneously, 100,000 concurrent `SELECT * FROM balls WHERE seq > $2` queries immediately saturate the `pg` pool (`max: 25`) and PostgreSQL CPU.

### Scaling Architecture Beyond Round 2
- **Horizontal WS Fleet + Redis Pub/Sub (G1 — Implemented in `server/src/services/wsHub.ts`)**: Run `N` stateless WS gateway instances behind an L7 load balancer with `REDIS_URL` set. Simulator/chat writes fan out locally and publish once to `krikbuzz:ws:<matchId>` so peer gateways fan out to their connected sockets while ignoring self-originated messages.
- **In-Memory Ring Buffer for Reconnects**: Cache the last 200 balls per live match in Redis (or gateway RAM) so 99% of brief reconnects replay without touching PostgreSQL.
- **Jittered Reconnect & Read Replicas**: Add randomized reconnect jitter on clients and route cold `GET /balls` / leaderboard reads to Postgres read replicas.
- **Backpressure Protection**: Drop/close stalled sockets whose `ws.bufferedAmount` exceeds a safe threshold so slow consumers never OOM the gateway.
