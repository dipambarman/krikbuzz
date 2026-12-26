import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import type { ChatMessage, User } from '../types';

interface ChatPanelProps {
  matchId: string;
  user: User | null;
  token: string | null;
  messages: ChatMessage[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onRequireAuth: () => void;
}

export function ChatPanel({
  matchId,
  user,
  token,
  messages,
  loading,
  error,
  onRetry,
  onRequireAuth,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<{ status?: number; text: string } | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages.length]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !user) {
      onRequireAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    setSendError(null);
    try {
      await api.postChat(matchId, trimmed, token);
      setText('');
    } catch (err) {
      if (err instanceof ApiError) {
        setSendError({
          status: err.status,
          text: err.reason ? `${err.message}: ${err.reason}` : err.message,
        });
      } else {
        setSendError({ text: 'Failed to send message' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="chat-layout">
      <div className="subpanel-header">
        <span className="muted">Realtime match room · AI moderated</span>
        <span className="pill">Limit: 5 msg / 10s</span>
      </div>

      {loading ? (
        <div className="skeleton skeleton-row" />
      ) : error ? (
        <div className="state-box state-error" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn-secondary" onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : messages.length === 0 ? (
        <div className="state-box">
          <p>Fan chat is quiet so far. Say hello to fellow supporters!</p>
        </div>
      ) : (
        <ul ref={listRef} className="chat-list" aria-label="Live fan chat messages">
          {messages.map((m) => (
            <li key={m.id} className={`chat-msg ${m.userId === user?.id ? 'mine' : ''}`}>
              <div className="chat-msg-head">
                <strong>{m.userName}</strong>
                <span className="muted">
                  {new Date(m.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
              <p>{m.text}</p>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={handleSubmit} className="chat-form">
        <label htmlFor="chat-input" className="sr-only">
          Send a fan chat message
        </label>
        <input
          id="chat-input"
          type="text"
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={user ? 'Join the match chat (AI moderated)…' : 'Log in to chat…'}
          disabled={sending}
        />
        <button type="submit" className="btn btn-primary" disabled={sending || (!text.trim() && Boolean(user))}>
          {sending ? 'Sending…' : user ? 'Send' : 'Log in'}
        </button>
      </form>

      {sendError && (
        <p
          className={`banner ${sendError.status === 429 ? 'banner-warn' : 'banner-error'}`}
          role="alert"
        >
          {sendError.status === 422 ? 'Blocked (422): ' : sendError.status === 429 ? 'Slow down (429): ' : ''}
          {sendError.text}
        </p>
      )}
    </div>
  );
}
