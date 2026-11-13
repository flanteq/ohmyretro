import { Injectable } from '@nestjs/common';
import { CardEditLocks } from './card-edit-locks';

// One process owns both the lease queue and publication after a database commit.
@Injectable()
export class BoardCoordinator {
  private publisher: (boardId: string, event: string, payload: any) => void =
    () => {};
  readonly edits = new CardEditLocks((boardId, edit) =>
    this.emit(boardId, 'event:card:editing', edit),
  );

  setPublisher(
    publisher: (boardId: string, event: string, payload: any) => void,
  ) {
    this.publisher = publisher;
  }

  run<T>(boardId: string, operation: () => Promise<T>) {
    return this.edits.run(boardId, operation);
  }

  emit(boardId: string, event: string, payload: any) {
    this.publisher(boardId, event, payload);
  }

  phase(board: any) {
    this.edits.invalidate(board.id);
    this.emit(board.id, 'state:board:phase', board);
    this.emit(board.id, 'state:timer', board.timers ?? null);
  }

  deleted(boardId: string) {
    this.edits.invalidate(boardId);
    this.emit(boardId, 'event:board:delete', { boardId });
  }
}
