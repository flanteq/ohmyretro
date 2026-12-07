import { projectEvent, projectBoard } from './board-projections';
import type { BoardPhaseState } from './boards.types';
import { Injectable, Optional } from '@nestjs/common';
import { SecuritySettings } from '../auth/security.settings';
import { commandFingerprint } from './board-command.types';
import { randomUUID } from 'node:crypto';
import { CardEditLocks } from './card-edit-locks';
import type { BoardTransaction } from './board-transaction';
import { BoardPresentation } from './board-presentation';
import { BoardCue } from './board-cue';

export type BoardChange = {
  event: string;
  payload: unknown;
  socketId?: string;
};
export type BoardSubscription = {
  boardId: string;
  joinRequestId: string;
  subscriptionId: string;
  epoch: string;
  revision: number;
  socketId: string;
  needsSync: boolean;
};

// One process owns the queue, ephemeral state and personalized publication cursor.
@Injectable()
export class BoardCoordinator {
  readonly epoch = randomUUID();
  readonly presentation: BoardPresentation;
  readonly cue = new BoardCue();
  constructor(@Optional() settings?: SecuritySettings) {
    this.presentation = new BoardPresentation(
      this.epoch,
      Date.now,
      (operation, business) => {
        if (!settings) throw new Error('AUTH_UNAUTHORIZED');
        return commandFingerprint(operation, business, settings.jwtSecret);
      },
    );
  }
  private publisher: (
    boardId: string,
    event: string,
    payload: unknown,
  ) => void = () => {};
  private streamPublisher?: (
    socketId: string,
    event: string,
    payload: unknown,
    volatile?: boolean,
  ) => void;
  private pending = new Map<string, BoardChange[]>();
  private subscriptions = new Map<string, BoardSubscription>();
  private markers = new Map<string, string>();
  private anonymousBoards = new Map<string, boolean>();
  rememberBoard(board: { id: string; anonymous: boolean }) {
    this.anonymousBoards.set(board.id, board.anonymous);
  }
  anonymous(boardId: string) {
    return this.anonymousBoards.get(boardId);
  }
  forgetBoard(boardId: string) {
    this.anonymousBoards.delete(boardId);
  }
  private deletedBoards = new Set<string>();
  private expiringBoards = new Map<string, 'sent' | 'deferred' | 'scheduled'>();
  private publishFailures = new Set<string>();
  private deletedHandler: (boardId: string) => void = () => {};
  private reconciler: (context: BoardTransaction) => Promise<void> = () =>
    Promise.resolve();
  setReconciler(callback: (context: BoardTransaction) => Promise<void>) {
    this.reconciler = callback;
  }
  beforeChange(context: BoardTransaction) {
    return this.reconciler(context);
  }
  readonly edits = new CardEditLocks((boardId, edit, socketId) => {
    const changes: BoardChange[] = [
      {
        event: 'event:card:editing',
        payload: projectEvent('event:card:editing', edit),
      },
    ];
    if (this.anonymous(boardId))
      changes.push({
        event: 'state:edit:own',
        payload:
          'released' in edit
            ? null
            : { cardId: edit.cardId, editId: edit.editId },
        socketId,
      });
    this.emitChanges(boardId, changes);
  });
  setDeletedHandler(handler: (boardId: string) => void) {
    this.deletedHandler = handler;
  }
  hasDirty(boardId: string) {
    return (
      this.publishFailures.has(boardId) ||
      [...this.subscriptions.values()].some(
        (sub) => sub.boardId === boardId && sub.needsSync,
      )
    );
  }
  setPublisher(
    publisher: (boardId: string, event: string, payload: unknown) => void,
  ) {
    this.publisher = publisher;
  }
  setStreamPublisher(
    publisher: (
      socketId: string,
      event: string,
      payload: unknown,
      volatile?: boolean,
    ) => void,
  ) {
    this.streamPublisher = publisher;
  }
  run<T>(boardId: string, operation: () => Promise<T>): Promise<T> {
    return this.edits.run(boardId, async () => {
      this.publishFailures.delete(boardId);
      this.pending.set(boardId, []);
      try {
        return await operation();
      } finally {
        const changes = this.pending.get(boardId) ?? [];
        this.pending.delete(boardId);
        const deleted = this.deletedBoards.delete(boardId);
        const expiry = this.expiringBoards.get(boardId);
        if (expiry === 'sent') this.finishExpiry(boardId);
        else if (expiry === 'deferred') {
          this.expiringBoards.set(boardId, 'scheduled');
          // The admitted command settles its ACK before the client sees the
          // terminal signal and may close its transport.
          setImmediate(() => {
            this.signal(boardId, 'event:board:expired', {
              code: 'BOARD_NOT_FOUND',
            });
            this.finishExpiry(boardId);
          }).unref();
        } else if (!expiry) {
          this.publish(boardId, changes);
          if (deleted) this.deletedHandler(boardId);
        }
      }
    });
  }
  subscribe(socketId: string, boardId: string, joinRequestId: string) {
    this.subscriptions.set(socketId, {
      socketId,
      boardId,
      joinRequestId,
      subscriptionId: randomUUID(),
      epoch: this.epoch,
      revision: 0,
      needsSync: false,
    });
    return this.cursor(socketId)!;
  }
  unsubscribe(socketId: string) {
    this.subscriptions.delete(socketId);
  }
  cursor(
    socketId: string,
  ): Omit<BoardSubscription, 'socketId' | 'needsSync'> | null {
    const sub = this.subscriptions.get(socketId);
    if (!sub) return null;
    return {
      boardId: sub.boardId,
      joinRequestId: sub.joinRequestId,
      subscriptionId: sub.subscriptionId,
      epoch: sub.epoch,
      revision: sub.revision,
    };
  }
  needsSync(socketId: string) {
    return this.subscriptions.get(socketId)?.needsSync ?? true;
  }
  dirty(boardId: string) {
    for (const sub of this.subscriptions.values())
      if (sub.boardId === boardId) sub.needsSync = true;
  }
  marker(boardId: string) {
    return this.markers.get(boardId);
  }
  remember(boardId: string, revision: string) {
    this.markers.set(boardId, String(revision));
  }
  emit(boardId: string, event: string, payload: unknown, socketId?: string) {
    const change = { event, payload: projectEvent(event, payload), socketId };
    this.emitChanges(boardId, [change]);
  }
  private emitChanges(boardId: string, changes: BoardChange[]) {
    const pending = this.pending.get(boardId);
    if (pending) pending.push(...changes);
    else this.publish(boardId, changes);
  }
  signal(boardId: string, event: string, payload: unknown, volatile = false) {
    if (event !== 'event:board:expired' && this.expiringBoards.has(boardId))
      return;
    for (const sub of this.subscriptions.values())
      if (sub.boardId === boardId) {
        try {
          this.streamPublisher?.(
            sub.socketId,
            'board:signal',
            {
              ...this.cursor(sub.socketId),
              event,
              payload: projectEvent(event, payload),
            },
            volatile,
          );
        } catch {
          /* Best effort hints do not advance the reliable head. */
        }
      }
  }
  private publish(boardId: string, changes: BoardChange[]) {
    if (!changes.length) return;
    if (!this.streamPublisher) {
      for (const change of changes)
        try {
          this.publisher(boardId, change.event, change.payload);
        } catch {
          this.dirty(boardId);
        }
      return;
    }
    for (const sub of this.subscriptions.values()) {
      if (sub.boardId !== boardId) continue;
      const visible = changes
        .filter(
          (change) => !change.socketId || change.socketId === sub.socketId,
        )
        .map(({ event, payload }) => ({ event, payload }));
      if (!visible.length) continue;
      sub.revision++;
      if (!Number.isSafeInteger(sub.revision)) {
        sub.needsSync = true;
        sub.revision = Number.MAX_SAFE_INTEGER;
      }
      try {
        this.streamPublisher(sub.socketId, 'board:event', {
          ...this.cursor(sub.socketId),
          changes: sub.needsSync ? [] : visible,
          ...(sub.needsSync ? { needsSync: true } : {}),
        });
      } catch {
        sub.needsSync = true;
        this.publishFailures.add(boardId);
      }
    }
  }
  phase(
    board: Pick<BoardPhaseState, 'id'> & Partial<BoardPhaseState>,
    cleanup = true,
  ) {
    if (board.anonymous !== undefined)
      this.rememberBoard({ id: board.id, anonymous: board.anonymous });
    this.stopPresentation(board.id);
    const { commit_revision, ...visible } = board;
    delete visible.last_activity_at;
    if (commit_revision !== undefined)
      this.remember(board.id, String(commit_revision));
    if (cleanup) this.edits.invalidate(board.id);
    this.emit(board.id, 'state:board:phase', projectBoard(visible));
    this.emit(board.id, 'state:timer', board.timers ?? null);
  }
  deleted(
    boardId: string,
    lifecycle?: { reason: 'trashed'; lifecycleGeneration: string },
  ) {
    this.stopPresentation(boardId);
    this.edits.invalidate(boardId);
    this.emit(boardId, 'event:board:delete', { boardId, ...lifecycle });
    this.markers.delete(boardId);
    this.presentation.delete(boardId);
    if (this.pending.has(boardId)) this.deletedBoards.add(boardId);
    else this.deletedHandler(boardId);
  }
  isExpiring(boardId: string) {
    return this.expiringBoards.has(boardId);
  }
  expired(boardId: string, deferUntilAck = false) {
    if (this.expiringBoards.has(boardId)) return;
    if (this.pending.has(boardId)) {
      this.expiringBoards.set(boardId, deferUntilAck ? 'deferred' : 'sent');
      if (deferUntilAck) return;
    }
    this.signal(boardId, 'event:board:expired', { code: 'BOARD_NOT_FOUND' });
    if (!this.pending.has(boardId)) this.finishExpiry(boardId);
  }
  private finishExpiry(boardId: string) {
    this.expiringBoards.delete(boardId);
    this.deletedHandler(boardId);
    this.edits.invalidate(boardId);
    this.markers.delete(boardId);
    this.presentation.delete(boardId);
  }
  stopPresentation(boardId: string) {
    const plan = this.presentation.prepareSystemStop(boardId);
    if (plan)
      this.emit(boardId, 'state:presentation', this.presentation.commit(plan));
  }
}
