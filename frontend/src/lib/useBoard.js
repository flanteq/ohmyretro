import {
  emptyPresentationHands,
  validPresentationHands,
  validHandDelta,
  applyHandDelta,
  validReaction,
  REACTION_KEYS,
} from './presentation-state';
import { reactive, ref, readonly, computed, watch, onBeforeUnmount } from 'vue';
import { io } from 'socket.io-client';
import { appPath } from './app-path';
import { createBoardCueCounter, validBoardCue } from './board-cue';
import {
  createBoardLifecycle,
  expectedLifecycle,
  sameLifecycle,
} from './board-lifecycle';
import { cardEditDraft } from './card-edit-draft';
import { useRouter } from 'vue-router';
import {
  session,
  notify,
  report,
  captureSession,
  isSessionCurrent,
  endSession as endAuthSession,
  refreshSession,
} from './session';
import { t } from './i18n';
import { onCalendarChange, refreshBusinessDay } from './display-time';
import { INPUT_LIMITS, validateText } from './input-validation';
import {
  ideasHidden,
  votesHidden,
  projectBoardView,
  isMine,
  likedByMe,
} from './board-visibility';
import {
  anonymousSnapshot,
  anonymousFrame,
  ownEdit,
  anonymousReaction,
} from './board-privacy';
import { requestError } from './request-error';
import { can as check } from './policy';
import {
  applyBoardEvent,
  emptyPresentation,
  validPresentation,
} from './board-state';
import { setBoardNotice } from './board-notice';
import {
  createBoardStream,
  restartBoardStream,
  acceptBoardSnapshot,
  acceptBoardEvent,
} from './board-stream';
import {
  boardUuid,
  boardTime,
  createBoardIntent,
  observeBoardServerTime,
  boardCommandFailure,
  boardCommandApplied,
  boardCommandError,
  commandIdentity,
  BOARD_RETRY_WINDOW,
} from './board-command';

export function useBoard(boardId) {
  const router = useRouter();
  const actorId = session.user?.id;
  const actorSession = captureSession();
  const lifecycle = createBoardLifecycle();
  const editDraft = (cardId) => cardEditDraft(actorId, boardId, cardId);
  function preserveEditDraft() {
    const edit = activeEdit.value;
    if (!edit) return;
    editDraft(edit.cardId).write(edit.text);
    // Do not send a release/renew under a different incarnation or binding.
    activeEdit.value = null;
    editPaused.value = false;
  }
  function bootstrap(value) {
    try {
      if (lifecycle.observe(value)) {
        terminal('BOARD_LIFECYCLE_STALE');
        return false;
      }
      return true;
    } catch {
      admissionFailure({ code: 'PROTOCOL_MISMATCH' });
      return false;
    }
  }
  const state = reactive({
    board: {},
    columns: [],
    cards: [],
    comments: [],
    users: [],
    icebreakers: [],
    edits: [],
    ownEdit: null,
    actionItems: [],
    presentation: emptyPresentation(),
    presentationHands: emptyPresentationHands(),
  });
  const status = ref('connecting'),
    visibilityEpoch = ref(0),
    ideaViewEpoch = ref(0),
    ready = ref(false),
    busy = ref(false),
    commentOnlyBusy = ref(false),
    failure = ref(null),
    readFailure = ref(null);
  const visible = computed(() => projectBoardView(state, actorId));
  // Components consume the display projection. Commands, snapshots and deltas
  // always work on the complete ordinary state above.
  const viewState = new Proxy(state, {
    get(target, key, receiver) {
      if (['cards', 'comments', 'edits'].includes(key))
        return visible.value[key];
      return Reflect.get(target, key, receiver);
    },
  });
  const grabbed = reactive(new Set());
  const activeEdit = ref(null),
    savingEdit = ref(false),
    editPaused = ref(false),
    presentationStopping = ref(false),
    presentationSwitching = ref(false),
    handPending = ref(false),
    reactionPending = ref(false),
    reactionUntil = ref(0),
    reactions = ref([]),
    cue = ref(null);
  let cueTimer;
  const seenCues = new Set();
  function clearCue() {
    clearTimeout(cueTimer);
    cue.value = null;
  }
  const cueCounter = createBoardCueCounter(sendBoardCue);
  const countTitleClick = () => {
    if (ready.value && isCurrent() && !document.hidden) cueCounter.click();
  };
  watch(ready, (value) => {
    if (!value) clearCue();
  });
  // Persist text as it changes: a hard reload need not run Vue's unmount hook.
  // Recovery still requires an explicit beginEdit and a newly granted lease.
  watch(
    () => activeEdit.value && [activeEdit.value.cardId, activeEdit.value.text],
    (draft) => {
      if (draft) editDraft(draft[0]).write(draft[1]);
    },
    { flush: 'sync' },
  );
  const visibleCard = (id) =>
    !ideasHidden(state.board) ||
    state.cards.some((card) => card.id === id && isMine(card, actorId));
  const ownLease = () =>
    state.board.anonymous
      ? state.ownEdit
      : state.edits.find((lease) => lease.userId === actorId);
  const hasOwnLease = (edit) =>
    Boolean(
      edit &&
      (state.board.anonymous
        ? state.ownEdit?.cardId === edit.cardId &&
          state.ownEdit?.editId === edit.editId
        : state.edits.some(
            (lease) =>
              lease.cardId === edit.cardId &&
              lease.editId === edit.editId &&
              lease.userId === actorId,
          )),
    );
  watch(
    () => [ideasHidden(state.board), votesHidden(state.board)],
    ([hiddenIdeas, hiddenVotes], [previousIdeas, previousVotes]) => {
      if (hiddenIdeas === previousIdeas && hiddenVotes === previousVotes)
        return;
      visibilityEpoch.value++;
      if (hiddenIdeas !== previousIdeas) ideaViewEpoch.value++;
      const edit = activeEdit.value;
      if (edit && !visibleCard(edit.cardId)) {
        edit.text = '';
        cancelEdit();
      }
      const lease = ownLease();
      if (lease && !visibleCard(lease.cardId)) cancelViewLease(lease);
      clearGrabbed();
    },
    { flush: 'sync' },
  );
  const seenReactions = new Map();
  let reactionCleanup;
  function clearReactions() {
    clearTimeout(reactionCleanup);
    reactions.value = [];
    seenReactions.clear();
  }
  function pruneReactions() {
    const now = boardTime();
    reactions.value = reactions.value.filter((value) => value.expiresAt > now);
    for (const [id, expiry] of seenReactions)
      if (expiry <= now) seenReactions.delete(id);
    if (reactions.value.length)
      reactionCleanup = setTimeout(
        pruneReactions,
        Math.max(
          1,
          Math.min(...reactions.value.map((value) => value.expiresAt)) - now,
        ),
      );
  }
  watch(
    () => [
      state.presentation.sessionId,
      state.presentation.targetGeneration,
      ready.value,
    ],
    clearReactions,
  );
  function isCardLocked(id) {
    const card = state.cards.find((card) => card.id === id);
    if (!card) return false;
    const root = card.parent || card.id;
    return state.edits.some((edit) => {
      const edited = state.cards.find((card) => card.id === edit.cardId);
      return edited && (edited.parent || edited.id) === root;
    });
  }
  function cancelEdit(discardDraft = true) {
    const edit = activeEdit.value;
    activeEdit.value = null;
    editPaused.value = false;
    if (edit) {
      if (discardDraft !== false) editDraft(edit.cardId).clear();
      else editDraft(edit.cardId).write(edit.text);
      cancelViewLease(edit);
    }
  }
  function cancelViewLease(edit) {
    if (socket?.connected)
      socket.emit('card:edit:cancel', {
        boardId,
        joinRequestId,
        cardId: edit.cardId,
        editId: edit.editId,
        ...expectedLifecycle(
          Object.hasOwn(edit, 'lifecycleGeneration')
            ? edit.lifecycleGeneration
            : lifecycle.generation,
        ),
      });
  }
  let socket,
    disposed = false,
    terminated = false,
    connectionGeneration = 0,
    editConnection = null,
    editBinding = null;
  let joinRequestId = null,
    admissionId = boardUuid(),
    admissionAttempted = false,
    admissionPaused = false,
    activeRequest = null,
    requestEpoch = 0;
  let stream = createBoardStream(boardId),
    pendingSnapshot = null,
    progressRequest = null;
  let polling,
    attemptSequence = 0,
    readRecovery = null;
  const queuedRequests = [],
    uncertainRequests = new Map(),
    grabTimers = new Map();
  const isCurrent = () =>
    !disposed && !terminated && isSessionCurrent(actorSession);
  const nowInWindow = (intent) => {
    const age = boardTime() - intent.issuedAt;
    return age <= BOARD_RETRY_WINDOW && age >= -120000;
  };
  function resetReadRecovery() {
    if (readRecovery) {
      clearTimeout(readRecovery.timer);
      clearTimeout(readRecovery.deadlineTimer);
    }
    readRecovery = null;
    readFailure.value = null;
  }
  function readLimited(response, requestId) {
    return (
      response?.ok === false &&
      (response.code || response.message) === 'RATE_LIMITED' &&
      Object.entries({ requestId, boardId, joinRequestId }).every(
        ([key, value]) =>
          response[key] === undefined || response[key] === value,
      )
    );
  }
  function syncReadExhausted() {
    return readRecovery?.exhausted && readRecovery.kind === 'sync';
  }
  function readBlockedOutcome(entry) {
    const offered = entry.sent || entry.autoAttempts > 0;
    return (
      entry.confirmed ||
      boardCommandFailure(
        offered ? 'COMMIT_UNKNOWN' : 'RATE_LIMITED',
        offered ? 'unknown' : 'rejected',
        entry.intent?.commandId,
      )
    );
  }
  function settleReadBlockedRequests() {
    for (const entry of queuedRequests.splice(0))
      settleEntry(entry, readBlockedOutcome(entry));
    const entry = activeRequest;
    // A REST operation already running owns its receipt/retry completion.
    if (entry && !entry.runningRest) {
      activeRequest = null;
      settleEntry(entry, readBlockedOutcome(entry));
    }
    updateBusy();
  }
  function exhaustReadRecovery(episode) {
    if (readRecovery !== episode || !isCurrent()) return;
    clearTimeout(episode.timer);
    clearTimeout(episode.deadlineTimer);
    episode.timer = null;
    episode.exhausted = true;
    progressRequest = null;
    if (episode.kind === 'sync') {
      clearSnapshot(false);
      settleReadBlockedRequests();
    }
    readFailure.value = requestError(episode.reason, 'RATE_LIMITED');
  }
  function readNotBefore(reason) {
    const hint = reason?.retryAfterMs;
    return Date.now() + (Number.isFinite(hint) && hint >= 0 ? hint : 0);
  }
  function beginReadRecovery(kind, reason, notBefore = readNotBefore(reason)) {
    const episode = (readRecovery = {
      kind,
      reason,
      notBefore,
      offers: 1,
      deadline: Date.now() + 20000,
      connection: connectionGeneration,
      binding: joinRequestId,
      timer: null,
      deadlineTimer: null,
      exhausted: false,
    });
    episode.deadlineTimer = setTimeout(
      () => exhaustReadRecovery(episode),
      20000,
    );
    return episode;
  }
  function deferRead(kind, reason) {
    const episode = readRecovery || beginReadRecovery(kind, reason);
    if (kind === 'sync') {
      episode.kind = 'sync';
      progressRequest = null;
    }
    if (reason) {
      episode.reason = reason;
      episode.notBefore = readNotBefore(reason);
    }
    if (episode.exhausted) {
      if (episode.kind === 'sync') settleReadBlockedRequests();
      return;
    }
    if (episode.timer !== null) return;
    const delay =
      Math.max(
        episode.offers === 1 ? 1000 : 2000,
        episode.notBefore - Date.now(),
      ) + Math.floor(Math.random() * 251);
    if (
      episode.offers >= 3 ||
      delay > 5000 ||
      Date.now() + delay >= episode.deadline
    ) {
      exhaustReadRecovery(episode);
      return;
    }
    episode.timer = setTimeout(() => {
      if (
        readRecovery !== episode ||
        !isCurrent() ||
        episode.connection !== connectionGeneration ||
        episode.binding !== joinRequestId
      )
        return;
      episode.timer = null;
      if (Date.now() >= episode.deadline) {
        exhaustReadRecovery(episode);
        return;
      }
      episode.offers++;
      if (episode.kind === 'sync') requestSnapshot(false, true);
      else checkProgress(true);
    }, delay);
  }
  function releaseGrabbed(id) {
    clearTimeout(grabTimers.get(id));
    grabTimers.delete(id);
    grabbed.delete(id);
  }
  function clearGrabbed() {
    for (const timer of grabTimers.values()) clearTimeout(timer);
    grabTimers.clear();
    grabbed.clear();
  }
  function updateBusy() {
    busy.value = Boolean(
      (activeRequest && !activeRequest.background) ||
      queuedRequests.some((entry) => !entry.background),
    );
    // Visual metadata only. Commands retain the same busy/exclusive guards.
    const foreground = [activeRequest, ...queuedRequests].filter(
      (entry) => entry && !entry.background,
    );
    commentOnlyBusy.value =
      busy.value &&
      foreground.length > 0 &&
      foreground.every((entry) => entry.event === 'comment:create');
  }
  function settleEntry(entry, outcome) {
    if (entry.settled) return;
    entry.settled = true;
    if (
      entry.intent &&
      entry.event !== 'icebreaker:renew' &&
      outcome.status === 'unknown'
    ) {
      uncertainRequests.set(entry.key, {
        intent: entry.intent,
        autoAttempts: entry.autoAttempts,
      });
    } else if (entry.key && outcome.code !== 'COMMAND_EXPIRED')
      uncertainRequests.delete(entry.key);
    entry.resolve(outcome);
  }
  function cancelAll(code = 'COMMAND_CANCELLED') {
    requestEpoch++;
    const pending = activeRequest
      ? [activeRequest, ...queuedRequests]
      : [...queuedRequests];
    activeRequest = null;
    queuedRequests.length = 0;
    for (const entry of pending)
      settleEntry(
        entry,
        boardCommandFailure(code, 'cancelled', entry.intent?.commandId),
      );
    updateBusy();
  }
  function finishRequest(entry, outcome, quiet = false) {
    if (!isCurrent() || activeRequest !== entry || entry.epoch !== requestEpoch)
      return;
    if (authFailure(outcome)) return;
    if (admissionFailure(outcome)) return;
    activeRequest = null;
    if (!quiet && !outcome.ok && outcome.status !== 'cancelled')
      report(boardCommandError(outcome));
    settleEntry(entry, outcome);
    updateBusy();
    sendNextRequest();
  }
  function canSend(entry) {
    return (
      nowInWindow(entry.intent) &&
      (entry.autoAttempts < 2 || entry.manualRemaining > 0)
    );
  }
  function recoverRequest(entry) {
    if (activeRequest !== entry || !isCurrent()) return;
    entry.awaitingRetry = true;
    if (entry.event === 'icebreaker:renew') {
      requestSnapshot();
      finishRequest(
        entry,
        boardCommandFailure(
          'COMMIT_UNKNOWN',
          'unknown',
          entry.intent.commandId,
        ),
      );
      return;
    }
    if (!canSend(entry)) {
      if (socket?.connected) requestSnapshot();
      finishRequest(
        entry,
        boardCommandFailure(
          nowInWindow(entry.intent) ? 'COMMIT_UNKNOWN' : 'COMMAND_EXPIRED',
          nowInWindow(entry.intent) ? 'unknown' : 'rejected',
          entry.intent.commandId,
        ),
      );
      if (socket?.connected) requestSnapshot();
      return;
    }
    if (socket?.connected) requestSnapshot();
  }
  function sendNextRequest() {
    if (
      !isCurrent() ||
      !ready.value ||
      !socket?.connected ||
      stream.awaitingSnapshot
    )
      return;
    let entry = activeRequest;
    if (entry) {
      if (!entry.awaitingRetry || entry.runningRest) return;
    } else {
      entry = queuedRequests.shift();
      if (!entry) return;
      activeRequest = entry;
      updateBusy();
    }
    if (
      !entry.run &&
      [entry.intent?.payload.cardId, entry.intent?.payload.toCard]
        .filter(Boolean)
        .some(
          (id) =>
            !visibleCard(id) ||
            (entry.ideaViewEpoch !== ideaViewEpoch.value &&
              !isMine(
                state.cards.find((card) => card.id === id),
                actorId,
              )),
        )
    ) {
      finishRequest(
        entry,
        boardCommandFailure(
          'COMMAND_CANCELLED',
          'cancelled',
          entry.intent.commandId,
        ),
        true,
      );
      return;
    }
    if (entry.run) {
      entry.runningRest = true;
      Promise.resolve()
        .then(() =>
          isCurrent() && activeRequest === entry
            ? entry.run()
            : boardCommandFailure('COMMAND_CANCELLED', 'cancelled'),
        )
        .then(
          (outcome) => {
            if (
              (outcome?.needsSync || outcome?.status === 'unknown') &&
              socket?.connected
            ) {
              if (outcome.ok) entry.confirmed = outcome;
              if (syncReadExhausted()) {
                finishRequest(entry, outcome);
                return;
              }
              requestSnapshot();
              if (outcome.ok) return;
            }
            finishRequest(
              entry,
              outcome?.status ? outcome : { ok: true, status: 'applied' },
            );
          },
          (error) =>
            finishRequest(
              entry,
              boardCommandFailure(error.message || 'NETWORK_ERROR'),
            ),
        );
      return;
    }
    if (!canSend(entry)) {
      finishRequest(
        entry,
        boardCommandFailure(
          'COMMAND_EXPIRED',
          'rejected',
          entry.intent.commandId,
        ),
      );
      return;
    }
    if (entry.autoAttempts < 2) entry.autoAttempts++;
    else entry.manualRemaining--;
    entry.awaitingRetry = false;
    entry.sent = true;
    if (entry.originConnection === undefined) {
      entry.originConnection = connectionGeneration;
      entry.originBinding = joinRequestId;
    }
    const token = (entry.attemptToken = ++attemptSequence);
    const connection = connectionGeneration;
    const binding = joinRequestId;
    entry.attemptConnection = connection;
    entry.attemptBinding = binding;
    try {
      socket.timeout(10000).emit(
        entry.event,
        {
          ...entry.intent.payload,
          boardId,
          joinRequestId: binding,
          commandId: entry.intent.commandId,
          issuedAt: entry.intent.issuedAt,
        },
        (error, response) => {
          if (
            !isCurrent() ||
            activeRequest !== entry ||
            entry.epoch !== requestEpoch ||
            token !== entry.attemptToken ||
            connection !== connectionGeneration ||
            binding !== joinRequestId
          )
            return;
          if (!error && authFailure(response)) return;
          if (error || response?.commandId !== entry.intent.commandId) {
            recoverRequest(entry);
            return;
          }
          if (admissionFailure(response)) return;
          if (response?.ok === true && !bootstrap(response)) return;
          observeBoardServerTime(response.serverTime);
          if (response.status === 'unknown' || response.retryable === true) {
            recoverRequest(entry);
            return;
          }
          if (state.board.anonymous && response.edit)
            response = { ...response, edit: ownEdit(response.edit) };
          const outcome =
            response.ok === true
              ? { ...response, status: response.status || 'applied' }
              : {
                  ...response,
                  ok: false,
                  status: 'rejected',
                  code: response.code || response.message || 'ACCESS_DENIED',
                };
          const head = response.stream;
          const missing =
            head &&
            stream.cursor &&
            head.subscriptionId === stream.cursor.subscriptionId &&
            head.epoch === stream.cursor.epoch &&
            head.revision > stream.cursor.revision;
          if (response.needsSync || missing) {
            entry.confirmed = outcome;
            requestSnapshot();
          } else finishRequest(entry, outcome);
        },
      );
    } catch {
      recoverRequest(entry);
    }
  }
  function releaseObservedPresentationRequest() {
    const entry = activeRequest,
      value = state.presentation;
    if (
      !entry ||
      !entry.sent ||
      entry.attemptConnection !== connectionGeneration ||
      entry.attemptBinding !== joinRequestId ||
      entry.intent?.payload.epoch !== stream.cursor?.epoch
    )
      return;
    const intent = entry.intent.payload;
    const observed =
      entry.event === 'presentation:start'
        ? value.version > intent.expectedVersion
        : entry.event === 'presentation:switch'
          ? value.sessionId !== intent.sessionId ||
            value.targetGeneration > intent.expectedTargetGeneration
          : entry.event === 'presentation:stop' &&
            value.sessionId !== intent.sessionId;
    if (observed)
      finishRequest(
        entry,
        boardCommandFailure(
          'COMMIT_UNKNOWN',
          'unknown',
          entry.intent.commandId,
        ),
        true,
      );
  }
  function applyChanges(batch) {
    if (
      batch.changes.some(
        ({ event, payload }) =>
          (event === 'state:presentation' && !validPresentation(payload)) ||
          (event === 'state:presentation:hand' && !validHandDelta(payload)),
      )
    ) {
      requestSnapshot();
      return false;
    }
    const projected = {
      presentation: state.presentation,
      presentationHands: state.presentationHands,
    };
    for (const { event, payload } of batch.changes) {
      if (event === 'state:presentation')
        applyBoardEvent(projected, event, payload);
      if (
        event === 'state:presentation:hand' &&
        applyHandDelta(projected, payload, actorId) === 'gap'
      ) {
        requestSnapshot();
        return false;
      }
    }
    let nextOwnEdit = state.ownEdit;
    let ownEditChanged = false;
    for (const { event, payload } of batch.changes) {
      if (event === 'state:presentation:hand') {
        if (applyHandDelta(state, payload, actorId) === 'gap') {
          requestSnapshot();
          return false;
        }
      } else if (event === 'state:edit:own' && state.board.anonymous) {
        // A release/acquire pair is one committed state. Never expose its
        // transient private null to the editor's permission/lease checks.
        nextOwnEdit = ownEdit(payload);
        ownEditChanged = true;
      } else applyBoardEvent(state, event, payload);
      if (event === 'state:board:phase') clearGrabbed();
      if (['event:card:move', 'event:card:group'].includes(event))
        releaseGrabbed(payload.card.id);
      if (event === 'event:board:delete') {
        notify(t('notifications.BOARD_DELETED'));
        terminal('BOARD_NOT_FOUND');
        return false;
      }
    }
    if (ownEditChanged) state.ownEdit = nextOwnEdit;
    releaseObservedPresentationRequest();
    if (
      batch.changes.some(({ event }) =>
        ['event:role:set', 'state:board:phase'].includes(event),
      )
    )
      queueMicrotask(() => {
        if (isCurrent()) requestSnapshot();
      });
    return true;
  }
  function clearDomain() {
    clearGrabbed();
    state.presentation = emptyPresentation();
    state.presentationHands = emptyPresentationHands();
    clearReactions();
    state.ownEdit = null;
    for (const key of [
      'board',
      'columns',
      'cards',
      'comments',
      'users',
      'icebreakers',
      'edits',
      'actionItems',
    ])
      state[key] = key === 'board' ? {} : [];
  }
  function endSession(event = {}) {
    if (
      !isCurrent() ||
      (event.sessionId && event.sessionId !== actorSession.sessionId)
    )
      return;
    resetReadRecovery();
    ready.value = false;
    cancelEdit(false);
    cancelAll('AUTH_UNAUTHORIZED');
    uncertainRequests.clear();
    terminated = true;
    clearSnapshot(false);
    progressRequest = null;
    clearDomain();
    socket?.disconnect();
    endAuthSession(event, actorSession);
  }
  function authFailure(response) {
    const code = response?.code || response?.message;
    if (code === 'AUTH_UNAUTHORIZED') {
      endSession();
      return true;
    }
    if (code === 'SESSION_CHANGED') {
      resetReadRecovery();
      ready.value = false;
      cancelEdit(false);
      cancelAll('COMMAND_CANCELLED');
      uncertainRequests.clear();
      clearSnapshot(false);
      socket?.disconnect();
      refreshSession(actorSession);
      return true;
    }
    return false;
  }
  function terminal(code) {
    if (disposed || terminated) return;
    resetReadRecovery();
    setBoardNotice(actorId, boardId, code, state.board.name);
    preserveEditDraft();
    ready.value = false;
    cancelEdit(false);
    cancelAll(code);
    uncertainRequests.clear();
    terminated = true;
    clearInterval(polling);
    clearSnapshot(false);
    progressRequest = null;
    clearDomain();
    failure.value = new Error(code);
    socket?.disconnect();
    router.replace('/myboards');
  }
  function admissionFailure(response) {
    const code = response?.code || response?.message;
    if (
      [
        'BOARD_CONNECTION_REPLACED',
        'BOARD_CONNECTION_EXPIRED',
        'BOARD_LIFECYCLE_STALE',
      ].includes(code)
    ) {
      terminal(code);
      return true;
    }
    if (['BOARD_CAPACITY', 'PROTOCOL_MISMATCH'].includes(code)) {
      resetReadRecovery();
      admissionPaused = true;
      ready.value = false;
      if (code === 'PROTOCOL_MISMATCH') preserveEditDraft();
      cancelEdit(false);
      cancelAll(code);
      uncertainRequests.clear();
      clearSnapshot(false);
      progressRequest = null;
      clearDomain();
      failure.value = requestError(response);
      socket?.disconnect();
      status.value = 'paused';
      return true;
    }
    return false;
  }
  function rejoin() {
    if (!isCurrent() || !socket?.connected) return;
    resetReadRecovery();
    clearSnapshot(false);
    cancelEdit(false);
    if (activeRequest && !activeRequest.run) {
      if (activeRequest.durable) {
        activeRequest.awaitingRetry = true;
        activeRequest.attemptToken = ++attemptSequence;
      } else
        finishRequest(activeRequest, boardCommandFailure('CARD_EDIT_EXPIRED'));
    }
    joinRequestId = boardUuid();
    requestSnapshot(true);
  }
  function clearSnapshot(result = false) {
    if (!pendingSnapshot) return;
    const pending = pendingSnapshot;
    pendingSnapshot = null;
    clearTimeout(pending.timer);
    pending.resolve(result);
  }
  function requestSnapshot(initial = false, recoveryOffer = false) {
    if (pendingSnapshot) return pendingSnapshot.promise;
    if (!isCurrent() || admissionPaused || !socket?.connected || !joinRequestId)
      return Promise.resolve(false);
    if (!initial && readRecovery && !recoveryOffer) {
      deferRead('sync');
      return Promise.resolve(false);
    }
    progressRequest = null;
    stream = restartBoardStream(stream);
    const requestId = boardUuid();
    let resolve;
    const promise = new Promise((done) => {
      resolve = done;
    });
    const pending = (pendingSnapshot = {
      requestId,
      generation: stream.generation,
      connection: connectionGeneration,
      binding: joinRequestId,
      resolve,
      promise,
    });
    pending.timer = setTimeout(() => {
      if (pendingSnapshot === pending) {
        clearSnapshot(false);
        if (!initial && readRecovery) deferRead('sync');
      }
    }, 5000);
    socket.timeout(5000).emit(
      initial ? 'board:join' : 'board:sync',
      {
        boardId,
        joinRequestId,
        requestId,
        ...expectedLifecycle(lifecycle.generation),
        ...(initial
          ? {
              boardProtocol: 'anonymous-v3',
              admissionId,
              admissionMode: admissionAttempted ? 'resume' : 'enter',
            }
          : {}),
      },
      (error, response) => {
        if (
          pendingSnapshot !== pending ||
          !isCurrent() ||
          pending.connection !== connectionGeneration ||
          pending.binding !== joinRequestId
        )
          return;
        if (!error && authFailure(response)) return;
        if (!error && response?.ok === true && !bootstrap(response)) return;
        if (
          initial &&
          response?.ok === true &&
          response.boardProtocol !== 'anonymous-v3'
        ) {
          admissionFailure({ code: 'PROTOCOL_MISMATCH' });
          return;
        }
        if (!initial && !error && readLimited(response, requestId)) {
          clearSnapshot(false);
          deferRead('sync', response);
          return;
        }
        if (
          !error &&
          response?.requestId === requestId &&
          response.ok === false
        ) {
          if (admissionFailure(response)) return;
          clearSnapshot(false);
          const code = response.code || response.message || 'NETWORK_ERROR';
          if (
            [
              'BOARD_NOT_FOUND',
              'BOARD_JOIN_FORBIDDEN',
              'ACCESS_DENIED',
            ].includes(code)
          )
            terminal(code);
          else if (code === 'BOARD_NOT_JOINED') {
            if (initial) terminal(code);
            else rejoin();
          } else if (!initial && readRecovery) deferRead('sync');
        }
      },
    );
    if (initial) admissionAttempted = true;
    return promise;
  }
  function receiveSnapshot(snapshot) {
    const pending = pendingSnapshot;
    if (
      !pending ||
      !isCurrent() ||
      snapshot?.boardId !== boardId ||
      snapshot.joinRequestId !== joinRequestId ||
      snapshot.requestId !== pending.requestId ||
      pending.connection !== connectionGeneration ||
      pending.binding !== joinRequestId
    )
      return;
    if (snapshot.boardProtocol !== 'anonymous-v3') {
      admissionFailure({ code: 'PROTOCOL_MISMATCH' });
      return;
    }
    if (
      !validPresentation(snapshot.presentation) ||
      !validPresentationHands(snapshot.presentationHands, snapshot.presentation)
    ) {
      clearSnapshot(false);
      requestSnapshot();
      return;
    }
    if (snapshot.board?.id !== boardId) {
      clearSnapshot(false);
      return;
    }
    if (!bootstrap(snapshot)) return;
    snapshot = anonymousSnapshot(snapshot);
    const accepted = acceptBoardSnapshot(stream, snapshot, pending.generation);
    if (!accepted.snapshot) return;
    if (!accepted.needsSync) resetReadRecovery();
    stream = accepted.stream;
    observeBoardServerTime(snapshot.serverTime);
    for (const key of [
      'board',
      'columns',
      'cards',
      'comments',
      'users',
      'icebreakers',
      'edits',
      'actionItems',
    ])
      state[key] = snapshot[key] || (key === 'board' ? {} : []);
    state.ownEdit = ownEdit(snapshot.ownEdit);
    state.presentation = { ...snapshot.presentation };
    state.presentationHands = {
      ...snapshot.presentationHands,
      entries: snapshot.presentationHands.entries.map((entry) => ({
        ...entry,
      })),
      ownHand: snapshot.presentationHands.ownHand && {
        ...snapshot.presentationHands.ownHand,
      },
    };
    state.today = snapshot.today || '';
    state.timeZone = snapshot.timeZone;
    for (const batch of accepted.batches)
      if (!applyChanges(batch)) {
        clearSnapshot(false);
        return;
      }
    clearGrabbed();
    ready.value = true;
    status.value = 'connected';
    failure.value = null;
    if (
      activeEdit.value &&
      !(
        editConnection === connectionGeneration &&
        editBinding === joinRequestId &&
        snapshot.ownEdit?.editId === activeEdit.value.editId &&
        snapshot.ownEdit?.cardId === activeEdit.value.cardId &&
        hasOwnLease(activeEdit.value) &&
        can(
          'card:edit',
          state.cards.find((card) => card.id === activeEdit.value.cardId),
        )
      )
    ) {
      if (state.board.phase === 'discussion' || editPaused.value)
        editPaused.value = true;
      else cancelEdit(false);
    }
    releaseObservedPresentationRequest();
    document.title = `${state.board.name} · OhMyRetro`;
    clearSnapshot(true);
    const entry = activeRequest;
    if (
      entry?.event === 'card:edit:start' &&
      entry.sent &&
      entry.originConnection === connectionGeneration &&
      entry.originBinding === joinRequestId &&
      snapshot.ownEdit?.cardId === entry.intent.payload.cardId
    ) {
      const own = state.board.anonymous
        ? state.ownEdit
        : state.edits.find(
            (edit) =>
              edit.editId === snapshot.ownEdit.editId &&
              edit.cardId === snapshot.ownEdit.cardId &&
              edit.userId === actorId,
          );
      if (
        own &&
        own.editId === snapshot.ownEdit.editId &&
        own.cardId === entry.intent.payload.cardId &&
        can(
          'card:edit',
          state.cards.find((card) => card.id === own.cardId),
        )
      )
        entry.confirmed = {
          ok: true,
          status: 'applied',
          commandId: entry.intent.commandId,
          edit: { ...own },
        };
    }
    if (entry?.confirmed) finishRequest(entry, entry.confirmed);
    else sendNextRequest();
    if (accepted.needsSync) requestSnapshot();
  }
  function checkProgress(recoveryOffer = false) {
    if (
      !isCurrent() ||
      admissionPaused ||
      !socket?.connected ||
      !joinRequestId ||
      pendingSnapshot
    )
      return;
    if (readRecovery && !recoveryOffer) {
      if (stream.awaitingSnapshot || !stream.cursor) deferRead('sync');
      return;
    }
    if (stream.awaitingSnapshot || !stream.cursor) {
      requestSnapshot(!ready.value);
      return;
    }
    if (progressRequest && Date.now() - progressRequest.started < 5000) return;
    const pending = (progressRequest = {
      requestId: boardUuid(),
      connection: connectionGeneration,
      generation: stream.generation,
      binding: joinRequestId,
      subscriptionId: stream.cursor.subscriptionId,
      started: Date.now(),
    });
    socket.timeout(5000).emit(
      'board:progress',
      {
        boardId,
        joinRequestId,
        subscriptionId: pending.subscriptionId,
        requestId: pending.requestId,
        known: {
          epoch: stream.cursor.epoch,
          revision: stream.cursor.revision,
        },
        ...expectedLifecycle(lifecycle.generation),
      },
      (error, response) => {
        if (
          progressRequest !== pending ||
          !isCurrent() ||
          pending.connection !== connectionGeneration ||
          pending.generation !== stream.generation ||
          pending.binding !== joinRequestId
        )
          return;
        progressRequest = null;
        if (!error && authFailure(response)) return;
        if (!error && readLimited(response, pending.requestId)) {
          observeBoardServerTime(response.serverTime);
          deferRead('progress', response);
          return;
        }
        if (
          error ||
          response?.requestId !== pending.requestId ||
          response.boardId !== boardId ||
          response.joinRequestId !== joinRequestId
        ) {
          if (readRecovery) deferRead(readRecovery.kind);
          return;
        }
        observeBoardServerTime(response.serverTime);
        if (response?.ok === true && !bootstrap(response)) return;
        if (response.ok === false) {
          if (admissionFailure(response)) return;
          const code = response.code || response.message;
          if (
            [
              'BOARD_NOT_FOUND',
              'BOARD_JOIN_FORBIDDEN',
              'ACCESS_DENIED',
            ].includes(code)
          )
            terminal(code);
          else if (code === 'BOARD_NOT_JOINED') rejoin();
          else requestSnapshot();
          return;
        }
        if (
          response.needsSync ||
          response.epoch !== stream.cursor.epoch ||
          response.subscriptionId !== stream.cursor.subscriptionId ||
          response.revision > stream.cursor.revision
        )
          requestSnapshot();
        else resetReadRecovery();
      },
    );
  }
  const me = computed(() =>
    state.users.find((user) => user.id === session.user?.id),
  );
  const myRole = computed(() => me.value?.role || null);
  const usedLikes = computed(() =>
    state.cards.reduce(
      (count, card) => count + (likedByMe(card, actorId) ? 1 : 0),
      0,
    ),
  );
  const can = (action, subject) => {
    const cardId =
      action.startsWith('card:') || action === 'comment:create'
        ? subject?.id
        : action.startsWith('comment:')
          ? subject?.card
          : null;
    return (
      ready.value &&
      (!cardId || visibleCard(cardId)) &&
      check(
        session.config?.policies,
        myRole.value,
        state.board.phase,
        session.user?.id,
        action,
        subject,
      )
    );
  };
  const editUsable = computed(() => {
    const edit = activeEdit.value;
    return Boolean(
      edit &&
      !editPaused.value &&
      isCurrent() &&
      ready.value &&
      socket?.connected &&
      editConnection === connectionGeneration &&
      editBinding === joinRequestId &&
      state.board.phase !== 'discussion' &&
      hasOwnLease(edit) &&
      can(
        'card:edit',
        state.cards.find((card) => card.id === edit.cardId),
      ),
    );
  });
  const canPresent = computed(
    () =>
      ready.value &&
      isCurrent() &&
      state.board.phase === 'discussion' &&
      ['owner', 'moderator'].includes(myRole.value),
  );
  function startPresentation(targetCardId) {
    if (!canPresent.value || state.presentation.sessionId || !stream.cursor)
      return Promise.resolve(boardCommandFailure('PRESENTATION_FORBIDDEN'));
    return command('presentation:start', {
      epoch: stream.cursor.epoch,
      expectedVersion: state.presentation.version,
      targetCardId,
    });
  }
  async function stopPresentation() {
    if (
      !canPresent.value ||
      !state.presentation.sessionId ||
      !stream.cursor ||
      presentationStopping.value
    )
      return;
    presentationStopping.value = true;
    try {
      return await command('presentation:stop', {
        epoch: stream.cursor.epoch,
        sessionId: state.presentation.sessionId,
        expectedTargetGeneration: state.presentation.targetGeneration,
      });
    } finally {
      presentationStopping.value = false;
    }
  }
  async function switchPresentation(targetCardId) {
    if (
      !canPresent.value ||
      !state.presentation.sessionId ||
      !stream.cursor ||
      presentationSwitching.value
    )
      return;
    presentationSwitching.value = true;
    try {
      return await command('presentation:switch', {
        epoch: stream.cursor.epoch,
        sessionId: state.presentation.sessionId,
        expectedTargetGeneration: state.presentation.targetGeneration,
        targetCardId,
      });
    } finally {
      presentationSwitching.value = false;
    }
  }
  function socialCommand(event, data) {
    if (
      !isCurrent() ||
      !ready.value ||
      !socket?.connected ||
      !stream.cursor ||
      !state.presentation.sessionId
    )
      return Promise.resolve(boardCommandFailure('NETWORK_ERROR'));
    const intent = createBoardIntent(
      actorId,
      boardId,
      event,
      {
        epoch: stream.cursor.epoch,
        sessionId: state.presentation.sessionId,
        ...data,
      },
      lifecycle.generation,
    );
    const connection = connectionGeneration,
      binding = joinRequestId;
    return new Promise((resolve) => {
      socket.timeout(3000).emit(
        event,
        {
          ...intent.payload,
          boardId,
          joinRequestId: binding,
          commandId: intent.commandId,
          issuedAt: intent.issuedAt,
        },
        (error, response) => {
          if (
            !isCurrent() ||
            connection !== connectionGeneration ||
            binding !== joinRequestId
          ) {
            resolve(boardCommandFailure('COMMAND_CANCELLED', 'cancelled'));
            return;
          }
          if (!error && (authFailure(response) || admissionFailure(response))) {
            resolve(boardCommandFailure('ACCESS_DENIED'));
            return;
          }
          if (error || response?.commandId !== intent.commandId) {
            requestSnapshot();
            resolve(boardCommandFailure('COMMIT_UNKNOWN', 'unknown'));
            return;
          }
          observeBoardServerTime(response.serverTime);
          if (response?.ok === true && !bootstrap(response)) {
            resolve(boardCommandFailure('BOARD_LIFECYCLE_STALE', 'cancelled'));
            return;
          }
          const outcome = response.ok
            ? { ...response, status: response.status || 'applied' }
            : {
                ...response,
                ok: false,
                status: 'rejected',
                code: response.code || response.message,
              };
          if (
            outcome.needsSync ||
            outcome.stream?.revision > stream.cursor?.revision ||
            outcome.code === 'PRESENTATION_HAND_STALE'
          )
            requestSnapshot();
          if (!outcome.ok) report(boardCommandError(outcome));
          resolve(outcome);
        },
      );
    });
  }
  async function setPresentationHand(raised) {
    if (handPending.value) return;
    handPending.value = true;
    try {
      return await socialCommand('presentation:hand:set', {
        raised,
        expectedHandRevision: state.presentationHands.ownHand?.revision || null,
      });
    } finally {
      handPending.value = false;
    }
  }
  async function lowerPresentationHand(entry) {
    if (!canPresent.value || handPending.value) return;
    handPending.value = true;
    try {
      return await socialCommand('presentation:hand:lower', {
        userId: entry.userId,
        expectedHandRevision: entry.revision,
      });
    } finally {
      handPending.value = false;
    }
  }
  async function sendPresentationReaction(emoji) {
    if (
      !REACTION_KEYS.includes(emoji) ||
      reactionPending.value ||
      boardTime() < reactionUntil.value
    )
      return;
    reactionPending.value = true;
    const connection = connectionGeneration,
      binding = joinRequestId;
    try {
      const outcome = await socialCommand('presentation:reaction', {
        expectedTargetGeneration: state.presentation.targetGeneration,
        emoji,
      });
      if (
        !isCurrent() ||
        connection !== connectionGeneration ||
        binding !== joinRequestId
      )
        return outcome;
      if (boardCommandApplied(outcome))
        reactionUntil.value = Math.max(reactionUntil.value, boardTime() + 8000);
      else if (Number.isFinite(outcome?.retryAfterMs))
        reactionUntil.value = Math.max(
          reactionUntil.value,
          boardTime() + outcome.retryAfterMs,
        );
      return outcome;
    } finally {
      reactionPending.value = false;
    }
  }
  function sendBoardCue() {
    if (!isCurrent() || !ready.value || !socket?.connected || !stream.cursor)
      return;
    const connection = connectionGeneration,
      binding = joinRequestId,
      epoch = stream.cursor.epoch;
    const intent = createBoardIntent(
      actorId,
      boardId,
      'board:cue',
      { epoch },
      lifecycle.generation,
    );
    const payload = {
      ...intent.payload,
      boardId,
      joinRequestId: binding,
      requestId: boardUuid(),
      commandId: intent.commandId,
      issuedAt: intent.issuedAt,
    };
    const captured = () =>
      isCurrent() &&
      ready.value &&
      socket?.connected &&
      connection === connectionGeneration &&
      binding === joinRequestId &&
      stream.cursor?.epoch === epoch &&
      !document.hidden;
    const send = (retry) => {
      if (!captured()) return;
      socket.timeout(2500).emit('board:cue', payload, (error, response) => {
        if (!captured()) return;
        if (error) {
          if (!retry) send(true);
          return;
        }
        if (authFailure(response) || admissionFailure(response)) return;
        // This is transient. Neither an ACK nor an error starts an animation,
        // refreshes the board, or recreates a missed signal.
      });
    };
    send(false);
  }
  function connect() {
    if (socket || !isCurrent()) return;
    socket = io({
      path: appPath('/socket.io'),
      autoConnect: false,
      withCredentials: true,
      auth: { sessionId: actorSession.sessionId },
    });
    socket.on('connect', () => {
      if (!isCurrent() || admissionPaused) {
        socket.disconnect();
        return;
      }
      resetReadRecovery();
      connectionGeneration++;
      joinRequestId = boardUuid();
      status.value = 'connecting';
      ready.value = false;
      clearSnapshot(false);
      requestSnapshot(true);
      // The initial route already loaded UI config. A transport reconnect can
      // reach a restarted server with a different global calendar configuration.
      if (connectionGeneration > 1) refreshSession(actorSession);
    });
    socket.on('disconnect', () => {
      resetReadRecovery();
      connectionGeneration++;
      ready.value = false;
      status.value = 'offline';
      clearGrabbed();
      state.edits = [];
      state.ownEdit = null;
      clearSnapshot(false);
      progressRequest = null;
      for (const entry of queuedRequests.splice(0))
        settleEntry(entry, boardCommandFailure('NETWORK_ERROR'));
      if (activeRequest) {
        if (!activeRequest.run && activeRequest.durable)
          activeRequest.awaitingRetry = true;
        else if (!activeRequest.run)
          finishRequest(activeRequest, boardCommandFailure('NETWORK_ERROR'));
      }
      updateBusy();
    });
    socket.on('connect_error', (error) => {
      if (!isCurrent()) return;
      if (authFailure(error?.data || error)) return;
      if (admissionFailure(error?.data || error)) return;
      status.value = 'offline';
    });
    socket.on('auth:logout', endSession);
    socket.on('board:state', receiveSnapshot);
    socket.on('board:event', (frame) => {
      if (!isCurrent() || frame?.joinRequestId !== joinRequestId) return;
      const accepted = acceptBoardEvent(
        stream,
        anonymousFrame(frame, state.board.anonymous),
        stream.generation,
      );
      stream = accepted.stream;
      for (const batch of accepted.batches) if (!applyChanges(batch)) return;
      if (accepted.needsSync) requestSnapshot();
    });
    socket.on('board:signal', (frame) => {
      if (
        frame?.event === 'event:board:connection:replaced' &&
        isCurrent() &&
        frame.boardId === boardId &&
        frame.joinRequestId === joinRequestId &&
        frame.payload?.admissionId === admissionId &&
        frame.payload.code === 'BOARD_CONNECTION_REPLACED'
      ) {
        terminal(frame.payload.code);
        return;
      }
      if (
        !isCurrent() ||
        !stream.cursor ||
        frame?.boardId !== boardId ||
        frame?.joinRequestId !== joinRequestId ||
        frame.subscriptionId !== stream.cursor.subscriptionId ||
        frame.epoch !== stream.cursor.epoch
      )
        return;
      if (
        frame.event === 'event:board:expired' &&
        frame.payload?.code === 'BOARD_NOT_FOUND' &&
        Number.isSafeInteger(frame.revision) &&
        frame.revision >= stream.cursor.revision
      ) {
        notify(t('app.guestBoardExpired'));
        terminal(frame.payload.code);
        return;
      }
      if (frame.event === 'event:presentation:reaction') {
        const value = state.board.anonymous
            ? anonymousReaction(frame.payload)
            : frame.payload,
          now = boardTime();
        if (
          !ready.value ||
          !validReaction(
            value,
            state.presentation,
            now,
            state.board.anonymous,
          ) ||
          seenReactions.has(value.eventId) ||
          document.hidden
        )
          return;
        for (const [id, expiry] of seenReactions)
          if (expiry <= now) seenReactions.delete(id);
        if (seenReactions.size >= 64) return;
        seenReactions.set(value.eventId, value.expiresAt);
        if (value.actorId === actorId)
          reactionUntil.value = Math.max(
            reactionUntil.value,
            value.createdAt + 8000,
          );
        reactions.value = [
          ...reactions.value.filter((entry) => entry.expiresAt > now),
          { ...value },
        ].slice(-8);
        clearTimeout(reactionCleanup);
        pruneReactions();
      }
      if (frame.event === 'event:board:cue') {
        const value = frame.payload,
          now = boardTime();
        if (
          !ready.value ||
          document.hidden ||
          !validBoardCue(value, lifecycle.generation, now) ||
          seenCues.has(value.eventId)
        )
          return;
        seenCues.add(value.eventId);
        clearCue();
        cue.value = { ...value };
        cueTimer = setTimeout(clearCue, Math.max(0, value.expiresAt - now));
      }
      if (frame.event === 'event:card:grab') {
        releaseGrabbed(frame.payload);
        grabbed.add(frame.payload);
        grabTimers.set(
          frame.payload,
          setTimeout(() => releaseGrabbed(frame.payload), 10000),
        );
      }
      if (frame.event === 'event:card:release') releaseGrabbed(frame.payload);
    });
    socket.on('exception', (error) => {
      if (!isCurrent()) return;
      if (authFailure(error)) return;
      if (admissionFailure(error)) return;
      // Business commands settle only their correlated ACK, never another request.
      else if (!ready.value)
        failure.value = requestError(error, 'ACCESS_DENIED');
    });
    polling = setInterval(checkProgress, 5000);
    socket.connect();
  }
  function enqueueRequest(event, data = {}, run) {
    if (syncReadExhausted())
      return Promise.resolve(boardCommandFailure('RATE_LIMITED', 'rejected'));
    if (!isCurrent() || !ready.value || !socket?.connected)
      return Promise.resolve(boardCommandFailure('NETWORK_ERROR'));
    const background = !run && event === 'card:like';
    if (!background && busy.value)
      return Promise.resolve(boardCommandFailure('COMMAND_BUSY'));
    if (background) {
      if (typeof data.liked !== 'boolean')
        return Promise.resolve(boardCommandFailure('PROTOCOL_MISMATCH'));
      const last = [activeRequest, ...queuedRequests]
        .filter(
          (entry) =>
            entry?.event === event &&
            entry.intent.payload.cardId === data.cardId,
        )
        .at(-1);
      if (last && last.intent.payload.liked === data.liked) return last.promise;
    }
    const key = commandIdentity(event, data);
    const previous = uncertainRequests.get(key);
    const intent = run
      ? null
      : previous?.intent ||
        createBoardIntent(actorId, boardId, event, data, lifecycle.generation);
    let resolve;
    const promise = new Promise((done) => {
      resolve = done;
    });
    queuedRequests.push({
      event,
      run,
      key,
      intent,
      background,
      epoch: requestEpoch,
      promise,
      resolve,
      durable: !['card:edit:start', 'icebreaker:renew'].includes(event),
      ideaViewEpoch: ideaViewEpoch.value,
      autoAttempts: previous?.autoAttempts || 0,
      manualRemaining: previous ? 1 : 0,
    });
    updateBusy();
    sendNextRequest();
    return promise;
  }
  function request(event, data = {}) {
    return enqueueRequest(event, data);
  }
  function runExclusive(callback) {
    return enqueueRequest(null, {}, callback);
  }
  function command(event, data = {}) {
    if (
      Object.hasOwn(data, 'expectedLifecycleGeneration') &&
      !sameLifecycle(data.expectedLifecycleGeneration, lifecycle.generation)
    )
      return Promise.resolve(boardCommandFailure('BOARD_LIFECYCLE_STALE'));
    return request(event, data);
  }
  async function beginEdit(card) {
    if (activeEdit.value) return false;
    const viewEpoch = ideaViewEpoch.value;
    const response = await request('card:edit:start', { cardId: card.id });
    if (
      response?.edit &&
      (!visibleCard(card.id) ||
        (!isMine(card, actorId) && viewEpoch !== ideaViewEpoch.value))
    ) {
      cancelViewLease(response.edit);
      return false;
    }
    if (
      !response?.ok ||
      !response.edit ||
      !ready.value ||
      !visibleCard(card.id) ||
      (!isMine(card, actorId) && viewEpoch !== ideaViewEpoch.value) ||
      !hasOwnLease(response.edit)
    )
      return false;
    editConnection = connectionGeneration;
    editBinding = joinRequestId;
    editPaused.value = false;
    activeEdit.value = {
      ...response.edit,
      lifecycleGeneration: lifecycle.generation,
      text:
        editDraft(card.id).read() ??
        (state.cards.find((current) => current.id === card.id)?.text ||
          card.text),
    };
    return true;
  }
  async function saveEdit() {
    const edit = activeEdit.value;
    if (
      !edit ||
      !editUsable.value ||
      busy.value ||
      savingEdit.value ||
      !visibleCard(edit.cardId)
    )
      return false;
    const invalid = validateText(edit.text, {
      field: 'text',
      max: INPUT_LIMITS.cardText,
      emptyCode: 'CARD_EMPTY_TEXT',
      longCode: 'CARD_TEXT_TOO_LONG',
    });
    if (invalid) {
      report(invalid);
      return false;
    }
    savingEdit.value = true;
    try {
      const saved = await command('card:edit:save', {
        cardId: edit.cardId,
        editId: edit.editId,
        text: edit.text,
        ...expectedLifecycle(edit.lifecycleGeneration),
      });
      if (
        boardCommandApplied(saved) &&
        activeEdit.value?.editId === edit.editId
      ) {
        editDraft(edit.cardId).clear();
        activeEdit.value = null;
      }
      return saved;
    } finally {
      savingEdit.value = false;
    }
  }
  watch(
    () => [state.board.phase, activeEdit.value?.editId],
    () => {
      if (activeEdit.value && state.board.phase === 'discussion')
        editPaused.value = true;
    },
    { flush: 'sync' },
  );
  watch(
    () => activeEdit.value && !editUsable.value,
    (lost) => {
      if (!lost || editPaused.value) return;
      cancelEdit(false);
      if (!savingEdit.value) notify(t('app.editInterrupted'), true);
    },
  );
  watch(
    () => (editUsable.value ? activeEdit.value?.editId : null),
    (id, _, onCleanup) => {
      if (!id) return;
      const connection = connectionGeneration,
        binding = joinRequestId;
      let waiting = false;
      const heartbeat = setInterval(() => {
        const edit = activeEdit.value;
        if (!editUsable.value || edit?.editId !== id || waiting) return;
        waiting = true;
        socket.timeout(5000).emit(
          'card:edit:heartbeat',
          {
            boardId,
            joinRequestId: binding,
            cardId: edit.cardId,
            editId: id,
            ...expectedLifecycle(edit.lifecycleGeneration),
          },
          (error, response) => {
            waiting = false;
            if (
              !isCurrent() ||
              connection !== connectionGeneration ||
              binding !== joinRequestId ||
              activeEdit.value?.editId !== id
            )
              return;
            if (!error && (authFailure(response) || admissionFailure(response)))
              return;
            if (!editUsable.value) return;
            if (!error && response?.ok === true && !bootstrap(response)) return;
            if (error) {
              requestSnapshot();
              return;
            }
            if (response?.code === 'RATE_LIMITED') {
              report(new Error('RATE_LIMITED'));
              return;
            }
            if (!response?.ok) {
              cancelEdit(false);
              notify(t('app.editInterrupted'), true);
            }
          },
        );
      }, 10000);
      onCleanup(() => clearInterval(heartbeat));
    },
  );
  function presence(event, cardId) {
    if (ready.value && socket?.connected)
      socket.emit(event, {
        boardId,
        joinRequestId,
        cardId,
        ...expectedLifecycle(lifecycle.generation),
      });
  }
  function retry() {
    if (!isCurrent()) return;
    if (readRecovery) {
      if (!readRecovery.exhausted) return;
      const { kind, reason, notBefore } = readRecovery;
      resetReadRecovery();
      const episode = beginReadRecovery(kind, reason, notBefore);
      const delay = Math.max(0, notBefore - Date.now());
      if (delay >= 20000) {
        exhaustReadRecovery(episode);
        return;
      }
      const offer = () => {
        if (
          readRecovery !== episode ||
          !isCurrent() ||
          episode.connection !== connectionGeneration ||
          episode.binding !== joinRequestId
        )
          return;
        episode.timer = null;
        episode.offers = 1;
        if (episode.kind === 'sync') requestSnapshot(false, true);
        else checkProgress(true);
      };
      if (delay > 0) {
        episode.offers = 0;
        episode.timer = setTimeout(offer, delay);
      } else offer();
      return;
    }
    if (failure.value?.message === 'PROTOCOL_MISMATCH') {
      window.location.reload();
      return;
    }
    if (admissionPaused) {
      admissionPaused = false;
      admissionId = boardUuid();
      admissionAttempted = false;
      joinRequestId = null;
    }
    failure.value = null;
    status.value = 'connecting';
    if (socket?.connected) requestSnapshot(!ready.value);
    else socket?.connect();
  }
  const foreground = () => {
    if (document.visibilityState === 'hidden') clearCue();
    if (
      typeof document === 'undefined' ||
      document.visibilityState !== 'hidden'
    ) {
      refreshBusinessDay();
      checkProgress();
    }
  };
  const stopCalendar = onCalendarChange(() => {
    if (isCurrent() && ready.value && socket?.connected) requestSnapshot();
  });
  if (
    typeof document !== 'undefined' &&
    typeof document.addEventListener === 'function'
  )
    document.addEventListener('visibilitychange', foreground);
  if (typeof window !== 'undefined')
    window.addEventListener('focus', foreground);
  watch(
    () => [
      session.user?.id,
      session.sessionId,
      session.generation,
      session.suspended,
    ],
    () => {
      if (!isSessionCurrent(actorSession)) {
        uncertainRequests.clear();
        terminal('AUTH_UNAUTHORIZED');
      }
    },
  );
  onBeforeUnmount(() => {
    cueCounter.dispose();
    clearCue();
    stopCalendar();
    resetReadRecovery();
    disposed = true;
    cancelEdit(false);
    cancelAll();
    uncertainRequests.clear();
    clearSnapshot(false);
    clearInterval(polling);
    clearGrabbed();
    clearReactions();
    if (
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    )
      document.removeEventListener('visibilitychange', foreground);
    if (typeof window !== 'undefined')
      window.removeEventListener('focus', foreground);
    socket?.removeAllListeners();
    socket?.disconnect();
  });
  return {
    state: viewState,
    rawState: state,
    status,
    visibilityEpoch,
    ready,
    busy,
    commentOnlyBusy: readonly(commentOnlyBusy),
    failure,
    readFailure,
    grabbed,
    activeEdit,
    savingEdit,
    editUsable,
    editPaused,
    canPresent,
    startPresentation,
    stopPresentation,
    presentationStopping,
    presentationSwitching,
    switchPresentation,
    handPending,
    reactionPending,
    reactionUntil,
    reactions,
    cue,
    countTitleClick,
    setPresentationHand,
    lowerPresentationHand,
    sendPresentationReaction,
    isCardLocked,
    beginEdit,
    saveEdit,
    cancelEdit,
    myRole,
    usedLikes,
    can,
    connect,
    command,
    runExclusive,
    presence,
    retry,
    isCurrent,
    bootstrap,
    get lifecycleGeneration() {
      return lifecycle.generation;
    },
  };
}
