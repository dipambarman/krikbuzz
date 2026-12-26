import type { Server as HttpServer } from 'node:http';
import { URL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { pool } from '../db/pool.js';
import { mapBallRow, type BallRecord } from './cricket.js';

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

class WsHub {
  private wss: WebSocketServer | null = null;
  private rooms = new Map<string, Set<ClientEntry>>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  attach(server: HttpServer): void {
    if (this.wss) return;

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
      // Query missed balls while any concurrent live balls queue into entry.buffer
      const res = await pool.query(
        `SELECT * FROM balls
         WHERE match_id = $1 AND seq > $2
         ORDER BY seq ASC`,
        [matchId, sinceSeq]
      );

      if (ws.readyState !== WebSocket.OPEN) {
        return;
      }

      let maxReplayedSeq = sinceSeq;
      for (const row of res.rows) {
        const ball = mapBallRow(row);
        if (ball.seq > maxReplayedSeq) {
          maxReplayedSeq = ball.seq;
        }
        ws.send(JSON.stringify({ type: 'ball', ...ball }));
      }

      // Synchronously drain buffered live events, de-duplicating balls by seq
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

  broadcastBall(ball: BallRecord): void {
    const room = this.rooms.get(ball.matchId);
    if (!room || room.size === 0) return;

    // Serialize once for all connected clients (sub-millisecond fan-out for 50+ clients)
    const payload = JSON.stringify({ type: 'ball', ...ball });

    for (const entry of room) {
      if (entry.ws.readyState !== WebSocket.OPEN) continue;
      if (entry.state === 'replaying') {
        entry.buffer.push({ seq: ball.seq, payload });
      } else {
        entry.ws.send(payload);
      }
    }
  }

  broadcastEvent(matchId: string, event: Record<string, unknown>): void {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    const payload = JSON.stringify(event);
    for (const entry of room) {
      if (entry.ws.readyState !== WebSocket.OPEN) continue;
      if (entry.state === 'replaying') {
        entry.buffer.push({ payload });
      } else {
        entry.ws.send(payload);
      }
    }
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
    this.rooms.clear();
  }
}

export const wsHub = new WsHub();
