import { BoardCapacityError } from './board-command.types';

export const RECONNECT_GRACE_MS = 8000;
export type CapacitySnapshot = {
  used: number;
  max: number;
  free: number;
  perBoardMax: number;
  asOf: number;
};
export type CapacityToken = {
  readonly boardId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly socketId: string;
  readonly admissionId: string;
  readonly generation: number;
  readonly sessionExpiresAt: number;
  state: 'pending' | 'binding' | 'reconnect' | 'released';
  deadline?: number;
};
type Occupancy = {
  tokens: Set<CapacityToken>;
  emptyVersion: number;
  stopVersion?: number;
};

// One event loop owns these transitions. No method awaits IO or owns SQL truth.
export class BoardCapacity {
  private readonly boards = new Map<string, Occupancy>();
  private nextVersion = 0;
  constructor(
    private readonly max: number,
    private readonly perBoardMax: number,
  ) {}

  private board(boardId: string) {
    let board = this.boards.get(boardId);
    if (!board) {
      board = { tokens: new Set(), emptyVersion: ++this.nextVersion };
      this.boards.set(boardId, board);
    }
    return board;
  }
  private empty(board: Occupancy) {
    if (!board.tokens.size) {
      board.emptyVersion = ++this.nextVersion;
      board.stopVersion = board.emptyVersion;
    }
  }
  expireDue(now = Date.now()) {
    for (const board of this.boards.values()) {
      let removed = false;
      for (const token of board.tokens)
        if (
          token.sessionExpiresAt <= now ||
          (token.state === 'reconnect' && token.deadline! <= now)
        ) {
          token.state = 'released';
          board.tokens.delete(token);
          removed = true;
        }
      if (removed) this.empty(board);
    }
  }
  snapshot(now = Date.now()): CapacitySnapshot {
    this.expireDue(now);
    const used = [...this.boards.values()].filter((b) => b.tokens.size).length;
    return {
      used,
      max: this.max,
      free: this.max - used,
      perBoardMax: this.perBoardMax,
      asOf: now,
    };
  }
  occupied(boardId: string, now = Date.now()) {
    this.expireDue(now);
    return !!this.boards.get(boardId)?.tokens.size;
  }
  stopVersion(boardId: string) {
    return this.boards.get(boardId)?.stopVersion;
  }
  requireStop(boardId: string) {
    const board = this.board(boardId);
    if (!board.tokens.size && board.stopVersion === undefined)
      this.empty(board);
    return board.stopVersion;
  }
  stopCandidates() {
    this.expireDue();
    return [...this.boards]
      .filter(([, b]) => b.stopVersion !== undefined)
      .map(([id]) => id);
  }
  finishStop(boardId: string, version: number) {
    const board = this.boards.get(boardId);
    if (board?.stopVersion !== version) return;
    board.stopVersion = undefined;
    if (!board.tokens.size) this.boards.delete(boardId);
  }
  reserve(input: Omit<CapacityToken, 'state' | 'deadline'>, now = Date.now()) {
    this.expireDue(now);
    const board = this.boards.get(input.boardId);
    const identities = new Set([...(board?.tokens ?? [])].map((t) => t.userId));
    if (!identities.has(input.userId) && identities.size >= this.perBoardMax)
      throw new BoardCapacityError('per-board');
    if (!board?.tokens.size && this.snapshot(now).used >= this.max)
      throw new BoardCapacityError('concurrent-boards');
    const token: CapacityToken = { ...input, state: 'pending' };
    this.board(input.boardId).tokens.add(token);
    return token;
  }
  promote(token: CapacityToken, now = Date.now()) {
    this.expireDue(now);
    if (
      token.state !== 'pending' ||
      !this.boards.get(token.boardId)?.tokens.has(token)
    )
      throw new Error('BOARD_NOT_JOINED');
    // Transfer identity ownership atomically; late detach of the old socket is inert.
    const board = this.boards.get(token.boardId)!;
    for (const old of board.tokens)
      if (old !== token && old.userId === token.userId) {
        old.state = 'released';
        board.tokens.delete(old);
      }
    token.state = 'binding';
  }
  abort(token: CapacityToken) {
    if (token.state === 'released') return;
    const board = this.boards.get(token.boardId);
    token.state = 'released';
    if (board?.tokens.delete(token)) this.empty(board);
  }
  cancelPending(socketId: string) {
    const changed = new Set<string>();
    for (const board of this.boards.values())
      for (const token of board.tokens)
        if (token.socketId === socketId && token.state === 'pending') {
          changed.add(token.boardId);
          this.abort(token);
        }
    return changed;
  }
  detach(socketId: string, grace: boolean, now = Date.now()) {
    const changed = new Set<string>();
    for (const [boardId, board] of this.boards) {
      for (const token of board.tokens)
        if (token.socketId === socketId && token.state !== 'reconnect') {
          if (
            grace &&
            token.state === 'binding' &&
            token.sessionExpiresAt > now
          ) {
            token.state = 'reconnect';
            token.deadline = Math.min(
              now + RECONNECT_GRACE_MS,
              token.sessionExpiresAt,
            );
          } else {
            token.state = 'released';
            board.tokens.delete(token);
          }
          changed.add(boardId);
        }
      if (changed.has(boardId)) this.empty(board);
    }
    return changed;
  }
  releaseSession(sessionId: string) {
    const changed = new Set<string>();
    for (const [boardId, board] of this.boards) {
      for (const token of board.tokens)
        if (token.sessionId === sessionId) {
          token.state = 'released';
          board.tokens.delete(token);
          changed.add(boardId);
        }
      if (changed.has(boardId)) this.empty(board);
    }
    return changed;
  }
  delete(boardId: string) {
    for (const token of this.boards.get(boardId)?.tokens ?? [])
      token.state = 'released';
    this.boards.delete(boardId);
  }
  clear() {
    for (const id of this.boards.keys()) this.delete(id);
  }
}
