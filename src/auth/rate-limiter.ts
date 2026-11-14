import { Injectable } from '@nestjs/common';

export const BUDGETS = {
  guest: [30, 60000, 30],
  ldap: [10, 60000, 10],
  oauth: [30, 60000, 10],
  password: [10, 60000, 10],
  passwordIp: [60, 60000, 20],
  create: [10, 60000, 5],
  createIp: [30, 60000, 10],
  avatar: [10, 60000, 3],
  handshake: [300, 60000, 100],
  durable: [60, 10000, 60],
  actor: [120, 10000, 120],
  board: [600, 10000, 600],
  drag: [300, 10000, 300],
  progress: [30, 60000, 10],
  join: [30, 60000, 10],
  heartbeat: [12, 60000, 3],
  cancel: [60, 60000, 10],
  ingress: [600, 10000, 600],
} as const;
export class RateLimitError extends Error {
  constructor(readonly retryAfterMs: number) {
    super('RATE_LIMITED');
  }
}
@Injectable()
export class RateLimiter {
  private readonly buckets = new Map<
    string,
    { tokens: number; at: number; used: number; burst: number; refill: number }
  >();
  private readonly pending = new Map<string, number>();
  private totalPending = 0;
  private lastSweep = 0;
  take(kind: keyof typeof BUDGETS, key: string) {
    const now = Date.now();
    if (now - this.lastSweep > 30000) {
      this.lastSweep = now;
      for (const [id, b] of this.buckets)
        if (
          now - b.used >= 300000 &&
          b.tokens + (now - b.at) * b.refill >= b.burst
        )
          this.buckets.delete(id);
    }
    const [count, period, burst] = BUDGETS[kind];
    const id = kind + ':' + key;
    let bucket = this.buckets.get(id);
    if (!bucket) {
      if (this.buckets.size >= 50000) throw new RateLimitError(1000);
      bucket = {
        tokens: burst,
        at: now,
        used: now,
        burst,
        refill: count / period,
      };
      this.buckets.set(id, bucket);
    }
    bucket.tokens = Math.min(
      burst,
      bucket.tokens + Math.max(0, now - bucket.at) * bucket.refill,
    );
    bucket.at = now;
    bucket.used = now;
    if (bucket.tokens < 1)
      throw new RateLimitError(Math.ceil((1 - bucket.tokens) / bucket.refill));
    bucket.tokens--;
  }
  admit(actor: string, board: string): () => void {
    const keys = [`a:${actor}:${board}`, `b:${board}`];
    if (
      this.totalPending >= 2048 ||
      (this.pending.get(keys[0]) || 0) >= 32 ||
      (this.pending.get(keys[1]) || 0) >= 256
    )
      throw new RateLimitError(1000);
    for (const key of keys)
      this.pending.set(key, (this.pending.get(key) || 0) + 1);
    this.totalPending++;
    return () => {
      this.totalPending--;
      for (const key of keys) {
        const left = this.pending.get(key)! - 1;
        if (left) this.pending.set(key, left);
        else this.pending.delete(key);
      }
    };
  }
}
