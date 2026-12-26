import { env } from '../../config/env.js';
import { generateLlmText } from './client.js';

export interface ModerationResult {
  allowed: boolean;
  reason?: string;
  stage: 'keyword' | 'llm' | 'fallback' | 'fail_closed';
  serviceUnavailable?: boolean;
}

const KEYWORD_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(f+[\W_]*u+[\W_]*c+[\W_]*k+|s+[\W_]*h+[\W_]*i+[\W_]*t+|b+[\W_]*i+[\W_]*t+[\W_]*c+[\W_]*h+|a+[\W_]*s+[\W_]*s+[\W_]*h+[\W_]*o+[\W_]*l+[\W_]*e+|b+a+s+t+a+r+d+|c+u+n+t+|d+i+c+k+h+e+a+d+|m+o+t+h+e+r+f+u+c+k+e+r+)\b/i,
    reason: 'Profanity is not allowed in fan chat',
  },
  {
    pattern: /\b(kill\s+yourself|kys|go\s+die|hope\s+you\s+die|i\s+will\s+kill\s+you)\b/i,
    reason: 'Violent threats or self-harm harassment are blocked',
  },
  {
    pattern: /\b(slur|n+i+g+g+e+r+|f+a+g+g+o+t+|r+e+t+a+r+d+)\b/i,
    reason: 'Hate speech or slurs are blocked',
  },
  {
    pattern: /\b(you\s+are\s+(an?\s+)?(idiot|moron|stupid|trash|garbage|loser|scum)|shut\s+the\s+hell\s+up|stfu)\b/i,
    reason: 'Personal abuse or harassment is not allowed',
  },
];

const STRICT_FALLBACK_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(idiot|moron|stupid|scum|whore|slut|pathetic\s+loser|dumbass)\b/i,
    reason: 'Abusive language blocked by safety filter',
  },
  {
    pattern: /(https?:\/\/\S+|t\.me\/\S+)/i,
    reason: 'External spam links are blocked in live chat',
  },
];

export function checkKeywordModeration(text: string): ModerationResult | null {
  for (const rule of KEYWORD_PATTERNS) {
    if (rule.pattern.test(text)) {
      return { allowed: false, reason: rule.reason, stage: 'keyword' };
    }
  }
  return null;
}

export async function moderateChatMessage(text: string): Promise<ModerationResult> {
  // Stage 1: Fast keyword & regex pre-filter
  const keywordHit = checkKeywordModeration(text);
  if (keywordHit) {
    return keywordHit;
  }

  // Stage 2: LLM check for subtler abuse, harassment, hate speech, or threats
  const systemPrompt =
    'You are a chat moderator for a live cricket fan room. Benign sports banter ("team played badly", "terrible shot", "bowled him!") is ALLOWED. Personal abuse, slurs, harassment, threats, hate speech, or spam links are BLOCKED. Reply ONLY with JSON: {"allowed": true|false, "reason": "short reason if blocked"}.';
  const userPrompt = `Message: ${JSON.stringify(text)}`;

  const llm = await generateLlmText(systemPrompt, userPrompt, Math.min(env.llmTimeoutMs, 2000));
  if (llm?.text) {
    try {
      const jsonMatch = llm.text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as { allowed?: boolean; reason?: string };
        if (parsed.allowed === false) {
          return {
            allowed: false,
            reason: parsed.reason?.trim() || 'Message blocked by AI moderation',
            stage: 'llm',
          };
        }
        if (parsed.allowed === true) {
          return { allowed: true, stage: 'llm' };
        }
      }
    } catch {
      // Fall through to defined fail-safe behaviour
    }
  }

  // Stage 3: Defined fail-safe behaviour when LLM moderation is unavailable/unconfigured
  if (env.moderationFailMode === 'fail_closed') {
    return {
      allowed: false,
      reason: 'Moderation service unavailable; cannot verify message safety right now',
      stage: 'fail_closed',
      serviceUnavailable: true,
    };
  }

  // strict_keyword mode: apply extended deterministic filter when LLM is unavailable
  for (const rule of STRICT_FALLBACK_PATTERNS) {
    if (rule.pattern.test(text)) {
      return { allowed: false, reason: rule.reason, stage: 'fallback' };
    }
  }

  return { allowed: true, stage: 'fallback' };
}
