# Krikbuzz Live — Architecture & Engineering Decisions

## 1. System Architecture & Diagram

```mermaid
flowchart LR
    Client["React Mobile-First PWA (Vite)"]
    API["Express REST API"]
    Cache["matchCache (RAM Ring Buffer)"]
    WSHub["WebSocket Hub (/ws)"]
    Sim["Demo Simulator (2.5s tick)"]
    DB[("PostgreSQL (Neon / Docker)")]
    AI["LLM Wrapper (Gemini / Groq + Fallbacks)"]
    Redis[("Optional Redis Pub/Sub (G1)")]

    Client -->|"HTTP + Bearer JWT"| API
    Client <-->|"WS ?matchId&since"| WSHub
    API --> Cache
    API --> DB
    Sim -->|"1. Persist ball (monotonic seq)"| DB
    Sim -->|"2. Update RAM + broadcast <1s"| Cache
    Sim --> WSHub
    Sim -->|"3. Async commentary & summary"| AI
    AI -->|"4. Update DB & emit event"| WSHub
    API -->|"Moderation & Grounded Q&A"| AI
    WSHub <-->|"Cross-instance fan-out"| Redis
```

Krikbuzz Live runs as a single long-lived Node.js process (`Express` + `ws`) backed by PostgreSQL:
- **Source of truth**: PostgreSQL stores users, matches, sequenced deliveries (`balls`), predictions, and chat messages.
- **500+ User In-Memory Cache & Single-Flight Warmup**: `matchCache` (`server/src/services/matchCache.ts`) caches the active match summary, latest 2,000 deliveries, leaderboard, and recent chat in RAM with single-flight promise deduplication. Reads (`/api/matches`, `/balls?since`, `/leaderboard`, `/chat`, and WS replay covered by the buffer) serve in `< 1ms` without hammering PostgreSQL during connection spikes.
- **Atomic Over-Lock & Auth Hardening**: `POST /predictions` uses an atomic `INSERT ... SELECT ... WHERE NOT EXISTS (SELECT 1 FROM balls ...)` so concurrent balls cannot race past over locking. JWTs pin `HS256` and `requireAdmin` double-checks `users.role` in PostgreSQL.
- **Monotonic sequence**: `balls.seq` uses a PostgreSQL `BIGINT` sequence (`balls_seq`) that strictly increments across innings and `demo` loop restarts and never resets.
- **Sub-second fan-out**: When a ball is created, it is persisted once, serialized to JSON **once**, and broadcast synchronously in memory to all connected WebSocket clients in that match room (with `512 KB` slow-consumer backpressure protection) before async AI commentary is triggered.

---

## 2. Data Model

PostgreSQL schema (`server/src/db/schema.sql`) with global `BIGINT` sequence `balls_seq`:

- **`users`**: `id` (UUID PK), `email` (UNIQUE), `password_hash` (`bcryptjs`), `name`, `role` (`'fan' | 'admin'`), `created_at`.
- **`matches`**: `id` (TEXT PK, `'demo'`), `team_a`, `team_b`, `status`, `current_innings`, `current_cycle` (increments on loop restart), `overs_per_innings` (`50`), `created_at`.
- **`balls`**: `seq` (`BIGINT PK DEFAULT nextval('balls_seq')`, strictly monotonic across cycles/innings), `match_id` (FK), `cycle`, `innings`, `over_num`, `ball_in_over`, `batter`, `bowler`, `runs_off_bat`, `extras_type`, `extras_runs`, `is_wicket`, `wicket_type`, `is_legal`, `commentary`, `created_at`. Indexed on `(match_id, seq)` and `(match_id, cycle, innings, over_num)`.
- **`predictions`**: `id` (UUID PK), `user_id` (FK), `match_id` (FK), `cycle`, `innings`, `over_num`, `bucket` (`'0-5' | '6-10' | '11+'`), `points`, `locked`, `scored`, `created_at`. Unique constraint `(user_id, match_id, cycle, innings, over_num)`.
- **`chat_messages`**: `id` (UUID PK), `match_id` (FK), `user_id` (FK), `user_name`, `text`, `created_at`. Indexed on `(match_id, created_at DESC)`.
- **`innings_summaries`**: `id` (UUID PK), `match_id` (FK), `cycle`, `innings`, `batting_team`, `runs`, `wickets`, `overs`, `summary`, `highlights` (JSONB), `created_at`. Unique constraint `(match_id, cycle, innings)`.

---

## 3. How a Reconnecting Fan Gets Missed Balls (Without Gaps or Duplicates)

```mermaid
sequenceDiagram
    participant C as Reconnecting Fan
    participant WS as WSHub
    participant Cache as matchCache / Postgres

    C->>WS: Connect /ws?matchId=demo&since=100
    Note over WS: Register in room (state = replaying, buffer = [])
    WS->>Cache: Read balls WHERE seq > 100
    Note over WS: Live ball seq=103 arrives -> queued in buffer
    Cache-->>WS: Returns balls [101, 102, 103]
    WS->>C: Replay seq 101, 102, 103 (maxReplayedSeq = 103)
    Note over WS: Drain buffer synchronously: drop seq <= 103, switch to live
```

A naive reconnect implementation ("query DB for `seq > since`, send rows, then subscribe to live broadcasts") has a classic race condition: any live ball created *during* the async DB query is either missed or delivered before the replay finishes.

`WsHub` (`server/src/services/wsHub.ts`) eliminates this race:

1. **Register & Buffer First**: On `upgrade` to `/ws?matchId=<id>&since=<seq>`, the socket is immediately added to the match room in `state = 'replaying'` with a per-client `buffer = []` **before** querying PostgreSQL.
2. **Buffer Live Events During Replay**: While `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC` is in flight, `broadcastBall()` pushes incoming live balls (`{ seq, payload }`) into `client.buffer` instead of writing to the socket.
3. **Send Replay & Track High-Water Mark**: Every replayed DB row is sent in order while tracking `maxReplayedSeq`.
4. **Deduplicate & Drain Synchronously**: Once replay completes, `client.buffer` is drained synchronously in the single Node.js event-loop tick: any buffered ball with `seq <= maxReplayedSeq` is dropped (deduplication), any `seq > maxReplayedSeq` is sent in order, and `client.state` switches to `'live'`.
5. **Client Backoff**: The React hook (`client/src/ws/useMatchSocket.ts`) tracks `lastSeenSeqRef`, listens to browser `online`/`offline` events, and reconnects with exponential backoff (`500ms * 2^attempt`, capped at `10s` + jitter).

---

## 4. How We Stop the AI From Inventing Stats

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

## 5. What Breaks First at 100,000 Concurrent Fans (and Scaling Path)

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
- **Backpressure Protection**: Drop/close stalled sockets whose `ws.bufferedAmount` exceeds a safe threshold (`512 KB`) so slow consumers never OOM the gateway.

---

## 6. Key Engineering Trade-Offs

| Decision | Trade-Off & Rationale |
| :--- | :--- |
| **In-memory `matchCache` (bypassed when `REDIS_URL` is set)** | Eliminates PostgreSQL read saturation for 500+ concurrent users on a single instance (`< 1ms` reads/replays); automatically falls back to DB reads when horizontal Redis scaling is enabled so instances never serve stale state. |
| **`matches.current_cycle` + monotonic `balls_seq`** | Allows the `demo` match to loop indefinitely (50 overs × 2 innings) with clean per-cycle scoreboards and over-prediction uniqueness while guaranteeing `balls.seq` strictly increases forever. |
| **Retention pruning (`DEMO_RETENTION_BALLS=2000`)** | Keeps managed Postgres storage bounded and replay queries fast over multi-week uptime (until 31 Jan) while retaining ~80 minutes of continuous ball-by-ball history. |
| **Moderation `strict_keyword` fail-safe (default)** | If Gemini/Groq moderation times out or hits free-tier rate limits, an extended deterministic profanity/spam-link filter runs rather than blocking all legitimate fan chat (`fail_closed` is available via env config). |
| **Commentary LLM throttling (key events or `>= 12s`)** | Preserves free-tier Gemini/Groq quota for user-initiated Ask the Match & chat moderation while keeping crisp template commentary on routine balls and LLM flair on wickets/boundaries. |
