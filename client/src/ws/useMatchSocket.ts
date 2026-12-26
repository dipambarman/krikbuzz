import { useEffect, useRef } from 'react';
import type {
  BallRecord,
  ChatMessage,
  ConnectionStatus,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchSummary,
} from '../types';

interface UseMatchSocketOptions {
  matchId: string;
  lastSeenSeqRef: React.MutableRefObject<number>;
  onStatusChange: (status: ConnectionStatus) => void;
  onBall: (ball: BallRecord) => void;
  onCommentary: (seq: number, commentary: string) => void;
  onChat: (message: ChatMessage) => void;
  onLeaderboard: (leaderboard: LeaderboardEntry[]) => void;
  onMatchUpdate: (match: MatchSummary) => void;
  onInningsSummary: (summary: InningsSummaryRecord) => void;
}

export function useMatchSocket({
  matchId,
  lastSeenSeqRef,
  onStatusChange,
  onBall,
  onCommentary,
  onChat,
  onLeaderboard,
  onMatchUpdate,
  onInningsSummary,
}: UseMatchSocketOptions): void {
  const callbacksRef = useRef({
    onStatusChange,
    onBall,
    onCommentary,
    onChat,
    onLeaderboard,
    onMatchUpdate,
    onInningsSummary,
  });

  callbacksRef.current = {
    onStatusChange,
    onBall,
    onCommentary,
    onChat,
    onLeaderboard,
    onMatchUpdate,
    onInningsSummary,
  };

  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;

      if (!navigator.onLine) {
        callbacksRef.current.onStatusChange('offline');
        return;
      }

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const since = lastSeenSeqRef.current;
      const url = `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(
        matchId
      )}&since=${since}`;

      callbacksRef.current.onStatusChange(attempt === 0 ? 'reconnecting' : 'reconnecting');

      ws = new WebSocket(url);

      ws.onopen = () => {
        if (disposed) return;
        attempt = 0;
        callbacksRef.current.onStatusChange('live');
      };

      ws.onmessage = (event) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(event.data as string);
          if (msg.type === 'ball') {
            const ball = msg as BallRecord & { type: string };
            if (ball.seq > lastSeenSeqRef.current) {
              lastSeenSeqRef.current = ball.seq;
            }
            callbacksRef.current.onBall(ball);
          } else if (msg.type === 'commentary') {
            callbacksRef.current.onCommentary(Number(msg.seq), String(msg.commentary ?? ''));
          } else if (msg.type === 'chat' && msg.message) {
            callbacksRef.current.onChat(msg.message as ChatMessage);
          } else if (msg.type === 'leaderboard' && Array.isArray(msg.leaderboard)) {
            callbacksRef.current.onLeaderboard(msg.leaderboard as LeaderboardEntry[]);
          } else if (msg.type === 'match_update' && msg.match) {
            callbacksRef.current.onMatchUpdate(msg.match as MatchSummary);
          } else if (msg.type === 'innings_summary' && msg.summary) {
            callbacksRef.current.onInningsSummary(msg.summary as InningsSummaryRecord);
          }
        } catch {
          // Ignore malformed event
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        if (!navigator.onLine) {
          callbacksRef.current.onStatusChange('offline');
          return;
        }
        callbacksRef.current.onStatusChange('reconnecting');
        const baseDelay = Math.min(10000, 500 * Math.pow(2, attempt));
        const jitter = Math.floor(Math.random() * 250);
        attempt += 1;
        reconnectTimer = window.setTimeout(connect, baseDelay + jitter);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const handleOnline = () => {
      attempt = 0;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      connect();
    };

    const handleOffline = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      ws?.close();
      callbacksRef.current.onStatusChange('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
      }
      ws?.close();
    };
  }, [matchId, lastSeenSeqRef]);
}
