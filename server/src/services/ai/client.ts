import { env } from '../../config/env.js';

export interface LlmResult {
  text: string;
  provider: 'gemini' | 'groq';
}

async function callGemini(systemPrompt: string, userPrompt: string, timeoutMs: number): Promise<string | null> {
  if (!env.geminiApiKey) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      env.geminiModel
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
          maxOutputTokens: 200,
        },
      }),
    });

    if (!res.ok) {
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

async function callGroq(systemPrompt: string, userPrompt: string, timeoutMs: number): Promise<string | null> {
  if (!env.groqApiKey) return null;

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
        model: env.groqModel,
        temperature: 0.2,
        max_tokens: 200,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });

    if (!res.ok) {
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

  for (const provider of order) {
    if (provider === 'gemini' && env.geminiApiKey) {
      const text = await callGemini(systemPrompt, userPrompt, timeoutMs);
      if (text) return { text, provider: 'gemini' };
    }
    if (provider === 'groq' && env.groqApiKey) {
      const text = await callGroq(systemPrompt, userPrompt, timeoutMs);
      if (text) return { text, provider: 'groq' };
    }
  }

  return null;
}
