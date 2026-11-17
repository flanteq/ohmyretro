import { RateLimiter, RateLimitError } from '../auth/rate-limiter';

// Pending means queued OR executing. Disconnect does not complete a handler.
export class BoardSnapshotReadBudget {
  private readonly sockets = new Map<string, number>();
  private closed = false;

  constructor(private readonly rates: RateLimiter) {}

  acquire(actor: string, board: string, socket: string): () => void {
    if (this.closed || (this.sockets.get(socket) ?? 0) >= 2)
      throw new RateLimitError(1000);
    const releaseShared = this.rates.admit(actor, board);
    this.sockets.set(socket, (this.sockets.get(socket) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      releaseShared();
      const remaining = this.sockets.get(socket)! - 1;
      if (remaining) this.sockets.set(socket, remaining);
      else this.sockets.delete(socket);
    };
  }

  close() {
    this.closed = true;
    // Existing handlers retain their charge until their own finally runs.
  }

  get pendingSockets() {
    return this.sockets.size;
  }
}
