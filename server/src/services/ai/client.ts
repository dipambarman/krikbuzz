import { env } from '../../config/env.js';

export interface LlmResult {
  text: string;
  provider: 'gemini' | 'groq';
  model: string;
}

const modelCooldownUntil = new Map<string, number>();

function isOnCooldown(key: string): boolean {
  const until = modelCooldownUntil.get(key) ?? 0;
  return Date.now() < until;
}

function setCooldown(key: string, retryAfterHeader: string | null, status: number): void {
  let ms = 60_000;
  if (status === 404) {
    ms = 10 * 60_000;
  } else if (status === 503) {
    ms = 30_000;
  }
  if (retryAfterHeader) {
    const secs = Number(retryAfterHeader);
    if (Number.isFinite(secs) && secs > 0) {
      ms = Math.min(10 * 60_000, secs * 1000);
    }
  }
  modelCooldownUntil.set(key, Date.now() + ms);
}

function uniqueModels(primary: string, extras: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of [primary, ...extras]) {
    const trimmed = m.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

async function callGemini(
  model: string,
  systemPrompt: string,
  userPrompt: string,
  timeoutMs: number
): Promise<string | null> {
  if (!env.geminiApiKey) return null;
  const cooldownKey = `gemini:${model}`;
  if (isOnCooldown(cooldownKey)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 1024,
        },
      }),
    });

    if (!res.ok) {
      if (res.status === 429 || res.status === 404 || res.status === 503) {
        setCooldown(cooldownKey, res.headers.get('retry-after'), res.status);
      }
      return null;
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function callGroq(
  model: string,
  systemPrompt: string,
  userPrompt: string,
  timeoutMs: number
): Promise<string | null> {
  if (!env.groqApiKey) return null;
  const cooldownKey = `groq:${model}`;
  if (isOnCooldown(cooldownKey)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.groqApiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 768,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });

    if (!res.ok) {
      if (res.status === 429 || res.status === 404 || res.status === 503) {
        setCooldown(cooldownKey, res.headers.get('retry-after'), res.status);
      }
      return null;
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim();
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function generateLlmText(
  systemPrompt: string,
  userPrompt: string,
  timeoutMs = env.llmTimeoutMs
): Promise<LlmResult | null> {
  if (env.llmProvider === 'none') {
    return null;
  }

  const order: Array<'gemini' | 'groq'> =
    env.llmProvider === 'gemini'
      ? ['gemini']
      : env.llmProvider === 'groq'
        ? ['groq']
        : ['gemini', 'groq'];

  const geminiModels = uniqueModels(env.geminiModel, ['gemini-3-flash-preview']);
  const groqModels = uniqueModels(env.groqModel, ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);

  for (const provider of order) {
    if (provider === 'gemini' && env.geminiApiKey) {
      for (const model of geminiModels) {
        const text = await callGemini(model, systemPrompt, userPrompt, timeoutMs);
        if (text) return { text, provider: 'gemini', model };
      }
    }
    if (provider === 'groq' && env.groqApiKey) {
      for (const model of groqModels) {
        const text = await callGroq(model, systemPrompt, userPrompt, timeoutMs);
        if (text) return { text, provider: 'groq', model };
      }
    }
  }

  return null;
}
