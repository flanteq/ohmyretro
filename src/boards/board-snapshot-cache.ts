import type { BoardsService } from './boards.service';
import {
  BoardSnapshotCore,
  prepareSnapshotCore,
  snapshotCoreBytes,
} from './board-snapshot-core';

type State = Awaited<ReturnType<BoardsService['getBoardState']>>;
export function isSnapshotRevision(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(0|[1-9][0-9]{0,18})$/.test(value) &&
    BigInt(value) <= 9223372036854775807n
  );
}
type Producer = { board: string; revision: string; active: boolean };
export type SnapshotCandidate = {
  readonly producer: Producer;
  readonly core: BoardSnapshotCore;
  readonly bytes: number;
};

// Single process, queue remains held through capture, COMMIT, projection and ACK.
export class BoardSnapshotCache {
  private readonly entries = new Map<
    string,
    { revision: string; core: BoardSnapshotCore; bytes: number }
  >();
  private readonly producers = new Map<string, Producer>();
  private bytes = 0;
  private closed = false;
  readonly counters = {
    hit: 0,
    miss: 0,
    installed: 0,
    producerSkipped: 0,
    oversized: 0,
    evicted: 0,
    discarded: 0,
  };

  constructor(
    readonly epoch: string,
    private readonly maxBytes = 64 * 1024 * 1024,
    private readonly maxEntryBytes = 2 * 1024 * 1024,
  ) {}

  get(board: string, revision: string): BoardSnapshotCore | undefined {
    if (!isSnapshotRevision(revision)) {
      this.delete(board);
      this.counters.miss++;
      return undefined;
    }
    const producing = this.producers.get(board);
    if (producing && producing.revision !== revision) this.release(producing);
    const entry = this.entries.get(board);
    if (!this.closed && entry?.revision === revision) {
      this.counters.hit++;
      this.entries.delete(board);
      this.entries.set(board, entry);
      return entry.core;
    }
    this.counters.miss++;
    if (entry) this.drop(board);
    return undefined;
  }

  // A cap on extra clone/retention preparation, NOT on all SQL core builders.
  // Never wait for a permit while holding SQL clients or the board queue.
  tryProducer(board: string, revision: string): Producer | undefined {
    if (
      !isSnapshotRevision(revision) ||
      this.closed ||
      this.producers.size >= 2 ||
      this.producers.has(board)
    ) {
      this.counters.producerSkipped++;
      return undefined;
    }
    const token = { board, revision, active: true };
    this.producers.set(board, token);
    return token;
  }

  prepare(producer: Producer, state: State): SnapshotCandidate | undefined {
    if (!this.current(producer)) return undefined;
    const bytes = snapshotCoreBytes(state, this.maxEntryBytes);
    if (bytes > this.maxEntryBytes || bytes > this.maxBytes) {
      this.counters.oversized++;
      return undefined;
    }
    return { producer, bytes, core: prepareSnapshotCore(state) };
  }

  // Caller must invoke only after the OUTER repository transaction resolves.
  install(candidate: SnapshotCandidate) {
    const { producer, core, bytes } = candidate;
    if (!this.current(producer)) {
      this.counters.discarded++;
      return;
    }
    this.drop(producer.board);
    while (this.bytes + bytes > this.maxBytes && this.entries.size) {
      for (const oldest of this.entries.keys()) {
        this.drop(oldest);
        break;
      }
      this.counters.evicted++;
    }
    this.entries.set(producer.board, {
      revision: producer.revision,
      core,
      bytes,
    });
    this.bytes += bytes;
    this.counters.installed++;
  }

  release(producer: Producer | undefined) {
    if (!producer) return;
    producer.active = false;
    if (this.producers.get(producer.board) === producer)
      this.producers.delete(producer.board);
  }

  delete(board: string) {
    this.drop(board);
    this.release(this.producers.get(board));
  }

  close() {
    this.closed = true;
    this.entries.clear();
    this.bytes = 0;
    for (const token of this.producers.values()) token.active = false;
    this.producers.clear();
  }

  get usage() {
    return {
      entries: this.entries.size,
      bytes: this.bytes,
      producers: this.producers.size,
    };
  }

  private current(token: Producer) {
    return (
      !this.closed && token.active && this.producers.get(token.board) === token
    );
  }

  private drop(board: string) {
    const entry = this.entries.get(board);
    if (entry) this.bytes -= entry.bytes;
    this.entries.delete(board);
  }
}
