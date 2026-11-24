import { randomUUID } from 'node:crypto';

export const CARD_EDIT_TTL = 35000;
export type CardEdit = {
  cardId: string;
  editId: string;
  userId: string;
  name: string;
};
type Lease = CardEdit & {
  socketId: string;
  boardId: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
};

// Ephemeral leases: drafts never replace persisted text until an explicit save.
export class CardEditLocks {
  private leases = new Map<string, Lease>();
  private queues = new Map<string, Promise<void>>();
  private epochs = new Map<string, number>();
  constructor(
    private emit: (
      boardId: string,
      edit: CardEdit | { cardId: string; editId: string; released: true },
      socketId: string,
    ) => void,
  ) {}
  epoch(boardId: string) {
    return this.epochs.get(boardId) || 0;
  }
  run<T>(boardId: string, action: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(boardId) || Promise.resolve()).then(action);
    const tail = result.then(
      () => {},
      () => {},
    );
    this.queues.set(boardId, tail);
    void tail.then(() => {
      if (this.queues.get(boardId) === tail) {
        this.queues.delete(boardId);
        if (!this.snapshot(boardId).length) this.epochs.delete(boardId);
      }
    });
    return result;
  }
  private key(boardId: string, cardId: string) {
    return `${boardId}:${cardId.toLowerCase()}`;
  }
  private public(lease: Lease): CardEdit {
    return {
      cardId: lease.cardId,
      editId: lease.editId,
      userId: lease.userId,
      name: lease.name,
    };
  }
  snapshot(boardId: string) {
    return [...this.leases.values()]
      .filter((lease) => lease.boardId === boardId)
      .map((lease) => this.public(lease));
  }
  own(boardId: string, socketId: string) {
    const lease = [...this.leases.values()].find(
      (lease) =>
        lease.boardId === boardId &&
        lease.socketId === socketId &&
        lease.expiresAt > Date.now(),
    );
    return lease ? { cardId: lease.cardId, editId: lease.editId } : null;
  }
  refs(boardId: string) {
    return [...this.leases.values()]
      .filter((lease) => lease.boardId === boardId)
      .map(({ cardId, editId, socketId }) => ({ cardId, editId, socketId }));
  }
  private schedule(lease: Lease) {
    clearTimeout(lease.timer);
    lease.expiresAt = Date.now() + CARD_EDIT_TTL;
    lease.timer = setTimeout(() => this.release(lease), CARD_EDIT_TTL);
    lease.timer.unref?.();
  }
  acquire(
    boardId: string,
    cardId: string,
    socketId: string,
    userId: string,
    name: string,
  ) {
    cardId = cardId.toLowerCase();
    if (this.leases.has(this.key(boardId, cardId)))
      throw new Error('CARD_EDIT_LOCKED');
    if ([...this.leases.values()].some((lease) => lease.socketId === socketId))
      throw new Error('CARD_EDIT_ALREADY_ACTIVE');
    const lease = {
      boardId,
      cardId,
      socketId,
      userId,
      name,
      editId: randomUUID(),
    } as Lease;
    this.leases.set(this.key(boardId, cardId), lease);
    this.schedule(lease);
    this.emit(boardId, this.public(lease), socketId);
    return this.public(lease);
  }
  assertOwner(
    boardId: string,
    cardId: string,
    editId: string,
    socketId: string,
  ) {
    const lease = this.leases.get(this.key(boardId, cardId));
    if (lease && lease.expiresAt <= Date.now()) this.release(lease);
    if (
      !lease ||
      lease.expiresAt <= Date.now() ||
      lease.editId !== editId ||
      lease.socketId !== socketId
    )
      throw new Error('CARD_EDIT_EXPIRED');
    return lease;
  }
  renew(boardId: string, cardId: string, editId: string, socketId: string) {
    this.schedule(this.assertOwner(boardId, cardId, editId, socketId));
  }
  cancel(boardId: string, cardId: string, editId: string, socketId: string) {
    const lease = this.leases.get(this.key(boardId, cardId));
    if (lease?.editId === editId && lease.socketId === socketId)
      this.release(lease);
  }
  assertUnlocked(boardId: string, ids: string[]) {
    for (const id of ids) {
      const lease = this.leases.get(this.key(boardId, id));
      if (lease && lease.expiresAt <= Date.now()) this.release(lease);
    }
    if (ids.some((id) => this.leases.has(this.key(boardId, id))))
      throw new Error('CARD_EDIT_LOCKED');
  }
  private release(lease: Lease) {
    if (this.leases.get(this.key(lease.boardId, lease.cardId)) !== lease)
      return;
    clearTimeout(lease.timer);
    this.leases.delete(this.key(lease.boardId, lease.cardId));
    try {
      this.emit(
        lease.boardId,
        {
          cardId: lease.cardId,
          editId: lease.editId,
          released: true,
        },
        lease.socketId,
      );
    } catch {
      /* Publication cannot interrupt lease cleanup. */
    }
  }
  releaseSocket(socketId: string) {
    for (const lease of this.leases.values())
      if (lease.socketId === socketId) this.release(lease);
  }
  invalidate(boardId: string, userId?: string) {
    if (this.queues.has(boardId))
      this.epochs.set(boardId, this.epoch(boardId) + 1);
    for (const lease of this.leases.values())
      if (lease.boardId === boardId && (!userId || lease.userId === userId))
        this.release(lease);
  }
  invalidateExcept(boardId: string, userId: string, keep: Set<string>) {
    const canonicalKeep = new Set([...keep].map((id) => id.toLowerCase()));
    for (const lease of this.leases.values())
      if (
        lease.boardId === boardId &&
        lease.userId === userId &&
        !canonicalKeep.has(lease.cardId)
      )
        this.release(lease);
  }
  destroy() {
    for (const lease of this.leases.values()) clearTimeout(lease.timer);
    this.leases.clear();
    this.epochs.clear();
  }
}
