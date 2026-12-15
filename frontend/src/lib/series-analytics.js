import { reactive } from 'vue';
import { api, apiBlob } from './api';
import { requestErrorCode } from './request-error';
import { boardUuid, boardTime } from './board-command';
import { ACTION_ITEM_STATUSES, validCalendarDate } from './action-items';
import {
  EXPORT_MAX_BYTES,
  EXPORT_TIMEOUT_MS,
  saveReport,
} from './report-download';

const uuid = (value) =>
  typeof value === 'string' &&
  /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const stages = ['embedding', 'generative'];
const running = (job) => ['queued', 'running'].includes(job?.status);
const states = ['none', 'current', 'stale', 'unavailable'];
const activeState = () => document.visibilityState !== 'hidden';
const reportVisible = (data) =>
  Boolean(data?.report && ['current', 'stale'].includes(data.reportState));

function meetingRange(value) {
  const valid = (meeting) =>
    count(meeting?.order) && Number.isFinite(Date.parse(meeting.createdAt));
  return valid(value.firstMeeting) && valid(value.lastMeeting)
    ? [value.firstMeeting, value.lastMeeting]
    : null;
}

function scopeView(raw) {
  if (
    !count(raw?.cardLimit) ||
    !raw.cardLimit ||
    !count(raw.minimumMeetings) ||
    raw.minimumMeetings < 2 ||
    !Array.isArray(raw.meetings) ||
    !raw.meetings.every(
      (meeting) =>
        uuid(meeting?.id) &&
        count(meeting.order) &&
        typeof meeting.name === 'string' &&
        Number.isFinite(Date.parse(meeting.createdAt)) &&
        count(meeting.cardCount),
    ) ||
    new Set(raw.meetings.map((meeting) => meeting.id)).size !==
      raw.meetings.length
  )
    throw new Error('INVALID_ANALYTICS_RESPONSE');
  return raw;
}
function coverageView(value, meetingCount) {
  if (
    typeof value?.partial !== 'boolean' ||
    !Array.isArray(value.meetings) ||
    value.meetings.length !== meetingCount ||
    !value.meetings.every(
      (meeting) =>
        meeting &&
        (meeting.id == null || uuid(meeting.id)) &&
        count(meeting.order) &&
        Number.isFinite(Date.parse(meeting.createdAt)),
    )
  )
    return null;
  return { partial: value.partial, meetings: value.meetings };
}

function reportView(report) {
  if (!report || !count(report.meetingCount) || !Array.isArray(report.topics))
    throw new Error('INVALID_ANALYTICS_RESPONSE');
  return {
    generationId: uuid(report.generationId) ? report.generationId : null,
    meetingCount: report.meetingCount,
    cardCount: count(report.cardCount) ? report.cardCount : null,
    createdAt: report.createdAt,
    range: meetingRange(report),
    coverage: coverageView(report.coverage, report.meetingCount),
    topics: report.topics.map((topic, index) => {
      if (
        typeof topic.observation !== 'string' ||
        !Array.isArray(topic.meetings) ||
        !Array.isArray(topic.sources)
      )
        throw new Error('INVALID_ANALYTICS_RESPONSE');
      const meetings = new Set(topic.meetings.map((meeting) => meeting.id));
      return {
        id: uuid(topic.id) ? topic.id : null,
        cardKey: uuid(topic.id) ? topic.id : `legacy-${index}`,
        status: ['open', 'resolved'].includes(topic.status)
          ? topic.status
          : null,
        resolvedAt: topic.resolvedAt,
        reopenedAt: topic.reopenedAt,
        title: topic.title,
        summary: topic.observation,
        observationStale: topic.observationStale === true,
        meetingCount: meetings.size,
        counts: topic.meetings.map(({ order, cardCount }) => ({
          order,
          cardCount,
        })),
      };
    }),
  };
}

function validTask(item) {
  const card = item?.sourceCard;
  return (
    uuid(item?.id) &&
    typeof item.title === 'string' &&
    typeof item.description === 'string' &&
    ACTION_ITEM_STATUSES.includes(item.status) &&
    (item.assignee === null || typeof item.assignee?.name === 'string') &&
    (item.dueDate === null || validCalendarDate(item.dueDate)) &&
    uuid(card?.cardId) &&
    !card.excluded &&
    typeof card.text === 'string' &&
    (card.meetingName === null || typeof card.meetingName === 'string') &&
    Number.isFinite(Date.parse(card.meetingDate))
  );
}
function taskPageView(result, taskId) {
  const { rows, total, nextAfter } = result;
  const linkedTask = taskId ? result.linkedTask : null;
  if (
    !count(total) ||
    rows.length > total ||
    (total > 0 && !rows.length) ||
    new Set(rows.map((item) => item?.id)).size !== rows.length ||
    !rows.every(validTask) ||
    (linkedTask != null &&
      (!total || !validTask(linkedTask) || linkedTask.id !== taskId))
  )
    throw new Error('INVALID_ANALYTICS_RESPONSE');
  return { rows, total, nextAfter, revision: result.revision, linkedTask };
}

// Resource lifetime is one opening of the series panel. Only passive status reads
// run on a timer, reconnect or focus. A mutation invalidates older in-flight reads.
export function createSeriesAnalytics({
  boardId,
  isCurrent,
  request = api,
  readBlob = apiBlob,
  save = saveReport,
  onReportDeleted,
  visible = activeState,
}) {
  const path =
    '/api/boards/' + encodeURIComponent(boardId) + '/series/analytics';
  const state = reactive({
    data: null,
    moderation: null,
    preview: null,
    scope: null,
    expired: false,
    loading: false,
    busy: false,
    error: null,
  });
  let disposed = false,
    started = false,
    readId = 0,
    actionId = 0,
    reader,
    action,
    poll,
    expiry;
  const current = () => !disposed && isCurrent();
  function clearPreview() {
    clearTimeout(expiry);
    state.preview = null;
    state.expired = false;
  }
  function stopAction() {
    ++actionId;
    action?.abort();
    operation = null;
    state.busy = false;
    clearPreview();
  }
  function stopRead() {
    ++readId;
    reader?.abort();
    state.loading = false;
    clearTimeout(poll);
  }
  function schedule() {
    clearTimeout(poll);
    if (current() && started && visible() && state.data?.available)
      poll = setTimeout(refresh, running(state.data.job) ? 2500 : 30000);
  }
  async function refresh(
    forceModeration = false,
    retried = false,
    acknowledged,
  ) {
    if (!current()) return;
    stopRead();
    const id = readId;
    reader = new AbortController();
    state.loading = true;
    try {
      const raw = await request(path, {
        signal: reader.signal,
        cache: 'no-store',
        isCurrent: current,
      });
      if (!current() || id !== readId) return;
      const data = analyticsView(raw);
      const previous = state.data;
      if (
        !data.available ||
        (previous?.canRun && !data.canRun) ||
        (previous?.canModerate && !data.canModerate)
      ) {
        stopAction();
        state.scope = null;
      } else if (
        previous?.report &&
        !reportVisible(data) &&
        operation === 'export'
      )
        stopAction();
      else if (
        previous?.canRun &&
        (previous.eligibleMeetingCount !== data.eligibleMeetingCount ||
          JSON.stringify(previous.routes) !== JSON.stringify(data.routes)) &&
        (state.preview || operation === 'preview')
      ) {
        stopAction();
        state.error = 'changed';
      }
      const sourceChanged =
        previous?.reportState !== data.reportState ||
        previous?.staleReasons?.join() !== data.staleReasons?.join();
      state.data = data;
      if (!data.canModerate || (sourceChanged && !reportVisible(data)))
        state.moderation = null;
      else if (
        !sourceChanged &&
        !forceModeration &&
        acknowledged?.revision &&
        acknowledged.revision === data.moderationRevision
      )
        state.moderation = acknowledged;
      if (
        data.canModerate &&
        (forceModeration ||
          sourceChanged ||
          data.moderationRevision !== state.moderation?.revision)
      ) {
        try {
          const raw = await request(path + '/moderation', {
            signal: reader.signal,
            isCurrent: current,
            cache: 'no-store',
          });
          if (!current() || id !== readId) return;
          state.moderation = moderationView(raw);
          if (data.moderationRevision !== state.moderation.revision) {
            // Another owner session saved between the two reads. Refresh the
            // public report before allowing edits against the newer revision.
            if (!retried) return refresh(false, true);
            state.moderation = null;
            state.error = 'moderationChanged';
          }
          if (state.error === 'moderationReadError') state.error = null;
        } catch (error) {
          if (!current() || id !== readId) return;
          state.moderation = null;
          if ([401, 403, 404].includes(error.status)) throw error;
          state.error = 'moderationReadError';
        }
      }
      if (state.error === 'error' || state.error === 'denied')
        state.error = null;
    } catch (error) {
      if (!current() || id !== readId) return;
      stopAction();
      state.scope = null;
      state.moderation = null;
      state.data = null;
      state.error = [401, 403, 404].includes(error.status) ? 'denied' : 'error';
    } finally {
      if (current() && id === readId) {
        state.loading = false;
        schedule();
      }
    }
  }
  let operation;
  async function act(name, work) {
    if (!current() || state.busy) return false;
    stopRead();
    const id = ++actionId;
    const controller = new AbortController();
    action = controller;
    operation = name;
    const valid = () => current() && id === actionId;
    state.busy = true;
    state.error = null;
    let result;
    try {
      result = await work(
        { signal: controller.signal, isCurrent: valid, cache: 'no-store' },
        valid,
      );
      return valid();
    } catch (error) {
      if (!valid()) return false;
      clearPreview();
      if ([401, 403, 404].includes(error.status)) {
        state.moderation = null;
        state.data = null;
      }
      state.error = errorView(error, name);

      return false;
    } finally {
      if (valid()) {
        if (
          name === 'cancel' ||
          name === 'delete' ||
          name === 'moderate' ||
          !state.data ||
          state.error
        )
          await refresh(
            name === 'moderate' && !!state.error,
            false,
            name === 'moderate' ? result : undefined,
          );
        else schedule();
        if (valid()) {
          state.busy = false;
          operation = null;
        }
      }
    }
  }
  function loadScope() {
    if (!canPrepare() || state.busy) return;
    state.scope = null;
    clearPreview();
    return act('scope', async (options, valid) => {
      const raw = await request(path + '/scope', options);
      if (valid() && canPrepare()) state.scope = scopeView(raw);
    });
  }
  function closeReview(preserveError = false) {
    if (operation === 'scope' || operation === 'preview') {
      stopAction();
      schedule();
    } else clearPreview();
    state.scope = null;
    if (!preserveError && state.error !== 'uncertain') state.error = null;
  }
  function discardPreview() {
    if (operation === 'preview') {
      stopAction();
      schedule();
    } else clearPreview();
  }
  const canPrepare = () =>
    current() &&
    state.data?.canRun &&
    state.data.eligibleMeetingCount >= 2 &&
    !running(state.data.job);
  function prepare(selections) {
    if (!canPrepare() || state.busy) return;
    for (const stage of stages) {
      const wanted = selections?.[stage + 'Selection'];
      if (
        !state.data.routes[stage].some(
          (option) =>
            !option.disabled && sameSelection(option.selection, wanted),
        )
      )
        return;
    }
    clearPreview();
    return act('preview', async (options, valid) => {
      const raw = await request(path + '/preview', {
        ...options,
        method: 'POST',
        body: selections,
      });
      if (!valid() || !canPrepare()) return;
      const view = previewView(raw, selections);
      const remaining = Date.parse(view.expiresAt) - boardTime();
      if (remaining <= 0) {
        state.expired = true;
        return;
      }
      state.preview = view;
      expiry = setTimeout(
        () => {
          state.expired = true;
        },
        Math.min(remaining, 2147483647),
      );
    });
  }
  function confirm() {
    if (!canPrepare() || state.busy || !state.preview || state.expired) return;
    if (Date.parse(state.preview.expiresAt) <= boardTime()) {
      state.expired = true;
      return;
    }
    const previewToken = state.preview.previewToken;
    clearPreview();
    return act('confirm', async (options, valid) => {
      const job = await request(path + '/runs', {
        ...options,
        method: 'POST',
        body: {
          commandId: boardUuid(),
          previewToken,
          consent: { embedding: true, generative: true },
        },
      });
      if (!valid()) return;
      if (!uuid(job?.id) || !running(job))
        throw new Error('INVALID_ANALYTICS_RESPONSE');
      stopRead();
      state.data = {
        ...state.data,
        job: {
          id: job.id,
          status: job.status,
          stage: job.stage,
          canCancel: job.canCancel === true,
        },
      };
    });
  }
  function cancel() {
    const job = state.data?.job;
    if (!state.data?.canRun || !running(job) || !job.canCancel) return;
    return act('cancel', (options) =>
      request(path + '/runs/' + encodeURIComponent(job.id) + '/cancel', {
        ...options,
        method: 'POST',
      }),
    );
  }
  function download() {
    if (!reportVisible(state.data)) return;
    return act('export', async (options, valid) => {
      const controller = action;
      const timer = setTimeout(() => controller.abort(), EXPORT_TIMEOUT_MS);
      try {
        const file = await readBlob(path + '/export', {
          ...options,
          type: 'text/markdown',
          maxBytes: EXPORT_MAX_BYTES,
        });
        if (valid() && reportVisible(state.data)) save(file, 'markdown', valid);
      } finally {
        clearTimeout(timer);
      }
    });
  }
  function deleteReport(generationId) {
    const data = state.data;
    if (
      !data?.canRun ||
      !reportVisible(data) ||
      running(data.job) ||
      !uuid(generationId) ||
      generationId !== data.report.generationId
    )
      return false;
    return act('delete', async () => {
      // The confirmed deletion can commit after the panel closes. The API
      // still fences the session, while the collection observes its outcome.
      await request(path + '/report/' + encodeURIComponent(generationId), {
        method: 'DELETE',
        cache: 'no-store',
      });
      onReportDeleted?.();
    });
  }
  function retry() {
    state.error = null;
    return refresh();
  }
  function canModerate(revision) {
    return (
      current() &&
      state.data?.canModerate &&
      typeof revision === 'string' &&
      state.moderation?.revision === revision &&
      state.data.moderationRevision === revision
    );
  }
  function moderate(action, revision) {
    if (!canModerate(revision)) return false;
    return act('moderate', async (options, valid) => {
      const result = await request(path + '/moderation', {
        ...options,
        method: 'PATCH',
        body: { revision, action },
      });
      // Publish the private ACK together with the corresponding status read.
      if (valid()) return moderationView(result);
    });
  }
  async function loadTopicPage(
    kind,
    topicKey,
    { generationId, moderationRevision, after, revision, signal, taskId },
  ) {
    const snapshot = state.data;
    const privateTopic = moderationRevision != null;
    const tasks = kind === 'tasks';
    const valid = () =>
      current() &&
      !signal.aborted &&
      state.data === snapshot &&
      (!tasks ||
        (uuid(generationId) &&
          snapshot?.report?.generationId === generationId)) &&
      (privateTopic
        ? canModerate(moderationRevision) &&
          state.moderation.topics.some((topic) => topic.id === topicKey)
        : reportVisible(snapshot) &&
          uuid(generationId) &&
          snapshot.report.generationId === generationId &&
          snapshot.report.topics.some((topic) => topic.cardKey === topicKey));
    if (!valid()) return null;
    const route = privateTopic ? '/moderation/topics/' : '/report/topics/';
    const query = new URLSearchParams(
      tasks
        ? { generationId }
        : privateTopic
          ? { kind: 'combined' }
          : { generationId, view: 'combined' },
    );
    if (taskId != null) {
      if (!tasks || !uuid(taskId) || after || revision) return null;
      query.set('taskId', taskId);
    }
    if (after) {
      query.set('after', after);
      query.set('revision', revision);
    }
    try {
      const result = await request(
        path + route + encodeURIComponent(topicKey) + '/' + kind + '?' + query,
        {
          signal,
          isCurrent: valid,
          cache: 'no-store',
        },
      );
      if (!valid()) return null;
      if (
        !result ||
        ((!privateTopic || tasks) && result.generationId !== generationId) ||
        !/^[0-9a-f]{64}$/.test(result.revision) ||
        (!tasks && !['composition', 'examples'].includes(result.mode)) ||
        !Array.isArray(result.rows) ||
        !(result.nextAfter === null || uuid(result.nextAfter))
      ) {
        throw new Error('INVALID_ANALYTICS_RESPONSE');
      }
      if (after && result.revision !== revision)
        throw Object.assign(new Error('ANALYTICS_REPORT_CHANGED'), {
          status: 409,
        });
      if (tasks) return taskPageView(result, taskId);
      const rows = result.rows.map((row) => {
        if (
          !uuid(row?.cardId) ||
          typeof row.excluded !== 'boolean' ||
          (row.excluded && !snapshot.canModerate)
        )
          throw new Error('INVALID_ANALYTICS_RESPONSE');
        // Owners can restore an excluded card even when its source is no longer readable.
        if (row.excluded && row.text === null)
          return { cardId: row.cardId, excluded: true, text: null };
        if (
          typeof row.text !== 'string' ||
          (row.order != null && !count(row.order))
        )
          throw new Error('INVALID_ANALYTICS_RESPONSE');
        return {
          cardId: row.cardId,
          linkedTaskId:
            !row.excluded && uuid(row.linkedTaskId) ? row.linkedTaskId : null,
          excluded: row.excluded,
          order: row.order,
          text: row.text,
          meetingName: row.meetingName,
          meetingDate: row.meetingDate,
          columnName: row.columnName,
          columnColor: row.columnColor,
        };
      });
      return {
        revision: result.revision,
        mode: result.mode,
        nextAfter: result.nextAfter,
        rows,
      };
    } catch (error) {
      if (!valid()) return null;
      throw error;
    }
  }
  function foreground() {
    clearTimeout(poll);
    if (visible() && operation !== 'moderate') refresh(true);
  }
  function start() {
    if (!current() || started) return;
    started = true;
    window.addEventListener('focus', foreground);
    window.addEventListener('online', foreground);
    document.addEventListener('visibilitychange', foreground);
    refresh();
  }
  function dispose() {
    disposed = true;
    if (started) {
      window.removeEventListener('focus', foreground);
      window.removeEventListener('online', foreground);
      document.removeEventListener('visibilitychange', foreground);
    }
    stopRead();
    stopAction();
    state.data = null;
    state.moderation = null;
    state.error = null;
  }
  return {
    state,
    refresh,
    prepare,
    discardPreview,
    loadScope,
    closeReview,
    confirm,
    cancel,
    download,
    deleteReport,
    retry,
    moderate,
    loadTopicCards: (key, options) => loadTopicPage('cards', key, options),
    loadTopicTasks: (key, options) => loadTopicPage('tasks', key, options),
    start,
    dispose,
  };
}

function sameSelection(a, b) {
  return (
    !!a &&
    !!b &&
    a.source === b.source &&
    a.profileId === b.profileId &&
    a.grantId === b.grantId
  );
}
function routeView(route) {
  const selection = route?.selection;
  if (
    !selection ||
    !['system', 'profile', 'shared'].includes(selection.source) ||
    (selection.source === 'profile' && !uuid(selection.profileId)) ||
    (selection.source === 'shared' && !uuid(selection.grantId)) ||
    typeof route.label !== 'string'
  )
    throw new Error('INVALID_ANALYTICS_RESPONSE');
  const value =
    selection.source + ':' + (selection.profileId || selection.grantId || '');
  return {
    value,
    selection,
    label: route.label,
    ownerLabel: route.ownerLabel,
    disabled: route.available !== true,
  };
}
export function analyticsView(raw) {
  if (raw?.available === false)
    return { available: false, canRun: false, job: null, report: null };
  if (
    raw?.available !== true ||
    typeof raw.canRun !== 'boolean' ||
    !states.includes(raw.reportState)
  )
    throw new Error('INVALID_ANALYTICS_RESPONSE');
  const job = raw.job;
  const validStatus = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];
  if (job && (!validStatus.includes(job.status) || !uuid(job.id)))
    throw new Error('INVALID_ANALYTICS_RESPONSE');
  const reasons = ['new_meetings', 'source_content_changed'].filter((reason) =>
    raw.staleReasons?.includes(reason),
  );
  const canRun = raw.canRun;
  const totals = raw.seriesTotals;
  if (
    canRun &&
    (!count(raw.eligibleMeetingCount) ||
      stages.some((stage) => !Array.isArray(raw.routes?.[stage])))
  )
    throw new Error('INVALID_ANALYTICS_RESPONSE');
  return {
    available: true,
    canRun,
    canModerate:
      canRun &&
      raw.canModerate === true &&
      typeof raw.moderationRevision === 'string',
    moderationRevision:
      canRun && raw.canModerate === true ? raw.moderationRevision : null,
    eligibleMeetingCount: canRun ? raw.eligibleMeetingCount : null,
    seriesTotals:
      canRun &&
      raw.reportState === 'none' &&
      !running(job) &&
      count(totals?.meetingCount) &&
      count(totals?.cardCount)
        ? { meetingCount: totals.meetingCount, cardCount: totals.cardCount }
        : null,
    reportState: raw.reportState,
    reportDeleted: raw.reportState === 'none' && raw.reportDeleted === true,
    staleReasons:
      raw.reportState === 'stale' ? (reasons.length ? reasons : ['stale']) : [],
    report: ['current', 'stale'].includes(raw.reportState)
      ? reportView(raw.report)
      : null,
    job: job
      ? {
          id: job.id,
          status: job.status,
          stage: [
            'embedding',
            'clustering',
            'generative',
            'publishing',
          ].includes(job.stage)
            ? job.stage
            : null,
          canCancel: canRun && job.canCancel === true,
        }
      : null,
    routes: Object.fromEntries(
      stages.map((stage) => [
        stage,
        canRun ? raw.routes[stage].map(routeView) : [],
      ]),
    ),
  };
}
function moderationView(raw) {
  if (
    typeof raw?.revision !== 'string' ||
    !Array.isArray(raw.topics) ||
    !Array.isArray(raw.proposals) ||
    !raw.topics.every(
      (item) => uuid(item.id) && ['open', 'resolved'].includes(item.status),
    ) ||
    !raw.proposals.every((item) =>
      item.kind === 'match'
        ? Array.isArray(item.choices)
        : item.kind === 'recurrence' && Array.isArray(item.evidence),
    )
  )
    throw new Error('INVALID_ANALYTICS_RESPONSE');
  return raw;
}
function previewView(raw, selections) {
  if (
    !raw?.previewToken ||
    !Number.isFinite(Date.parse(raw.expiresAt)) ||
    !count(raw.meetingCount) ||
    raw.meetingCount < 2 ||
    !count(raw.cardCount)
  )
    throw new Error('INVALID_ANALYTICS_RESPONSE');
  for (const stage of stages) {
    const item = raw.stages?.[stage];
    if (
      !item ||
      !item.recipient ||
      !item.model ||
      !(
        (typeof item.owner === 'string' && item.owner.trim()) ||
        (item.owner === null &&
          selections[stage + 'Selection'].source === 'system')
      ) ||
      !(
        count(item.inputCount) ||
        (stage === 'generative' && item.inputCount === null)
      ) ||
      !(count(item.remaining) || item.remaining === null)
    )
      throw new Error('INVALID_ANALYTICS_RESPONSE');
  }
  return {
    previewToken: raw.previewToken,
    expiresAt: raw.expiresAt,
    meetingCount: raw.meetingCount,
    cardCount: raw.cardCount,
    range: meetingRange(raw),
    coverage: coverageView(raw.coverage, raw.meetingCount),
    stages: raw.stages,
  };
}
function errorView(error, name) {
  const code = requestErrorCode(error);
  if (
    code === 'ANALYTICS_MODERATION_CHANGED' ||
    code === 'ANALYTICS_MODERATION_TOPIC_CONFLICT'
  )
    return 'moderationChanged';
  if (code === 'ANALYTICS_MODERATION_SOURCE_CHANGED')
    return 'moderationSourceChanged';
  if (code === 'ANALYTICS_MODERATION_COMPOSITION_UNAVAILABLE')
    return 'compositionUnavailable';
  if ([401, 403, 404].includes(error.status)) return 'permissionChanged';
  if (name === 'moderate') return 'moderationError';
  if (name === 'delete') {
    if (error.status === 409 && code === 'ANALYTICS_REPORT_CHANGED')
      return 'reportChanged';
    if (error.status === 409 && code === 'ANALYTICS_JOB_ALREADY_PENDING')
      return 'deletePending';
    return 'deleteError';
  }
  if (
    code === 'ANALYTICS_SOURCE_TOO_FEW_MEETINGS' ||
    code === 'ANALYTICS_JOB_TOO_FEW_MEETINGS'
  )
    return 'minimum';
  if (code === 'ANALYTICS_SOURCE_LIMIT') return 'sourceLimit';
  if (code === 'ANALYTICS_SOURCE_SELECTION_INVALID') return 'selectionChanged';
  if (error.status === 429) return 'quota';
  if (error.status === 409 || error.status === 410) return 'changed';
  if (name === 'confirm' || name === 'cancel') return 'uncertain';
  return name === 'export' ? 'downloadError' : 'prepareError';
}
