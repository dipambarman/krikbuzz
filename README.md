# Krikbuzz Live

Real-time, mobile-first cricket match centre with sub-second WebSocket fan-out, gapless reconnect replay, AI commentary, over predictions with live leaderboard, moderated fan chat, and grounded match Q&A.

- **Live App**: https://krikbuzz-6m6u.onrender.com
- **API Health**: https://krikbuzz-6m6u.onrender.com/api/health
- **Repository**: https://github.com/dipambarman/krikbuzz
- **Architecture & Scaling**: [ARCHITECTURE.md](ARCHITECTURE.md)

---

## Tech Stack

- **Frontend**: React 19, Vite, TypeScript, PWA Service Worker (`client/`)
- **Backend**: Node.js, Express, `ws` WebSocket hub, TypeScript (`server/`)
- **Database**: PostgreSQL (`pg` pool; Neon in production, Docker Compose for local dev)
- **Caching & Scaling**: In-memory write-through `matchCache` (single instance, 500+ concurrent fans) + optional `ioredis` pub/sub (`REDIS_URL`) for multi-instance fan-out
- **AI Layer**: Dual-provider wrapper (**Gemini** + **Groq**) with per-model cooldowns, strict timeouts, numeric hallucination guardrails, and deterministic fallbacks

---

## Quick Start (Local Development)

### 1. Environment Configuration
Copy [`.env.example`](.env.example) to `.env` and fill in your database and optional LLM credentials:

```bash
cp .env.example .env
```

Key variables:
- `DATABASE_URL`: PostgreSQL connection string (defaults to `docker-compose.yml` local instance).
- `PG_SSL`: Set `true` for managed cloud Postgres (Neon, Supabase, Render).
- `JWT_SECRET`: Strong random secret for signing Bearer JWTs.
- `ADMIN_EMAIL` / `ADMIN_PASSWORD`: Seeded admin credentials for `POST /api/matches/:id/simulate`.
- `GEMINI_API_KEY` and/or `GROQ_API_KEY`: Free-tier LLM keys (`LLM_PROVIDER=auto` tries Gemini then Groq, and falls back deterministically if unconfigured or slow).

### 2. Start PostgreSQL
Using Docker Compose:
```bash
docker compose up -d
```
*(Or point `DATABASE_URL` in `.env` at an existing local PostgreSQL / Neon / Supabase instance.)*

### 3. Install Dependencies
```bash
npm --prefix server install
npm --prefix client install
```

### 4. Run Backend & Frontend
In terminal 1 (API + WebSocket hub + `demo` ball simulator on `http://localhost:4000`):
```bash
npm run dev
```

In terminal 2 (React mobile-first UI on `http://localhost:5173`, proxying `/api` and `/ws` to port `4000`):
```bash
npm run dev:client
```

### 5. Production Build & Single-Process Start
```bash
npm run build
npm start
```
Express serves both the API/WebSocket server and the compiled `client/dist` static bundle on `PORT`.

---

## Running Tests

```bash
npm test
```
This runs (**9/9 passing** against Neon PostgreSQL):
- `server/tests/cricket.test.ts` — 8 unit tests for legal-ball math, extras, run rate, prediction scoring (`10 / 3 / 0`), keyword moderation, commentary fallback, G1 pub/sub relay, G2 innings summary, and AI Ask-the-Match accuracy/guardrails.
- `server/tests/contract.test.ts` — End-to-end HTTP + WebSocket contract suite (auth/roles, 500 concurrent WS clients `< 1s` fan-out + 150-request HTTP burst, reconnect replay deduplication, atomic prediction locking/scoring, chat 429/422, and grounded Q&A). *(Skips automatically if PostgreSQL is unreachable at `DATABASE_URL`.)*

---

## Test Logins

| Role | Email | Password | Capabilities |
| :--- | :--- | :--- | :--- |
| **Admin** | `admin@krikbuzz.live` | `AdminPass123!` | Fan features + `POST /api/matches/:id/simulate` (`+1 Ball` / `+6 Balls`) |
| **Fan (Seeded)** | `aarav.fan@krikbuzz.live` | `FanPass123!` | Watch live match, predict overs, chat, Ask the Match |
| **Fan (Signup)** | Any valid email | Min 6 chars | Self-register via UI or `POST /api/auth/signup` (always assigned `fan`) |

> Note: Admin credentials are idempotently synced on startup from `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment variables.

---

## Feature Status

| Requirement | Status | Implementation |
| :--- | :---: | :--- |
| **M1** Auth & Roles (`fan` / `admin`) | Complete | `bcryptjs` hashing, `HS256` Bearer JWT, DB-backed `requireAdmin` (`403` for fans) |
| **M2** Live Feed & Cricket Math | Complete | Monotonic `balls_seq`, legal-ball overs/run rate, `GET /api/matches` & `/balls?since=` |
| **M3** Realtime Fan-Out & Replay | Complete | `/ws?matchId&since`, buffer-before-replay deduplication, 500-client `< 1s` fan-out |
| **M4** Predictions & Leaderboard | Complete | `0-5` / `6-10` / `11+`, atomic DB over-lock, `10/3/0` scoring, live leaderboard |
| **M5** Moderated Fan Chat | Complete | Realtime WS broadcast, `5 msg / 10s` sliding-window (`429`), keyword + LLM moderation (`422`) |
| **M6** AI Commentary & Grounded Q&A | Complete | Async non-blocking commentary + fallback; fact-grounded Q&A with refusal & number guard |
| **M7** Product Quality & Accessibility | Complete | Mobile-first responsive UI, loading/empty/error states, keyboard nav, `aria-live` |
| **G1** Multi-Instance WS (Redis Pub/Sub) | Complete | `ioredis` adapter (`krikbuzz:ws:<matchId>`) enabled via `REDIS_URL` |
| **G2** AI Innings Summary (3 Highlights) | Complete | Persisted in `innings_summaries`, served via `/summaries` + WS `innings_summary` |
| **Bonus** PWA, Wicket Alerts & Voice Q&A | Complete | Offline scorecard (`sw.js` + `localStorage`), wicket push alerts, Web Speech voice Q&A |

---

## AI Usage Log

| Feature | Providers & Fallback | Safeguards & Logging Notes |
| :--- | :--- | :--- |
| **Ball Commentary** (`commentary.ts`) | Gemini (`gemini-flash-lite-latest` → `gemini-3-flash-preview`) → Groq (`openai/gpt-oss-20b` → `openai/gpt-oss-120b` → `qwen/qwen3.8-27b`) | Runs asynchronously after WS broadcast; `2500ms` timeout; throttled to key events (wickets/4s/6s) or `>= 12s` intervals; single-ball JSON only; template fallback on timeout/429 |
| **Chat Moderation** (`moderation.ts`) | Deterministic keyword regex → Gemini/Groq (`2000ms` timeout) | Blocks explicit abuse immediately (`422`); LLM classifies subtle abuse; `MODERATION_FAIL_MODE=strict_keyword` fallback filter if LLM is down |
| **Ask the Match** (`askMatch.ts`) | Gemini/Groq (`3500ms` timeout) + deterministic stats engine | Out-of-scope pre-gate refuses weather/salary/career questions; backend computes `MATCH_FACTS` JSON; `hasUnverifiedNumbers()` rejects hallucinated stats |
| **Innings Summary** (`inningsSummary.ts`) | Gemini/Groq (`3500ms` timeout) + deterministic 3-highlight fallback | Triggered at innings end; validated against `INNINGS_FACTS` numbers before persisting/broadcasting |

---

## API Contract Summary

| Method & Path | Auth | Notes |
| :--- | :--- | :--- |
| `GET /api/health` | Public | Returns `{ "status": "ok" }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` (`role` always `"fan"`) |
| `POST /api/auth/login` | Public | `{ email, password }` → `200 { token, user }` |
| `GET /api/matches` | Public | Lists matches including `demo` with live scoreboard & `openPredictionTarget` |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{ balls: [...] }` with `seq > since`, ordered ascending |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Emits `{ type: "ball", seq, ... }`, `commentary`, `chat`, `leaderboard` |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`); `409` if locked or duplicate |
| `GET /api/matches/:id/leaderboard` | Public | Returns `{ leaderboard: [...] }` ranked by points |
| `POST /api/matches/:id/chat` | Bearer | `{ text }`; `429` above 5 msg/10s; `422` on abuse |
| `POST /api/matches/:id/ask` | Bearer | `{ question }` → `{ answer }` grounded strictly in DB facts |
| `POST /api/matches/:id/simulate` | Admin | Advances simulation (`403` for `fan`, `401` if unauthenticated) |

---

## Documented Assumptions & Design Decisions

1. **Prediction Scoring ("10 for the right bucket, 3 for the next one")**:
   - "The next one" is interpreted as the **adjacent bucket**: `0-5` ↔ `6-10` (3 pts) and `6-10` ↔ `11+` (3 pts). `0-5` vs `11+` scores 0 pts.
2. **Over Numbering & Lock Timing**:
   - Overs are **1-indexed** (`1..50` per innings in `demo`). `GET /api/matches` exposes `openPredictionTarget: { innings, over }`.
   - Predictions lock the moment the **first ball** of `(match, cycle, innings, over)` is created (`409` thereafter).
3. **Chat Rate Limit & Moderation Fail-Safe**:
   - Rate limit uses a per-user sliding window of **5 messages per 10 seconds**, returning `HTTP 429` with `Retry-After`.
   - Moderation runs a fast deterministic keyword/regex pre-filter first, then an LLM check (`2000ms` timeout). If the LLM service fails or times out:
     - Default (`MODERATION_FAIL_MODE=strict_keyword`): fails safe by enforcing an extended deterministic abuse/spam-link blocklist so live chat remains available without letting explicit abuse through.
     - Optional (`MODERATION_FAIL_MODE=fail_closed`): rejects unverified messages with `HTTP 503`.
4. **Always-Live `demo` Simulator & Retention**:
   - `demo` emits a ball every `2500ms` (< 3s requirement) and loops indefinitely across 2-innings cycles (`50` overs/innings) by advancing `matches.current_cycle` while `balls.seq` (`BIGINT`) remains strictly monotonic forever.
   - To keep long-running managed Postgres storage bounded, balls older than the latest `2,000` deliveries are pruned periodically.
5. **Admin Account Provisioning**:
   - Seeded idempotently on server startup from `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_NAME` environment variables. Signup always ignores client-supplied roles and assigns `fan`.

---

## Good-to-Have & Bonus Features Implemented

- **G1 — Multi-Instance WebSocket Scaling (Redis Pub/Sub)**: Set `REDIS_URL` to connect `WsHub` via `ioredis` pub/sub (`krikbuzz:ws:<matchId>`), relaying live balls, commentary, chat, and leaderboard updates across multiple server instances while ignoring self-originated messages.
- **G2 — AI Innings Summary (3 Highlights)**: Automatically summarizes each completed innings with 3 fact-grounded highlights (with numeric guardrails + deterministic fallback), persisted in `innings_summaries` and served via `GET /api/matches/:id/summaries` + `type: "innings_summary"` WS events.
- **Bonus — Offline PWA Scorecard**: Web app manifest + service worker (`sw.js`) caches the app shell, and `localStorage` retains the latest scorecard, deliveries, and summaries for offline viewing.
- **Bonus — Wicket Push Notifications**: Opt-in browser/Service Worker notifications (`🔔 Wicket Alerts`) plus in-app alert banner whenever a live wicket falls.
- **Bonus — Voice "Ask the Match"**: Microphone speech-to-text input (Web Speech API) and optional spoken replies (`speechSynthesis`) in the Ask the Match panel.

---

## Deployment (Render / Railway / Fly.io)

- **Production Live Instance**: Deployed on Render (Docker runtime via [Dockerfile](Dockerfile)) at **https://krikbuzz-6m6u.onrender.com** connected to Neon PostgreSQL (`PG_SSL=true`).
- **Render Blueprint**: Connect your GitHub repo using [render.yaml](render.yaml) and fill in `DATABASE_URL`, `ADMIN_PASSWORD`, and `GEMINI_API_KEY` / `GROQ_API_KEY`.
- **Keep-Alive (Free Tier)**: Ping `https://krikbuzz-6m6u.onrender.com/api/health` every 10 minutes (e.g. via cron-job.org) to keep the always-live `demo` simulator warm without cold starts.
- **Docker / Fly.io / Railway**: Build and run using the included [Dockerfile](Dockerfile) (`npm run build` → `npm start`).
