import {
  activeBoardSql,
  assertActiveBoard,
  assertLifecycleGeneration,
  parseLifecycleGeneration,
} from './board-lifecycle';
import type { BoardRow } from '../boards.types';
const board = (generation: string, trashed = false) =>
  ({
    lifecycle_generation: generation,
    trashed_at: trashed ? new Date() : null,
  }) as BoardRow;
describe('board lifecycle fencing foundations', () => {
  it('keeps legacy generation-zero commands valid but fences their first execution after restore', () => {
    expect(() =>
      assertLifecycleGeneration(board('0'), undefined),
    ).not.toThrow();
    expect(() => assertLifecycleGeneration(board('2'), undefined)).toThrow(
      'BOARD_LIFECYCLE_STALE',
    );
    expect(() => assertLifecycleGeneration(board('2'), '0')).toThrow(
      'BOARD_LIFECYCLE_STALE',
    );
    expect(() => assertLifecycleGeneration(board('2'), '2')).not.toThrow();
  });
  it('masks absent/trashed boards, independently of their retained public/protected ACL', () => {
    expect(() => assertActiveBoard(null)).toThrow('BOARD_NOT_FOUND');
    expect(() => assertActiveBoard(board('1', true))).toThrow(
      'BOARD_NOT_FOUND',
    );
    expect(() => assertActiveBoard(board('2'))).not.toThrow();
    expect(activeBoardSql('page')).toContain('page.trashed_at IS NULL');
    expect(activeBoardSql('page')).toContain(
      'page.expires_at <= clock_timestamp()',
    );
    expect(() => activeBoardSql('b; DROP TABLE boards')).toThrow();
  });
  it.each([null, 0, '', '00', '-1', '1.0', '9223372036854775808', ['0']])(
    'rejects ambiguous/overflowed generation %p',
    (value) => {
      expect(() => parseLifecycleGeneration(value)).toThrow('VALIDATION_ERROR');
    },
  );
});
