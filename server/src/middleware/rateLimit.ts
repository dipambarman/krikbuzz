import type { NextFunction, Request, Response } from 'express';

const WINDOW_MS = 10_000;
const MAX_MESSAGES = 5;

const userTimestamps = new Map<string, number[]>();

// Periodically prune expired rate-limit entries so long-running deployments stay bounded
setInterval(() => {
  const cutoff = Date.now() - WINDOW_MS;
  for (const [userId, stamps] of userTimestamps.entries()) {
    const active = stamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      userTimestamps.delete(userId);
    } else {
      userTimestamps.set(userId, active);
    }
  }
}, 60_000).unref();

export function chatRateLimit(req: Request, res: Response, next: NextFunction): void {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const now = Date.now();
  const cutoff = now - WINDOW_MS;
  const existing = userTimestamps.get(userId) ?? [];
  const recent = existing.filter((ts) => ts > cutoff);

  if (recent.length >= MAX_MESSAGES) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    res.status(429).json({
      error: 'Rate limit exceeded: maximum 5 messages per 10 seconds',
      retryAfterSeconds: retryAfterSec,
    });
    return;
  }

  recent.push(now);
  userTimestamps.set(userId, recent);
  next();
}

export function resetRateLimits(): void {
  userTimestamps.clear();
}
