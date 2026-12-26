import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import type { User } from '../types';

interface AskMatchPanelProps {
  matchId: string;
  user: User | null;
  token: string | null;
  onRequireAuth: () => void;
}

interface QaItem {
  id: string;
  question: string;
  answer: string;
}

const SAMPLE_QUESTIONS = [
  'Who is the top scorer?',
  'What is the current run rate?',
  'Who took the most wickets?',
  'How many sixes and fours?',
];

export function AskMatchPanel({ matchId, user, token, onRequireAuth }: AskMatchPanelProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<QaItem[]>([]);

  const ask = async (q: string) => {
    if (!token || !user) {
      onRequireAuth();
      return;
    }
    const trimmed = q.trim();
    if (!trimmed) return;

    setLoading(true);
    setError(null);
    try {
      const res = await api.askMatch(matchId, trimmed, token);
      setHistory((prev) => [
        { id: `${Date.now()}-${Math.random()}`, question: trimmed, answer: res.answer },
        ...prev,
      ]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to ask the match');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(question);
  };

  return (
    <div className="panel-stack">
      <p className="muted">
        Grounded strictly in stored ball-by-ball match facts — never invents stats.
      </p>

      <div className="sample-prompts" aria-label="Suggested match questions">
        {SAMPLE_QUESTIONS.map((sample) => (
          <button
            key={sample}
            type="button"
            className="chip-btn"
            disabled={loading}
            onClick={() => void ask(sample)}
          >
            {sample}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="chat-form">
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about the match
        </label>
        <input
          id="ask-input"
          type="text"
          maxLength={300}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={user ? 'Ask about scores, batters, bowlers…' : 'Log in to ask the match…'}
          disabled={loading}
        />
        <button type="submit" className="btn btn-primary" disabled={loading || (!question.trim() && Boolean(user))}>
          {loading ? 'Thinking…' : user ? 'Ask' : 'Log in'}
        </button>
      </form>

      {error && (
        <p className="banner banner-error" role="alert">
          {error}
        </p>
      )}

      {history.length === 0 ? (
        <div className="state-box">
          <p>Ask a question or tap a prompt above to query live match data.</p>
        </div>
      ) : (
        <ul className="qa-list">
          {history.map((item) => (
            <li key={item.id} className="qa-card">
              <div className="qa-q">Q: {item.question}</div>
              <div className="qa-a">{item.answer}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
