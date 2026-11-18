import { randomUUID } from 'node:crypto';
import { actionItemInput } from './validation';
import { actionItemCapabilities, actionItemBoardCapabilities } from './policy';
import type { ActionItemCore } from './types';

const identity = randomUUID();
function create(extra: Record<string, unknown> = {}) {
  const issuedAt = Date.now();
  return {
    boardId: randomUUID(),
    commandId: `${issuedAt}:${randomUUID()}`,
    issuedAt,
    title: 'Decision',
    description: '',
    ...extra,
  };
}
describe('R7 validation and independent capabilities', () => {
  it('validates calendar dates, Unicode lengths and immutable source patch', () => {
    for (const date of [
      '2026-02-29',
      '2024-02-30',
      '2026-13-01',
      '0000-01-01',
      '2026-01-01T12:00:00Z',
    ])
      expect(() =>
        actionItemInput('action-item:create', create({ dueDate: date })),
      ).toThrow('VALIDATION_ERROR');
    for (const date of ['2024-02-29', '2000-01-01', null])
      expect(() =>
        actionItemInput('action-item:create', create({ dueDate: date })),
      ).not.toThrow();
    expect(() =>
      actionItemInput(
        'action-item:create',
        create({ title: '😀'.repeat(200) }),
      ),
    ).not.toThrow();
    expect(() =>
      actionItemInput(
        'action-item:create',
        create({ title: '😀'.repeat(201) }),
      ),
    ).toThrow();
    expect(() =>
      actionItemInput('action-item:create', create({ sourceCardId: '' })),
    ).toThrow();
    expect(() =>
      actionItemInput('action-item:update', {
        ...create(),
        title: undefined,
        description: undefined,
        actionItemId: randomUUID(),
        expectedVersion: '1',
        patch: { sourceCardId: null },
      }),
    ).toThrow();
    expect(() =>
      actionItemInput('action-item:create', create({ title: '\ud800' })),
    ).toThrow();
  });
  it('separates readonly assignee rights from card authors and cancellation', () => {
    const item = { assigneeId: identity, status: 'open' } as ActionItemCore;
    expect(
      actionItemCapabilities(
        { phase: 'closed', is_guest: false },
        'readonly',
        identity,
        item,
      ),
    ).toEqual({
      canEditMetadata: false,
      canDelete: false,
      allowedStatuses: ['open', 'in_progress', 'done'],
    });
    expect(
      actionItemCapabilities(
        { phase: 'closed', is_guest: false },
        'readonly',
        identity,
        { ...item, status: 'cancelled' },
      ).allowedStatuses,
    ).toEqual([]);
    expect(
      actionItemCapabilities(
        { phase: 'created', is_guest: false },
        'moderator',
        identity,
        item,
      ).allowedStatuses,
    ).toContain('cancelled');
    expect(
      actionItemBoardCapabilities(
        { phase: 'discussion', is_guest: true },
        'owner',
      ),
    ).toEqual({ canCreate: false, createUnavailableReason: 'guest' });
    expect(
      actionItemCapabilities(
        { phase: 'closed', is_guest: false },
        null,
        identity,
        item,
      ).allowedStatuses,
    ).toEqual([]);
  });
});
