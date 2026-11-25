import { describe, it, expect, vi } from 'vitest';
import {
  actionItemForm,
  actionItemFormError,
  actionItemPayload,
  actionItemPatch,
  actionItemMatchesFilter,
  actionItemDraftConflicts,
  actionItemUpdateIntent,
  reapplyActionItemDraft,
  sourceActionItems,
  assigneeLabel,
  formatActionDate,
  actionItemOverdue,
  validCalendarDate,
  actionItemCounts,
  actionItemSummaryCounts,
  actionItemRatio,
  actionItemToday,
  actionItemDueDateMinimum,
  actionItemDueDateError,
  actionItemRowProjection,
} from '../src/lib/action-items';
import { applyBoardEvent } from '../src/lib/board-state';

describe('action item boundaries', () => {
  it('excludes cancelled items from progress without removing them from the list', () => {
    const items = [
      { id: 'done-1', status: 'done' },
      { id: 'done-2', status: 'done' },
      { id: 'cancelled', status: 'cancelled' },
    ];
    expect(actionItemRatio(items)).toBe('2/2');
    expect(items).toHaveLength(3);
    expect(actionItemMatchesFilter(items[2], 'all')).toBe(true);
    expect(actionItemMatchesFilter(items[2], 'unfinished')).toBe(false);
    expect(actionItemRatio([items[2]])).toBe('0/0');
    expect(
      actionItemSummaryCounts({
        actionItemsTotal: 3,
        actionItemsDone: 2,
        actionItemsOpen: 0,
      }),
    ).toEqual({ done: 2, total: 2 });
    expect(
      actionItemSummaryCounts({
        actionItemsTotal: 4,
        actionItemsDone: 1,
        actionItemsOpen: 2,
      }),
    ).toEqual({ done: 1, total: 3 });
  });
  it('counts done explicitly and preserves unchanged overdue dates under the default strict policy', () => {
    expect(
      actionItemCounts([
        { status: 'open' },
        { status: 'in_progress' },
        { status: 'done' },
        { status: 'cancelled' },
      ]),
    ).toEqual({ done: 1, total: 3 });
    expect(actionItemRatio([])).toBe('0/0');
    const form = {
      ...actionItemForm(),
      title: 'Own title',
      dueDate: '2026-11-17',
    };
    expect(
      actionItemFormError(form, {
        initial: { dueDate: '2026-11-17' },
        today: '2026-11-18',
      }),
    ).toBe('');
    expect(actionItemFormError(form, { today: '2026-11-18' })).toBe(
      'dateInPast',
    );
    expect(actionItemDueDateMinimum(form, {}, '2026-11-18')).toBe('2026-11-18');
    expect(
      actionItemFormError(
        { ...form, dueDate: '2026-11-16' },
        { initial: form, today: '2026-11-18' },
      ),
    ).toBe('dateInPast');
    expect(
      actionItemFormError(
        { ...form, dueDate: '' },
        { initial: form, today: '2026-11-18' },
      ),
    ).toBe('');
    expect(
      actionItemToday('2026-11-18', Date.parse('2026-11-19T00:00:01Z')),
    ).toBe('2026-11-19');
    const state = {
      actionItems: [
        { id: 'A', status: 'done' },
        { id: 'B', status: 'cancelled' },
      ],
    };
    applyBoardEvent(state, 'event:action-item:delete', {
      id: 'A',
      boardId: 'board',
    });
    expect(state.actionItems).toEqual([{ id: 'B', status: 'cancelled' }]);
    expect(state.actionItemDeletion.id).toBe('A');
  });
  it('uses the server UTC day for active overdue sections, including due-today and finished exclusions', () => {
    const yesterday = { status: 'open', dueDate: '2026-11-17' };
    expect(actionItemOverdue(yesterday, '2026-11-18')).toBe(true);
    expect(actionItemOverdue(yesterday, '2026-11-17')).toBe(false);
    expect(actionItemMatchesFilter(yesterday, 'overdue', '2026-11-18')).toBe(
      true,
    );
    for (const status of ['done', 'cancelled'])
      expect(
        actionItemMatchesFilter(
          { ...yesterday, status },
          'overdue',
          '2026-11-18',
        ),
      ).toBe(false);
    expect(
      actionItemMatchesFilter(
        { ...yesterday, dueDate: null },
        'unfinished',
        '2026-11-18',
      ),
    ).toBe(true);
    expect(
      actionItemMatchesFilter(
        { ...yesterday, status: 'done' },
        'unfinished',
        '2026-11-18',
      ),
    ).toBe(false);
  });
  it('pins a dirty draft to its original version when a newer detail refresh arrives', () => {
    const v1 = {
      id: 'item',
      title: 'Original',
      description: 'Before',
      version: '9007199254740993',
    };
    const initial = actionItemForm(v1),
      form = { ...initial, title: 'Local draft' };
    const v2 = { ...v1, title: 'Remote change', version: '9007199254740994' };
    expect(actionItemDraftConflicts(v1.version, v2)).toBe(true);
    const intent = actionItemUpdateIntent(v1.id, v1.version, form, initial);
    expect(intent.payload).toEqual({
      actionItemId: 'item',
      expectedVersion: v1.version,
      patch: { title: 'Local draft' },
    });
    expect(form.title).toBe('Local draft');
    expect(
      actionItemDraftConflicts(v1.version, {
        ...v1,
        capabilities: { canEditMetadata: false },
      }),
    ).toBe(false);
  });
  it('reapplies only intentional changed fields and requires a separate save against the new base', () => {
    const v1 = {
      id: 'item',
      version: '1',
      title: 'Original',
      description: 'Before',
      assigneeId: 'old',
      dueDate: '2026-11-18',
    };
    const initial = actionItemForm(v1),
      form = { ...initial, title: 'My draft', dueDate: '' };
    const v2 = {
      ...v1,
      version: '2',
      title: 'Remote title',
      description: 'Remote description',
      assigneeId: 'new',
      dueDate: '2026-11-20',
    };
    const rebased = reapplyActionItemDraft(form, initial, v2);
    expect(rebased).toEqual({
      baseVersion: '2',
      initial: actionItemForm(v2),
      form: {
        title: 'My draft',
        description: 'Remote description',
        assigneeId: 'new',
        dueDate: '',
      },
    });
    expect(form.description).toBe('Before'); // The original input is never mutated.
    expect(v2.title).toBe('Remote title'); // Reapply itself performs no write.
    const intent = actionItemUpdateIntent(
      'item',
      rebased.baseVersion,
      rebased.form,
      rebased.initial,
    );
    expect(intent.payload).toEqual({
      actionItemId: 'item',
      expectedVersion: '2',
      patch: { title: 'My draft', dueDate: null },
    });
    expect(
      actionItemDraftConflicts(rebased.baseVersion, { ...v2, version: '3' }),
    ).toBe(true);
  });
  it('keeps an unknown update immutable despite detail changes and forbids rebasing it', () => {
    const initial = actionItemForm({ title: 'v1' }),
      form = { ...initial, title: 'Sent once' };
    const unknown = actionItemUpdateIntent('item', '1', form, initial);
    Object.freeze(unknown.payload);
    Object.freeze(unknown);
    const current = {
      id: 'item',
      version: '2',
      title: 'Possibly my committed update',
    };
    expect(
      actionItemUpdateIntent(
        'item',
        current.version,
        { ...form, title: 'New value' },
        actionItemForm(current),
        unknown,
      ),
    ).toBe(unknown);
    expect(unknown.payload.expectedVersion).toBe('1');
    expect(reapplyActionItemDraft(form, initial, current, unknown)).toBeNull();
  });
  it('keeps exact source links when root and child are regrouped or detached', () => {
    const state = {
      board: {},
      cards: [{ id: 'root' }, { id: 'child', parent: 'root' }],
      comments: [{ id: 'comment', card: 'child' }],
      edits: [{ cardId: 'child', editId: 'same' }],
      actionItems: [
        {
          id: 'a',
          sourceCardId: 'root',
          capabilities: { canEditMetadata: true },
        },
        { id: 'b', sourceCardId: 'child', title: 'Commitment' },
      ],
    };
    const edits = state.edits,
      comments = state.comments;
    applyBoardEvent(state, 'event:action-item:upsert', {
      id: 'a',
      sourceCardId: null,
      version: '9007199254740993',
      capabilities: { canEditMetadata: true },
    });
    expect(sourceActionItems(state.actionItems, 'root')).toEqual([]);
    expect(
      sourceActionItems(state.actionItems, 'child').map((item) => item.id),
    ).toEqual(['b']);
    expect(state.actionItems[0].capabilities).toBeUndefined();
    expect(state.actionItems[0].version).toBe('9007199254740993');
    expect(state.edits).toBe(edits);
    expect(state.comments).toBe(comments);
    expect(state.cards[1].parent).toBe('root');
  });
  it('does not retain stale personal capabilities after role or phase events', () => {
    for (const [event, payload] of [
      ['event:role:set', { client: 'u', role: 'readonly' }],
      ['state:board:phase', { phase: 'closed' }],
    ]) {
      const state = {
        board: { actionItemCapabilities: { canCreate: true } },
        users: [{ id: 'u', role: 'moderator' }],
        actionItems: [
          { id: 'a', capabilities: { allowedStatuses: ['cancelled'] } },
        ],
      };
      applyBoardEvent(state, event, payload);
      expect(state.board.actionItemCapabilities).toBeUndefined();
      expect(state.actionItems[0].capabilities).toBeUndefined();
    }
  });
  it('starts manual creation without previous source text or assignee', () => {
    const previous = {
      title: 'Old',
      description: 'Source',
      assigneeId: 'u',
      dueDate: '2026-11-18',
    };
    expect(actionItemForm(previous)).toEqual(previous);
    expect(actionItemPayload(actionItemForm())).toEqual({
      title: '',
      description: '',
      assigneeId: null,
      dueDate: null,
    });
  });
  it('does not reassign an unchanged unavailable assignee while editing other metadata', () => {
    const initial = actionItemForm({
      title: 'Before',
      assigneeId: 'retained-without-access',
    });
    expect(actionItemPatch({ ...initial, title: 'After' }, initial)).toEqual({
      title: 'After',
    });
    expect(actionItemPatch({ ...initial, assigneeId: '' }, initial)).toEqual({
      assigneeId: null,
    });
  });
  it('counts Unicode codepoints and validates calendar dates without truncation', () => {
    const form = actionItemForm({
      title: '😀'.repeat(200),
      description: '界'.repeat(8000),
    });
    expect(actionItemFormError(form)).toBe('');
    expect(actionItemFormError({ ...form, title: form.title + '😀' })).toBe(
      'titleLong',
    );
    expect(
      actionItemFormError({ ...form, description: form.description + 'a' }),
    ).toBe('descriptionLong');
    expect(validCalendarDate('2024-02-29')).toBe(true);
    expect(validCalendarDate('0000-01-01')).toBe(false);
    expect(validCalendarDate('2026-02-29')).toBe(false);
    expect(validCalendarDate('2026-11-18T00:00Z')).toBe(false);
    expect(actionItemFormError({ ...form, dueDate: '2026-02-30' })).toBe(
      'invalidDate',
    );
  });
  it('uses one UTC calendar date across host/client zones, only for active items', () => {
    const item = { status: 'in_progress', dueDate: '2026-11-18' };
    expect(actionItemOverdue(item, Date.parse('2026-11-18T23:59:59Z'))).toBe(
      false,
    );
    expect(actionItemOverdue(item, Date.parse('2026-11-19T00:00:00Z'))).toBe(
      true,
    );
    expect(
      actionItemOverdue({ ...item, status: 'done' }, Date.parse('2026-11-20')),
    ).toBe(false);
    expect(formatActionDate('2026-11-18', 'en')).toBe(
      new Intl.DateTimeFormat('en', {
        dateStyle: 'medium',
        timeZone: 'UTC',
      }).format(new Date('2026-11-18T00:00:00Z')),
    );
  });
  it('distinguishes equal names without treating an assignee as the card author', () => {
    const people = [
      { id: 'a', name: 'Alex', discriminator: 'a' },
      { id: 'b', name: 'Alex', discriminator: 'b' },
    ];
    expect(assigneeLabel(people[0], people)).toBe('Alex · a');
    expect(assigneeLabel(people[1], people)).toBe('Alex · b');
    expect(assigneeLabel(people[0], [people[0], people[0]])).toBe('Alex');
  });
});

describe('due date policies', () => {
  it('explicit dev policy still permits past dates without disabling format checks', async () => {
    vi.resetModules();
    vi.doMock('../../src/action-items/development-policy.ts', () => ({
      DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES: true,
    }));
    try {
      const development = await import('../src/lib/action-items');
      const form = {
        ...development.actionItemForm(),
        title: 'Fixture',
        dueDate: '2026-11-17',
      };
      expect(
        development.actionItemFormError(form, { today: '2026-11-18' }),
      ).toBe('');
      expect(development.actionItemDueDateMinimum(form, {}, '2026-11-18')).toBe(
        '2000-01-01',
      );
      expect(
        development.actionItemFormError(
          { ...form, dueDate: '2026-02-31' },
          { today: '2026-11-18' },
        ),
      ).toBe('invalidDate');
    } finally {
      vi.doUnmock('../../src/action-items/development-policy.ts');
      vi.resetModules();
    }
  });
  it('retains the original overdue date but blocks new past dates when the shared flag is false', async () => {
    vi.resetModules();
    vi.doMock('../../src/action-items/development-policy.ts', () => ({
      DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES: false,
    }));
    try {
      const strict = await import('../src/lib/action-items');
      const initial = { dueDate: '2026-11-17' },
        same = {
          title: 'Existing',
          description: '',
          assigneeId: '',
          dueDate: initial.dueDate,
        };
      expect(
        strict.actionItemFormError(same, { initial, today: '2026-11-18' }),
      ).toBe('');
      expect(strict.actionItemDueDateMinimum(same, initial, '2026-11-18')).toBe(
        '2026-11-17',
      );
      const changed = { ...same, dueDate: '2026-11-16' };
      expect(
        strict.actionItemFormError(changed, {
          initial,
          today: '2026-11-18',
        }),
      ).toBe('dateInPast');
      expect(
        strict.actionItemDueDateMinimum(changed, initial, '2026-11-18'),
      ).toBe('2026-11-18');
      expect(
        strict.actionItemDueDateError({ dueDate: '' }, initial, '2026-11-18'),
      ).toBe('');
      expect(
        strict.actionItemFormError(
          { ...same, dueDate: '2026-11-18' },
          { today: '2026-11-18' },
        ),
      ).toBe('');
    } finally {
      vi.doUnmock('../../src/action-items/development-policy.ts');
      vi.resetModules();
    }
  });
  it('keeps the server date domain and invalid-date checks independent of the UI bounds', () => {
    for (const dueDate of ['0001-01-01', '9999-12-31']) {
      expect(validCalendarDate(dueDate)).toBe(true);
      expect(
        actionItemFormError(
          { ...actionItemForm(), title: 'Legacy', dueDate },
          { initial: { dueDate }, today: '2026-11-18' },
        ),
      ).toBe('');
    }
    expect(
      actionItemDueDateError({ dueDate: '2000-01-01' }, {}, '2026-11-18'),
    ).toBe('dateInPast');
  });
});

describe('verified task row presentation', () => {
  const base = {
    id: 'a',
    boardId: 'one',
    version: '9007199254740993',
    title: 'Aggregate',
    status: 'open',
    assignee: null,
    dueDate: null,
    capabilities: { canDelete: false },
    board: { id: 'one', name: 'Original board' },
  };
  it('projects a newer verified version and detail ties without moving routing, capabilities or source text', () => {
    const common = {
      ...base,
      version: '9007199254740994',
      title: 'Saved',
      status: 'in_progress',
      assignee: { id: 'member', name: 'Updated' },
      dueDate: '2000-01-01',
      capabilities: { canDelete: true },
      board: { id: 'foreign' },
      sourceCard: { text: 'Never copy' },
    };
    const detailed = { ...common, title: 'Verified detail' };
    const row = actionItemRowProjection(base, common, detailed);
    expect(row).toEqual({
      ...base,
      version: common.version,
      title: 'Verified detail',
      status: common.status,
      assignee: common.assignee,
      dueDate: common.dueDate,
    });
    expect(row).not.toHaveProperty('sourceCard');
    expect(base.title).toBe('Aggregate');
    expect(
      actionItemRowProjection(base, { ...common, version: '9007199254740992' }),
    ).toBe(base);
  });
  it('rejects a foreign identity, board, malformed wire version and known-missing row', () => {
    for (const candidate of [
      { ...base, id: 'b' },
      { ...base, boardId: 'other' },
      ...['0', '-1', '01', 'NaN', 2].map((version) => ({ ...base, version })),
    ])
      expect(actionItemRowProjection(base, candidate)).toBe(base);
    const missing = { ...base, missing: true };
    expect(
      actionItemRowProjection(missing, {
        ...base,
        version: '9007199254740994',
      }),
    ).toBe(missing);
  });
});
