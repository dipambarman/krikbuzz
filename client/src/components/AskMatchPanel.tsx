import { useEffect, useRef, useState, type FormEvent } from 'react';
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

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const SAMPLE_QUESTIONS = [
  'Who is the top scorer?',
  'What is the current run rate?',
  'Who took the most wickets?',
  'How many sixes and fours?',
  'What is the weather?',
];

export function AskMatchPanel({ matchId, user, token, onRequireAuth }: AskMatchPanelProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<QaItem[]>([]);
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);

  const speechSupported = typeof window !== 'undefined' && getSpeechRecognitionCtor() !== null;
  const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const speakText = (text: string) => {
    if (!ttsSupported) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.02;
    window.speechSynthesis.speak(utterance);
  };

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
      if (speakReplies) {
        speakText(res.answer);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to ask the match');
    } finally {
      setLoading(false);
    }
  };

  const handleVoiceInput = () => {
    if (!token || !user) {
      onRequireAuth();
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim() ?? '';
      if (transcript) {
        setQuestion(transcript);
        void ask(transcript);
      }
    };
    rec.onerror = () => {
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
    };
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(question);
  };

  return (
    <div className="panel-stack">
      <div className="ask-header-row">
        <p className="muted">
          Grounded strictly in stored ball-by-ball match facts — never invents stats.
        </p>
        {ttsSupported && (
          <button
            type="button"
            className={`btn btn-sm ${speakReplies ? 'btn-accent' : 'btn-secondary'}`}
            onClick={() => {
              if (speakReplies) window.speechSynthesis.cancel();
              setSpeakReplies((v) => !v);
            }}
            aria-pressed={speakReplies}
          >
            {speakReplies ? '🔊 Voice On' : '🔇 Voice Off'}
          </button>
        )}
      </div>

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
        {speechSupported && (
          <button
            type="button"
            className={`btn ${listening ? 'btn-accent' : 'btn-secondary'}`}
            onClick={handleVoiceInput}
            disabled={loading}
            aria-label={listening ? 'Stop voice input' : 'Ask using voice'}
            title={listening ? 'Listening… click to stop' : 'Voice Ask the Match'}
          >
            {listening ? '🎙️ Listening…' : '🎙️'}
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={loading || (!question.trim() && Boolean(user))}>
          {loading ? 'Thinking…' : user ? 'Ask' : 'Log in'}
        </button>
      </form>

      {error && (
        <p className="banner banner-error" role="alert">
          {error}
        </p>
      )}

      {loading && (
        <div className="qa-card muted" role="status">
          Checking stored match records…
        </div>
      )}

      {history.length === 0 && !loading ? (
        <div className="state-box">
          <p>Ask a question, tap a prompt, or use the microphone to query live match data.</p>
        </div>
      ) : (
        <ul className="qa-list">
          {history.map((item) => (
            <li key={item.id} className="qa-card">
              <div className="qa-head">
                <span className="qa-q">Q: {item.question}</span>
                {ttsSupported && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => speakText(item.answer)}
                    aria-label="Read answer aloud"
                  >
                    🔊
                  </button>
                )}
              </div>
              <div className="qa-a">{item.answer}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
