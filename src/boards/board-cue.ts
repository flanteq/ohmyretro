import { randomUUID } from 'node:crypto';
import { RateLimitError } from '../auth/rate-limiter';

// Process-local transient claims deliberately survive board lifecycle teardown.
export class BoardCue {
  private readonly claimed = new Set<string>();
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  constructor(
    private readonly now = Date.now,
    private readonly capacity = 100000,
  ) {}
  admit(actor: string, board: string) {
    const now = this.now();
    for (const [key, b] of this.buckets)
      if (now - b.at > 60000) this.buckets.delete(key);
    for (const [key, limit] of [
      [`a:${actor}`, 2],
      [`b:${board}`, 4],
    ] as const) {
      let b = this.buckets.get(key);
      if (!b) {
        if (this.buckets.size >= 50000) throw new RateLimitError(1000);
        b = { tokens: limit, at: now };
        this.buckets.set(key, b);
      }
      b.tokens = Math.min(
        limit,
        b.tokens + (Math.max(0, now - b.at) * limit) / 10000,
      );
      b.at = now;
      if (b.tokens < 1)
        throw new RateLimitError(Math.ceil(((1 - b.tokens) * 10000) / limit));
      b.tokens--;
    }
  }
  claim(boardId: string, lifecycleGeneration: string) {
    if (this.claimed.has(boardId)) return null;
    if (this.claimed.size >= this.capacity) throw new Error('COMMAND_CAPACITY');
    const createdAt = this.now();
    const signal = {
      eventId: randomUUID(),
      lifecycleGeneration,
      createdAt,
      expiresAt: createdAt + 4500,
    };
    this.claimed.add(boardId);
    return signal;
  }
}
