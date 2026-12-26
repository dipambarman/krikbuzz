import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { URL } from 'node:url';
import { Redis } from 'ioredis';
import { WebSocket, WebSocketServer } from 'ws';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { mapBallRow, type BallRecord } from './cricket.js';
import { matchCache } from './matchCache.js';

interface BufferedEvent {
  seq?: number;
  payload: string;
}

interface ClientEntry {
  ws: WebSocket;
  matchId: string;
  state: 'replaying' | 'live';
  buffer: BufferedEvent[];
  isAlive: boolean;
}

export interface PubSubEnvelope {
  origin: string;
  matchId: string;
  seq?: number;
  payload: string;
}

export interface PubSubTransport {
  publish: (channel: string, message: string) => Promise<unknown> | void;
  close?: () => Promise<unknown> | void;
}

const CHANNEL_PREFIX = 'krikbuzz:ws:';
const MAX_WS_BUFFERED_BYTES = 512 * 1024;

export class WsHub {
  private readonly instanceId = randomUUID();
  private wss: WebSocketServer | null = null;
  private rooms = new Map<string, Set<ClientEntry>>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private pubSub: PubSubTransport | null = null;
  private redisPub: Redis | null = null;
  private redisSub: Redis | null = null;

  setPubSubTransport(transport: PubSubTransport | null): void {
    this.pubSub = transport;
  }

  private setupRedis(): void {
    if (!env.redisUrl || this.pubSub) return;

    try {
      this.redisPub = new Redis(env.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
      this.redisSub = new Redis(env.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });

      this.redisPub.on('error', (err) => console.error('Redis pub error:', err.message));
      this.redisSub.on('error', (err) => console.error('Redis sub error:', err.message));

      void (async () => {
        try {
          await this.redisPub!.connect();
          await this.redisSub!.connect();
          await this.redisSub!.psubscribe(`${CHANNEL_PREFIX}*`);
          this.redisSub!.on('pmessage', (_pattern, _channel, raw) => {
            this.handlePubSubMessage(raw);
          });
          this.pubSub = {
            publish: (channel, message) => this.redisPub!.publish(channel, message),
            close: async () => {
              await this.redisSub?.quit();
              await this.redisPub?.quit();
            },
          };
          console.log('Redis pub/sub attached to WebSocket hub');
        } catch (err) {
          console.warn('Redis pub/sub unavailable, continuing single-instance:', (err as Error).message);
        }
      })();
    } catch (err) {
      console.warn('Failed to initialize Redis pub/sub:', (err as Error).message);
    }
  }

  handlePubSubMessage(raw: string): void {
    try {
      const envelope = JSON.parse(raw) as PubSubEnvelope;
      if (!envelope || envelope.origin === this.instanceId) {
        return;
      }
      this.deliverToLocalRoom(envelope.matchId, envelope.payload, envelope.seq);
    } catch {
      // Ignore malformed pub/sub message
    }
  }

  attach(server: HttpServer): void {
    if (this.wss) return;

    this.setupRedis();
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (request, socket, head) => {
      try {
        const parsed = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
        if (parsed.pathname !== '/ws') {
          socket.destroy();
          return;
        }

        const matchId = parsed.searchParams.get('matchId')?.trim() || '';
        if (!matchId) {
          socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
          socket.destroy();
          return;
        }

        const sinceRaw = parsed.searchParams.get('since');
        let sinceSeq: number | null = null;
        if (sinceRaw !== null && sinceRaw !== '') {
          const parsedSince = Number(sinceRaw);
          if (!Number.isInteger(parsedSince) || parsedSince < 0) {
            socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
            socket.destroy();
            return;
          }
          sinceSeq = parsedSince;
        }

        this.wss!.handleUpgrade(request, socket, head, (ws) => {
          void this.handleConnection(ws, matchId, sinceSeq);
        });
      } catch {
        socket.destroy();
      }
    });

    this.heartbeatTimer = setInterval(() => {
      for (const clients of this.rooms.values()) {
        for (const entry of clients) {
          if (!entry.isAlive) {
            entry.ws.terminate();
            clients.delete(entry);
            continue;
          }
          entry.isAlive = false;
          if (entry.ws.readyState === WebSocket.OPEN) {
            entry.ws.ping();
          }
        }
      }
    }, 25000);
  }

  private async handleConnection(ws: WebSocket, matchId: string, sinceSeq: number | null): Promise<void> {
    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set<ClientEntry>();
      this.rooms.set(matchId, room);
    }

    const entry: ClientEntry = {
      ws,
      matchId,
      state: sinceSeq !== null ? 'replaying' : 'live',
      buffer: [],
      isAlive: true,
    };
    room.add(entry);

    ws.on('pong', () => {
      entry.isAlive = true;
    });

    ws.on('close', () => {
      room?.delete(entry);
      if (room && room.size === 0) {
        this.rooms.delete(matchId);
      }
    });

    ws.on('error', () => {
      room?.delete(entry);
    });

    if (sinceSeq === null) {
      return;
    }

    try {
      // Fast path: serve directly from in-memory ring buffer if warm & covered (0 DB roundtrips for 500+ concurrent clients)
      const ramBalls = matchCache.tryGetBallsSinceFromRam(matchId, sinceSeq);
      const balls =
        ramBalls !== null
          ? ramBalls
          : (
              await pool.query(
                `SELECT * FROM balls
                 WHERE match_id = $1 AND seq > $2
                 ORDER BY seq ASC`,
                [matchId, sinceSeq]
              )
            ).rows.map((row) => mapBallRow(row));

      if (ws.readyState !== WebSocket.OPEN) {
        return;
      }

      let maxReplayedSeq = sinceSeq;
      for (const ball of balls) {
        if (ball.seq > maxReplayedSeq) {
          maxReplayedSeq = ball.seq;
        }
        ws.send(JSON.stringify({ type: 'ball', ...ball }));
      }

      for (const item of entry.buffer) {
        if (ws.readyState !== WebSocket.OPEN) break;
        if (item.seq !== undefined && item.seq <= maxReplayedSeq) {
          continue;
        }
        if (item.seq !== undefined && item.seq > maxReplayedSeq) {
          maxReplayedSeq = item.seq;
        }
        ws.send(item.payload);
      }

      entry.buffer = [];
      entry.state = 'live';
    } catch (err) {
      console.error('WS replay error:', err);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Replay failed');
      }
    }
  }

  private deliverToLocalRoom(matchId: string, payload: string, seq?: number): void {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    for (const entry of room) {
      if (entry.ws.readyState !== WebSocket.OPEN) continue;
      if (entry.ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
        // Protect healthy clients from slow consumers; client reconnects seamlessly with since=lastSeenSeq
        entry.ws.terminate();
        room.delete(entry);
        continue;
      }
      if (entry.state === 'replaying') {
        entry.buffer.push({ seq, payload });
      } else {
        entry.ws.send(payload);
      }
    }
  }

  private fanOut(matchId: string, payload: string, seq?: number): void {
    // Deliver locally first for sub-millisecond single-instance latency
    this.deliverToLocalRoom(matchId, payload, seq);

    // Publish to peer instances when Redis / PubSub transport is configured
    if (this.pubSub) {
      const envelope: PubSubEnvelope = {
        origin: this.instanceId,
        matchId,
        seq,
        payload,
      };
      void Promise.resolve(
        this.pubSub.publish(`${CHANNEL_PREFIX}${matchId}`, JSON.stringify(envelope))
      ).catch((err) => {
        console.error('PubSub publish error:', err);
      });
    }
  }

  broadcastBall(ball: BallRecord): void {
    const payload = JSON.stringify({ type: 'ball', ...ball });
    this.fanOut(ball.matchId, payload, ball.seq);
  }

  broadcastEvent(matchId: string, event: Record<string, unknown>): void {
    const payload = JSON.stringify(event);
    this.fanOut(matchId, payload);
  }

  getClientCount(matchId?: string): number {
    if (matchId) {
      return this.rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.size;
    }
    return total;
  }

  close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
    if (this.pubSub?.close) {
      void this.pubSub.close();
    }
    this.pubSub = null;
    this.rooms.clear();
  }
}

export const wsHub = new WsHub();
