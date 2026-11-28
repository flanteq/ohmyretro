import type { CommandReceipt, CommandRefs } from './boards.types';
import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BoardsRepository } from './boards.repository';
import {
  COMMAND_CAPACITY,
  CommandInput,
  CleanupRef,
  validateCommand,
  validateUnseen,
} from './board-command.types';

@Injectable()
export class CommandReceiptsRepository {
  constructor(private readonly boards: BoardsRepository) {}

  async lookup(
    db: PoolClient,
    actor: string,
    scope: string,
    operation: string,
    input: CommandInput,
    fingerprint: string,
  ) {
    validateCommand(input);
    const { rows } = await db.query<CommandReceipt>(
      `SELECT * FROM board_command_receipts
      WHERE actor_id=$1 AND scope=$2 AND operation=$3 AND command_id=$4`,
      [actor, scope, operation, input.commandId],
    );
    const receipt = rows[0];
    if (receipt) {
      if (scope !== 'global') {
        // Caller checks active board/current generation under its board lock
        // before projecting a replay. A preflight lookup is only an opaque hint.
        if (
          (input.expectedLifecycleGeneration ?? '0') !==
          (receipt.result_lifecycle_generation ?? '0')
        )
          throw new Error('BOARD_LIFECYCLE_STALE');
      }
      if (
        receipt.fingerprint !== fingerprint ||
        Number(receipt.issued_at) !== input.issuedAt
      )
        throw new Error('COMMAND_ID_REUSED');
      if (new Date(receipt.expires_at).getTime() <= Date.now())
        throw new Error('COMMAND_EXPIRED');
      return receipt;
    }
    validateUnseen(input);
    const { rows: count } = await db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM board_command_receipts
      WHERE actor_id=$1 AND scope=$2 AND expires_at>clock_timestamp()`,
      [actor, scope],
    );
    if (count[0].count >= COMMAND_CAPACITY) throw new Error('COMMAND_CAPACITY');
    return null;
  }
  async record(
    db: PoolClient,
    actor: string,
    scope: string,
    operation: string,
    input: CommandInput,
    fingerprint: string,
    boardId: string,
    changed: boolean,
    refs: CommandRefs,
    cleanup: CleanupRef[],
    revision: string | null,
    resultGeneration?: string,
  ) {
    await db.query(
      `INSERT INTO board_command_receipts(actor_id,scope,operation,command_id,issued_at,fingerprint,
      board_id,changed,refs,cleanup,commit_revision,lifecycle_generation,result_lifecycle_generation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        actor,
        scope,
        operation,
        input.commandId,
        input.issuedAt,
        fingerprint,
        boardId,
        changed,
        JSON.stringify(refs),
        JSON.stringify(cleanup),
        revision,
        input.expectedLifecycleGeneration ?? '0',
        resultGeneration ?? input.expectedLifecycleGeneration ?? '0',
      ],
    );
  }
  async cleanupSince(db: PoolClient, boardId: string, revision: string) {
    const { rows } = await db.query<Pick<CommandReceipt, 'cleanup'>>(
      `SELECT cleanup FROM board_command_receipts WHERE board_id=$1 AND commit_revision>$2
      ORDER BY commit_revision`,
      [boardId, revision],
    );
    return rows.flatMap((row) => row.cleanup);
  }
  async prune() {
    return this.boards.transaction(async (db) =>
      db.query(`DELETE FROM board_command_receipts WHERE ctid IN
      (SELECT ctid FROM board_command_receipts WHERE expires_at<clock_timestamp() ORDER BY expires_at LIMIT 1000)`),
    );
  }
}
