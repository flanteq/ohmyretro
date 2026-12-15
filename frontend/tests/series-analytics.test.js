import { describe, it, expect, vi } from 'vitest';
import {
  createSeriesAnalytics,
  analyticsView,
} from '../src/lib/series-analytics';
const boardId = '33333333-3333-4333-8333-333333333333',
  cardId = '44444444-4444-4444-8444-444444444444';
const generationId = '55555555-5555-4555-8555-555555555555';
const system = {
  selection: { source: 'system' },
  label: 'Local',
  available: true,
};
const selections = {
  embeddingSelection: system.selection,
  generativeSelection: system.selection,
};
const report = {
  generationId,
  createdAt: '2026-12-01T10:00:00Z',
  meetingCount: 2,
  cardCount: 1,
  topics: [
    {
      title: 'Delivery',
      observation: 'Two meetings discussed review delays.',
      meetings: [{ id: boardId, order: 2, cardCount: 1 }],
      sources: [
        { boardId, cardId },
        { boardId: 'https://invalid.example', cardId },
      ],
    },
  ],
};
const owner = {
  available: true,
  canRun: true,
  eligibleMeetingCount: 2,
  reportState: 'stale',
  staleReasons: ['new_meetings'],
  report,
  job: null,
  routes: { embedding: [system], generative: [system] },
};
const stage = {
  owner: 'System',
  model: 'test',
  recipient: 'https://synthetic.invalid',
  inputCount: 1,
  remaining: 2,
};
const preview = {
  previewToken: 'sample-opaque',
  expiresAt: '2099-12-01T00:00:00Z',
  meetingCount: 2,
  cardCount: 1,
  stages: { embedding: stage, generative: { ...stage, inputCount: null } },
};
const make = (request) =>
  createSeriesAnalytics({
    boardId,
    request,
    isCurrent: () => true,
    visible: () => false,
  });
const wait = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { resolve, promise };
};
describe('series analytics access and consent', () => {
  it('keeps owner-only series totals separate from the completed meeting threshold', () => {
    const seriesTotals = { meetingCount: 3, cardCount: 0 };
    const status = {
      ...owner,
      eligibleMeetingCount: 1,
      reportState: 'none',
      report: null,
      seriesTotals,
    };
    expect(analyticsView(status)).toMatchObject({
      eligibleMeetingCount: 1,
      seriesTotals,
    });
    expect(analyticsView({ ...status, canRun: false }).seriesTotals).toBeNull();
    expect(
      analyticsView({
        ...status,
        seriesTotals: { ...seriesTotals, cardCount: -1 },
      }).seriesTotals,
    ).toBeNull();
  });
  it('returns the identical report with a legacy card key and no source links for a qualifying member', () => {
    const member = analyticsView({ ...owner, canRun: false });
    expect(member.report).toEqual(analyticsView(owner).report);
    expect(member.routes.embedding).toEqual([]);
    expect(member.report.topics[0].cardKey).toBe('legacy-0');
    expect(member.report.topics[0]).not.toHaveProperty('references');
    expect(JSON.stringify(member.report)).not.toContain(cardId);
    expect(
      analyticsView({ ...owner, reportState: 'unavailable' }).report,
    ).toBeNull();
  });
  it('requires both ready selections and never resends confirmation even after a timeout and status reads', async () => {
    let attempts = 0;
    const request = vi.fn(async (path, options) => {
      if (path.endsWith('/runs')) {
        attempts++;
        expect(options.body.consent).toEqual({
          embedding: true,
          generative: true,
        });
        throw new Error('NETWORK_ERROR');
      }
      if (path.endsWith('/preview')) return preview;
      return owner;
    });
    const r = make(request);
    await r.refresh();
    await r.confirm();
    await r.prepare({
      ...selections,
      embeddingSelection: { source: 'profile', profileId: cardId },
    });
    expect(request).toHaveBeenCalledTimes(1);
    await r.prepare(selections);
    await Promise.all([r.confirm(), r.confirm()]);
    await r.refresh();
    await r.confirm();
    expect(attempts).toBe(1);
    expect(r.state.error).toBe('uncertain');
    r.dispose();
  });
  it('concurrent revocation clears a pending preview; a late receipt cannot restore it', async () => {
    const p = wait();
    let status = owner;
    const r = make(async (path) =>
      path.endsWith('/preview') ? p.promise : status,
    );
    await r.refresh();
    const pending = r.prepare(selections);
    status = { ...owner, canRun: false };
    await r.refresh();
    p.resolve(preview);
    await pending;
    expect(r.state.preview).toBeNull();
    expect(r.state.data.canRun).toBe(false);
    r.dispose();
  });
  it('invalidates an older report read after hiding a source, and cancels an in-flight export', async () => {
    const reads = [owner, wait(), { ...owner, reportState: 'unavailable' }];
    const held = reads[1],
      binary = wait(),
      save = vi.fn();
    const r = createSeriesAnalytics({
      boardId,
      isCurrent: () => true,
      request: () => {
        const v = reads.shift();
        return v?.promise || v;
      },
      readBlob: () => binary.promise,
      save,
      visible: () => false,
    });
    await r.refresh();
    const exportPending = r.download();
    const old = r.refresh();
    await r.refresh();
    held.resolve(owner);
    await old;
    binary.resolve({});
    await exportPending;
    expect(r.state.data.report).toBeNull();
    expect(save).not.toHaveBeenCalled();
    r.dispose();
  });
  it('does not publish a reply after component disposal or a changed session', async () => {
    for (const close of [true, false]) {
      const held = wait();
      let current = true;
      const r = createSeriesAnalytics({
        boardId,
        isCurrent: () => current,
        request: () => held.promise,
        visible: () => false,
      });
      const pending = r.refresh();
      if (close) r.dispose();
      else current = false;
      held.resolve(owner);
      await pending;
      expect(r.state.data).toBeNull();
      r.dispose();
    }
  });
  it('discards an older in-flight read when the owner deletes its report generation', async () => {
    const old = wait();
    let reads = 0;
    let deleted = false;
    const request = vi.fn(async (_path, options) => {
      if (options.method === 'DELETE') {
        deleted = true;
        return null;
      }
      if (++reads === 2) return old.promise;
      return deleted
        ? { ...owner, reportState: 'none', reportDeleted: true, report: null }
        : owner;
    });
    const r = make(request);
    await r.refresh();
    const pending = r.refresh();
    await r.deleteReport(generationId);
    old.resolve(owner);
    await pending;
    expect(request).toHaveBeenCalledWith(
      '/api/boards/' + boardId + '/series/analytics/report/' + generationId,
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(r.state.data.report).toBeNull();
    expect(r.state.data.reportDeleted).toBe(true);
    r.dispose();
  });
  it('keeps instructions specific to the minimum, disabled route and an expired confirmation', async () => {
    let status = { ...owner, eligibleMeetingCount: 1 };
    let expired = false;
    const q = vi.fn(async (path) =>
      path.endsWith('/preview')
        ? { ...preview, expiresAt: expired ? '2000-01-01Z' : preview.expiresAt }
        : status,
    );
    const r = make(q);
    await r.refresh();
    await r.prepare(selections);
    expect(q).toHaveBeenCalledTimes(1);
    status = {
      ...owner,
      routes: {
        ...owner.routes,
        generative: [{ ...system, available: false }],
      },
    };
    await r.refresh();
    await r.prepare(selections);
    expect(q).toHaveBeenCalledTimes(2);
    expired = true;
    status = owner;
    await r.refresh();
    await r.prepare(selections);
    expect(r.state.expired).toBe(true);
    await r.confirm();
    expect(q.mock.calls.some(([path]) => path.endsWith('/runs'))).toBe(false);
    r.dispose();
  });
});

describe('linked tasks of the selected topic', () => {
  const task = {
    id: boardId,
    title: 'Review the handoff',
    description: '',
    status: 'open',
    assignee: null,
    dueDate: null,
    overdue: false,
    sourceCard: {
      cardId,
      text: 'Late review',
      meetingName: null,
      meetingDate: report.createdAt,
      columnName: 'Ideas',
      columnColor: null,
    },
  };
  const page = {
    generationId,
    revision: 'a'.repeat(64),
    total: 1,
    rows: [task],
    nextAfter: null,
  };
  const options = { generationId, signal: new AbortController().signal };
  it('only requests the exact linked task with the first page', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(owner)
      .mockResolvedValueOnce({ ...page, linkedTask: task })
      .mockResolvedValueOnce({ ...page, linkedTask: null })
      .mockResolvedValueOnce({ ...page, linkedTask: { ...task, id: cardId } });
    const resource = make(request);
    await resource.refresh();
    const link = { ...options, taskId: task.id };
    expect(await resource.loadTopicTasks('legacy-0', link)).toMatchObject({
      linkedTask: task,
      rows: [task],
    });
    expect(request.mock.calls.at(-1)[0]).toContain(
      '/tasks?generationId=' + generationId + '&taskId=' + task.id,
    );
    expect(
      await resource.loadTopicTasks('legacy-0', {
        ...link,
        after: task.id,
        revision: page.revision,
      }),
    ).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
    expect(await resource.loadTopicTasks('legacy-0', link)).toMatchObject({
      linkedTask: null,
    });
    await expect(resource.loadTopicTasks('legacy-0', link)).rejects.toThrow(
      'INVALID_ANALYTICS_RESPONSE',
    );
    resource.dispose();
  });
  it('accepts a legacy topic key only in the current report and drops late task reads', async () => {
    const pending = wait();
    const request = vi
      .fn()
      .mockResolvedValueOnce(owner)
      .mockResolvedValueOnce(page)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ...owner, reportState: 'unavailable' });
    const resource = make(request);
    await resource.refresh();
    expect(await resource.loadTopicTasks('legacy-0', options)).toMatchObject({
      rows: [task],
      total: 1,
    });
    expect(request).toHaveBeenLastCalledWith(
      '/api/boards/' +
        boardId +
        '/series/analytics/report/topics/legacy-0/tasks?generationId=' +
        generationId,
      expect.objectContaining({ cache: 'no-store' }),
    );
    expect(await resource.loadTopicTasks('legacy-1', options)).toBeNull();
    expect(
      await resource.loadTopicTasks('legacy-0', {
        ...options,
        moderationRevision: 'private',
      }),
    ).toBeNull();
    const late = resource.loadTopicTasks('legacy-0', options);
    await resource.refresh();
    pending.resolve(page);
    expect(await late).toBeNull();
    resource.dispose();
  });
  it('rejects a page with no accessible source or a stale generation', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(owner)
      .mockResolvedValueOnce({ ...page, rows: [{ ...task, sourceCard: null }] })
      .mockResolvedValueOnce({ ...page, generationId: boardId });
    const resource = make(request);
    await resource.refresh();
    for (let i = 0; i < 2; i++)
      await expect(
        resource.loadTopicTasks('legacy-0', options),
      ).rejects.toThrow('INVALID_ANALYTICS_RESPONSE');
    resource.dispose();
  });
});

describe('direct moderation of a series report', () => {
  const topic = { id: cardId, status: 'open', title: 'Topic' };
  const action = {
    kind: 'edit',
    topicId: cardId,
    title: 'Edited title',
    observation: 'Edited description',
  };
  it('updates the visible report and refuses a retry using an older revision', async () => {
    let revision = 'r1';
    const calls = [];
    const r = make(async (path, { method, body }) => {
      calls.push([path.split('/').pop(), method]);
      if (path.endsWith('/moderation')) {
        if (method === 'PATCH') {
          expect(body).toEqual({ revision: 'r1', action });
          revision = 'r2';
        }
        return { revision, topics: [topic], proposals: [] };
      }
      return {
        ...owner,
        canModerate: true,
        moderationRevision: revision,
        report: {
          ...report,
          topics: [
            {
              ...report.topics[0],
              title: revision === 'r2' ? action.title : topic.title,
            },
          ],
        },
      };
    });
    await r.refresh();
    await r.moderate(action, 'r1');
    expect(r.state.data.report.topics[0].title).toBe(action.title);
    expect(await r.moderate(action, 'r1')).toBe(false);
    expect(calls.map(([path]) => path)).toEqual([
      'analytics',
      'moderation',
      'moderation',
      'analytics',
    ]);
    r.dispose();
  });
  it('rereads the public report when another tab edits between status and moderation reads', async () => {
    let reads = 0;
    const r = make(async (path) => {
      if (path.endsWith('/moderation'))
        return { revision: 'latest', topics: [topic], proposals: [] };
      return {
        ...owner,
        canModerate: true,
        moderationRevision: ++reads === 1 ? 'before' : 'latest',
      };
    });
    await r.refresh();
    expect(reads).toBe(2);
    expect(r.state.data.moderationRevision).toBe('latest');
    expect(r.state.moderation.revision).toBe('latest');
    r.dispose();
  });
  it('refreshes owner proposals on conflict and clears them after role loss', async () => {
    let allowed = true,
      conflict = false;
    const r = make(async (path, { method }) => {
      if (!path.endsWith('/moderation'))
        return {
          ...owner,
          canModerate: allowed,
          moderationRevision: 'same-revision',
        };
      if (method === 'PATCH') {
        conflict = true;
        throw Object.assign(new Error('ANALYTICS_MODERATION_CHANGED'), {
          status: 409,
        });
      }
      return {
        revision: 'same-revision',
        topics: [topic],
        proposals: conflict ? [] : [{ kind: 'match', choices: [] }],
      };
    });
    await r.refresh();
    expect(r.state.moderation.proposals).toHaveLength(1);
    expect(await r.moderate(action, 'same-revision')).toBe(false);
    expect(r.state.error).toBe('moderationChanged');
    expect(r.state.moderation.proposals).toEqual([]);
    allowed = false;
    await r.refresh();
    expect(r.state.moderation).toBeNull();
    expect(await r.moderate(action, 'same-revision')).toBe(false);
    r.dispose();
  });
});
