import { useState, type FormEvent } from 'react';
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
  const [sendError, setSendError] = useState<string | null>(null);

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
        setSendError(err.reason ? `${err.message}: ${err.reason}` : err.message);
      } else {
        setSendError('Failed to send message');
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="chat-layout">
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
        <ul className="chat-list" aria-label="Live fan chat messages">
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
        <p className="banner banner-error" role="alert">
          {sendError}
        </p>
      )}
    </div>
  );
}
