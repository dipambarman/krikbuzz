import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import {
  buildMatchSummary,
  mapBallRow,
  type BallRecord,
  type MatchRow,
  type MatchSummary,
} from './cricket.js';
import type { LeaderboardEntry } from './predictions.js';

export interface CachedChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

interface MatchCacheEntry {
  summary: MatchSummary;
  balls: BallRecord[];
  hasCompleteHistory: boolean;
  oldestSeq: number;
  leaderboard: LeaderboardEntry[] | null;
  chat: CachedChatMessage[] | null;
}

class MatchCache {
  private entries = new Map<string, MatchCacheEntry>();
  private allMatchesWarm = false;
  private inflightWarmAll: Promise<MatchSummary[]> | null = null;
  private inflightMatch = new Map<string, Promise<MatchCacheEntry | null>>();
  private inflightLeaderboard = new Map<string, Promise<LeaderboardEntry[]>>();
  private inflightChat = new Map<string, Promise<CachedChatMessage[]>>();

  private isEnabled(): boolean {
    // When horizontal Redis pub/sub is active across multiple instances, read from DB directly
    return !env.redisUrl;
  }

  private trimBalls(entry: MatchCacheEntry): void {
    const maxBalls = env.demoRetentionBalls;
    if (entry.balls.length > maxBalls) {
      entry.balls = entry.balls.slice(-maxBalls);
      entry.hasCompleteHistory = false;
    }
    entry.oldestSeq = entry.balls.length > 0 ? entry.balls[0].seq : 0;
  }

  private async loadMatchFromDb(matchId: string): Promise<MatchCacheEntry | null> {
    const matchRes = await pool.query('SELECT * FROM matches WHERE id = $1', [matchId]);
    if (matchRes.rows.length === 0) return null;
    const match = matchRes.rows[0] as MatchRow;

    const ballsRes = await pool.query(
      `SELECT * FROM (
         SELECT * FROM balls
         WHERE match_id = $1
         ORDER BY seq DESC
         LIMIT $2
       ) sub
       ORDER BY seq ASC`,
      [matchId, env.demoRetentionBalls]
    );
    const balls = ballsRes.rows.map((r) => mapBallRow(r));
    const cycleBalls = balls.filter((b) => b.cycle === match.current_cycle);
    const summary = buildMatchSummary(match, cycleBalls);
    if (balls.length > 0) {
      summary.latestSeq = balls[balls.length - 1].seq;
    }

    return {
      summary,
      balls,
      hasCompleteHistory: balls.length < env.demoRetentionBalls,
      oldestSeq: balls.length > 0 ? balls[0].seq : 0,
      leaderboard: null,
      chat: null,
    };
  }

  private async ensureMatch(matchId: string): Promise<MatchCacheEntry | null> {
    const existing = this.entries.get(matchId);
    if (existing) return existing;

    let inflight = this.inflightMatch.get(matchId);
    if (!inflight) {
      inflight = this.loadMatchFromDb(matchId)
        .then((entry) => {
          if (entry) {
            this.entries.set(matchId, entry);
          }
          return entry;
        })
        .finally(() => {
          this.inflightMatch.delete(matchId);
        });
      this.inflightMatch.set(matchId, inflight);
    }
    return inflight;
  }

  async warmAllMatches(): Promise<MatchSummary[]> {
    if (this.isEnabled() && this.allMatchesWarm && this.entries.size > 0) {
      return Array.from(this.entries.values()).map((e) => e.summary);
    }
    if (this.inflightWarmAll) {
      return this.inflightWarmAll;
    }

    this.inflightWarmAll = (async () => {
      const res = await pool.query('SELECT id FROM matches ORDER BY created_at ASC');
      const summaries: MatchSummary[] = [];
      for (const row of res.rows) {
        const id = String(row.id);
        const entry = this.entries.get(id) ?? (await this.loadMatchFromDb(id));
        if (entry) {
          this.entries.set(id, entry);
          summaries.push(entry.summary);
        }
      }
      this.allMatchesWarm = true;
      return summaries;
    })().finally(() => {
      this.inflightWarmAll = null;
    });

    return this.inflightWarmAll;
  }

  async getMatchSummaryCached(matchId: string): Promise<MatchSummary | null> {
    if (!this.isEnabled()) return null;
    const entry = await this.ensureMatch(matchId);
    return entry?.summary ?? null;
  }

  tryGetBallsSinceFromRam(matchId: string, since: number): BallRecord[] | null {
    if (!this.isEnabled()) return null;
    const entry = this.entries.get(matchId);
    if (!entry) return null;

    if (entry.balls.length === 0) {
      return entry.hasCompleteHistory ? [] : null;
    }
    if (entry.hasCompleteHistory || since >= entry.oldestSeq - 1) {
      return entry.balls.filter((b) => b.seq > since);
    }
    return null;
  }

  async getBallsSince(matchId: string, since: number): Promise<BallRecord[]> {
    const cached = this.tryGetBallsSinceFromRam(matchId, since);
    if (cached !== null) {
      return cached;
    }

    if (this.isEnabled() && !this.entries.has(matchId)) {
      await this.ensureMatch(matchId);
      const afterWarm = this.tryGetBallsSinceFromRam(matchId, since);
      if (afterWarm !== null) return afterWarm;
    }

    const res = await pool.query(
      `SELECT * FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC`,
      [matchId, since]
    );
    return res.rows.map((r) => mapBallRow(r));
  }

  recordBall(matchId: string, ball: BallRecord): void {
    const entry = this.entries.get(matchId);
    if (!entry) return;
    if (!entry.balls.some((b) => b.seq === ball.seq)) {
      entry.balls.push(ball);
      this.trimBalls(entry);
    }
    entry.summary.latestSeq = Math.max(entry.summary.latestSeq, ball.seq);
  }

  setMatchSummary(matchId: string, summary: MatchSummary): void {
    const entry = this.entries.get(matchId);
    if (entry) {
      entry.summary = summary;
    }
  }

  updateBallCommentary(matchId: string, seq: number, commentary: string): void {
    const entry = this.entries.get(matchId);
    if (!entry) return;
    const ball = entry.balls.find((b) => b.seq === seq);
    if (ball) {
      ball.commentary = commentary;
    }
  }

  async getLeaderboardCached(
    matchId: string,
    loader: (id: string) => Promise<LeaderboardEntry[]>
  ): Promise<LeaderboardEntry[]> {
    if (!this.isEnabled()) {
      return loader(matchId);
    }
    const entry = await this.ensureMatch(matchId);
    if (entry?.leaderboard) {
      return entry.leaderboard;
    }

    let inflight = this.inflightLeaderboard.get(matchId);
    if (!inflight) {
      inflight = loader(matchId)
        .then((board) => {
          const target = this.entries.get(matchId);
          if (target) target.leaderboard = board;
          return board;
        })
        .finally(() => {
          this.inflightLeaderboard.delete(matchId);
        });
      this.inflightLeaderboard.set(matchId, inflight);
    }
    return inflight;
  }

  setLeaderboard(matchId: string, board: LeaderboardEntry[]): void {
    const entry = this.entries.get(matchId);
    if (entry) {
      entry.leaderboard = board;
    }
  }

  async getChatCached(
    matchId: string,
    loader: (id: string) => Promise<CachedChatMessage[]>
  ): Promise<CachedChatMessage[]> {
    if (!this.isEnabled()) {
      return loader(matchId);
    }
    const entry = await this.ensureMatch(matchId);
    if (entry?.chat) {
      return entry.chat;
    }

    let inflight = this.inflightChat.get(matchId);
    if (!inflight) {
      inflight = loader(matchId)
        .then((messages) => {
          const target = this.entries.get(matchId);
          if (target) target.chat = messages;
          return messages;
        })
        .finally(() => {
          this.inflightChat.delete(matchId);
        });
      this.inflightChat.set(matchId, inflight);
    }
    return inflight;
  }

  appendChatMessage(matchId: string, msg: CachedChatMessage): void {
    const entry = this.entries.get(matchId);
    if (!entry || !entry.chat) return;
    if (!entry.chat.some((m) => m.id === msg.id)) {
      entry.chat = [...entry.chat, msg].slice(-50);
    }
  }

  reset(): void {
    this.entries.clear();
    this.allMatchesWarm = false;
  }
}

export const matchCache = new MatchCache();
