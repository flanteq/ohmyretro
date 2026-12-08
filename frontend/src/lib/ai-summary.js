import { reactive, watch } from 'vue';
import { api, boardApi } from './api';
import {
  boardTime,
  createBoardIntent,
  boardCommandApplied,
} from './board-command';
import { captureSession, isSessionCurrent } from './session';
import { requestErrorCode } from './request-error';
import { canRequestSummary } from './ai-profiles';
import {
  createBoardLifecycle,
  lifecycleGeneration,
  boardGeneration,
  expectedLifecycle,
  assertLifecycle,
  sameLifecycle,
} from './board-lifecycle';

export const AI_PROTOCOL = 'ai-summary-v1';
export const AI_DELETE_OPERATION = 'ai:delete_result';
export const AI_EDIT_OPERATION = 'ai:edit_result';
export const AI_REVERT_OPERATION = 'ai:revert_result';
export const AI_CONFIRM_FRESHNESS_OPERATION = 'ai:confirm_result_freshness';
export const validAiFreshnessContext = (value) =>
  value?.freshnessConfirmationVersion === 1 &&
  typeof value.currentSourceDigest === 'string' &&
  /^[0-9a-f]{64}$/.test(value.currentSourceDigest);
export function aiFreshnessTarget(value) {
  const result = value?.savedResult || value;
  if (
    !validAiFreshnessContext(value) ||
    !aiGenerationId(result?.generationId) ||
    !aiRevision(result?.contentRevision) ||
    result.contentRevision === '0' ||
    !validLifecycle(value) ||
    !aiRevision(boardGeneration(value))
  )
    return null;
  return Object.freeze({
    generationId: result.generationId,
    contentRevision: result.contentRevision,
    lifecycleGeneration: boardGeneration(value),
    freshnessConfirmationVersion: 1,
    currentSourceDigest: value.currentSourceDigest,
  });
}
export const AI_SOURCE_FORMATS = [
  'plain_text',
  'limited_markdown_v1',
  'limited_markdown_edit_v2',
];
export function validAiSource(value, boardId) {
  return Boolean(
    value?.protocol === AI_PROTOCOL &&
    value.boardId === boardId &&
    validLifecycle(value) &&
    aiRevision(value.lifecycleGeneration) &&
    aiRevision(value.revision) &&
    aiGenerationId(value.generationId) &&
    aiRevision(value.contentRevision) &&
    value.contentRevision !== '0' &&
    typeof value.sourceText === 'string' &&
    [...value.sourceText].length <= 131072 &&
    new TextEncoder().encode(value.sourceText).length <= 1048576 &&
    !value.sourceText.includes('\0') &&
    AI_SOURCE_FORMATS.includes(value.sourceFormat) &&
    typeof value.edited === 'boolean' &&
    (value.editedAt === null || typeof value.editedAt === 'string'),
  );
}
export function validAiEditReply(value, boardId, intent) {
  return Boolean(
    value?.protocol === AI_PROTOCOL &&
    exactKeys(value, [
      'protocol',
      'ok',
      'operation',
      'status',
      'boardId',
      'revision',
      'lifecycleGeneration',
      'commandId',
      'replayed',
      'receipt',
    ]) &&
    value.ok === true &&
    value.operation === intent.operation &&
    value.boardId === boardId &&
    value.commandId === intent.commandId &&
    typeof value.replayed === 'boolean' &&
    ['applied', 'noop'].includes(value.status) &&
    validLifecycle(value) &&
    aiRevision(value.lifecycleGeneration) &&
    aiRevision(value.revision) &&
    exactKeys(value.receipt, [
      'generationId',
      'contentRevision',
      'acceptedRevision',
      'status',
    ]) &&
    aiGenerationId(value.receipt.generationId) &&
    value.receipt.generationId.toLowerCase() ===
      intent.payload.generationId.toLowerCase() &&
    value.receipt.status === value.status &&
    aiRevision(value.receipt.contentRevision) &&
    value.receipt.contentRevision !== '0' &&
    aiRevision(value.receipt.acceptedRevision) &&
    BigInt(value.receipt.acceptedRevision) <= BigInt(value.revision),
  );
}
export const aiGenerationId = (value) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const generationKey = (value) =>
  typeof value === 'string' ? value.toLowerCase() : null;
const exactKeys = (value, keys) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const validLifecycle = (value) => {
  try {
    boardGeneration(value);
    return true;
  } catch {
    return false;
  }
};
export function validAiDeleteReply(value, boardId, commandId, generationId) {
  return Boolean(
    exactKeys(value, [
      'protocol',
      'ok',
      'operation',
      'status',
      'boardId',
      'revision',
      'commandId',
      'replayed',
      'receipt',
      ...(Object.hasOwn(value || {}, 'lifecycleGeneration')
        ? ['lifecycleGeneration']
        : []),
    ]) &&
    validLifecycle(value) &&
    value.protocol === AI_PROTOCOL &&
    value.ok === true &&
    value.operation === AI_DELETE_OPERATION &&
    value.boardId === boardId &&
    value.commandId === commandId &&
    typeof value.replayed === 'boolean' &&
    ['applied', 'noop'].includes(value.status) &&
    aiRevision(value.revision) &&
    exactKeys(value.receipt, ['generationId', 'acceptedRevision', 'status']) &&
    aiGenerationId(value.receipt.generationId) &&
    aiGenerationId(generationId) &&
    generationKey(value.receipt.generationId) === generationKey(generationId) &&
    value.receipt.status === value.status &&
    aiRevision(value.receipt.acceptedRevision) &&
    BigInt(value.receipt.acceptedRevision) <= BigInt(value.revision),
  );
}
const statuses = [null, 'queued', 'pending', 'complete', 'stale'];
export const aiActive = (value) =>
  ['queued', 'pending'].includes(value?.status);
export const aiRevision = (value) =>
  typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value);
export function validAiMetadata(value) {
  return (
    value?.protocol === AI_PROTOCOL &&
    aiRevision(value.revision) &&
    statuses.includes(value.status)
  );
}
export function validAiSnapshot(value, boardId) {
  return (
    validAiMetadata(value) &&
    validLifecycle(value) &&
    value.boardId === boardId &&
    (value.activeJob === null ||
      (value.activeJob &&
        typeof value.activeJob.id === 'string' &&
        aiActive(value.activeJob))) &&
    (value.savedResult === null ||
      (value.savedResult &&
        ['complete', 'stale'].includes(value.savedResult.state) &&
        typeof value.savedResult.text === 'string' &&
        [...value.savedResult.text].length <= 131072)) &&
    typeof value.capabilities?.canGenerate === 'boolean' &&
    typeof value.capabilities?.canCancel === 'boolean' &&
    (value.capabilities?.canDeleteResult === undefined ||
      typeof value.capabilities.canDeleteResult === 'boolean') &&
    typeof value.capabilities?.reopenBlocked === 'boolean'
  );
}
export function aiPublicSnapshot(value) {
  if (!value) return null;
  const {
    lastJobOutcome,
    quota,
    currentSourceDigest,
    routeOptions,
    ...publicValue
  } = value;
  if (publicValue.savedResult) {
    const { provider, model, ...saved } = publicValue.savedResult;
    publicValue.savedResult = saved;
  }
  publicValue.capabilities = {
    ...publicValue.capabilities,
    canGenerate: false,
    canRequestSharedProfile: false,
    canCancel: false,
    canDeleteResult: false,
    canEditResult: false,
    canRevertResult: false,
    canConfirmFreshness: false,
  };
  return publicValue;
}
export function newerAiMetadata(previous, next) {
  return validAiMetadata(previous) &&
    validAiMetadata(next) &&
    BigInt(previous.revision) > BigInt(next.revision)
    ? previous
    : next;
}

// Only nonsensitive identity survives a reload. Token, route, result and keys
// belong to a mounted resource and are never written to browser storage.
export function aiCommandStorage(actorId, boardId, storage) {
  if (storage === undefined) {
    try {
      storage = globalThis.sessionStorage;
    } catch {
      /* Optional storage. */
    }
  }
  const key = `retro-ai-command:${actorId}:${boardId}`;
  return {
    read() {
      try {
        const raw = storage?.getItem(key);
        if (!raw || raw.length > 1024) return null;
        const value = JSON.parse(raw);
        lifecycleGeneration(value.expectedLifecycleGeneration);
        return value.actorId === actorId &&
          value.boardId === boardId &&
          ['ai:enqueue', 'ai:cancel', AI_DELETE_OPERATION].includes(
            value.operation,
          ) &&
          Number.isSafeInteger(value.issuedAt) &&
          /^\d{13}:[0-9a-f-]{36}$/i.test(value.commandId) &&
          (value.operation !== AI_DELETE_OPERATION ||
            (exactKeys(value, [
              'actorId',
              'boardId',
              'operation',
              'commandId',
              'issuedAt',
              'generationId',
              ...(Object.hasOwn(value, 'expectedContentRevision')
                ? ['expectedContentRevision']
                : []),
              ...(Object.hasOwn(value, 'expectedLifecycleGeneration')
                ? ['expectedLifecycleGeneration']
                : []),
            ]) &&
              aiGenerationId(value.generationId) &&
              (!Object.hasOwn(value, 'expectedContentRevision') ||
                aiRevision(value.expectedContentRevision)) &&
              /^\d{13}:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                value.commandId,
              ) &&
              value.commandId.split(':')[0] === String(value.issuedAt)))
          ? value
          : null;
      } catch {
        return null;
      }
    },
    write(intent, jobId) {
      try {
        storage?.setItem(
          key,
          JSON.stringify({
            actorId,
            boardId,
            operation: intent.operation,
            commandId: intent.commandId,
            issuedAt: intent.issuedAt,
            ...expectedLifecycle(intent.payload?.expectedLifecycleGeneration),
            ...(intent.operation === AI_DELETE_OPERATION
              ? {
                  generationId: generationKey(intent.payload.generationId),
                  ...(intent.payload.expectedContentRevision
                    ? {
                        expectedContentRevision:
                          intent.payload.expectedContentRevision,
                      }
                    : {}),
                }
              : jobId
                ? { jobId }
                : {}),
          }),
        );
      } catch {
        /* Recovery still works in memory when storage is unavailable. */
      }
    },
    clear(expected) {
      try {
        if (expected) {
          const raw = storage?.getItem(key);
          if (!raw || raw.length > 1024) return;
          const value = JSON.parse(raw);
          if (
            value.actorId !== actorId ||
            value.boardId !== boardId ||
            value.operation !== expected.operation ||
            value.commandId !== expected.commandId ||
            generationKey(value.generationId) !==
              generationKey(expected.generationId)
          )
            return;
        }
        storage?.removeItem(key);
      } catch {
        /* Optional storage. */
      }
    },
  };
}

export function createAiSummaryResource({
  boardId,
  isCurrent = () => true,
  role = () => 'owner',
  request = api,
  mutate = boardApi,
  actor = captureSession(),
  storage,
  onDenied = () => {},
  onChange = () => {},
}) {
  const persistence = aiCommandStorage(actor.actorId, boardId, storage);
  const lifecycle = createBoardLifecycle();
  const state = reactive({
    data: null,
    fresh: false,
    loading: false,
    busy: false,
    preview: null,
    previewBusy: false,
    error: '',
    errorDetails: null,
    recovery: persistence.read(),
    recoveryBusy: false,
    expiredDeleteCommandId: null,
    denied: false,
    source: null,
    sourceLoading: false,
    editorRecovery: null,
    acceptedResultBinding: null,
  });
  const path = `/api/boards/${boardId}/ai-summary`;
  const deletedGenerations = new Set();
  let disposed = false,
    started = false,
    sequence = 0,
    authority = 0,
    sendSequence = 0,
    recoverySequence = 0,
    previewSequence = 0,
    controller,
    previewController,
    recoveryController,
    timer,
    backoff = 8000,
    identity,
    frozen,
    attempts = 0,
    revisionFloor = 0n;
  let sourceSequence = 0,
    sourceController,
    editSequence = 0;
  const current = () => !disposed && isCurrent() && isSessionCurrent(actor);
  const stopSession = watch(
    () => isSessionCurrent(actor),
    (value) => {
      if (!value) dispose();
    },
    { flush: 'sync' },
  );
  const visible = () =>
    globalThis.document?.visibilityState !== 'hidden' &&
    globalThis.navigator?.onLine !== false;
  function apply(value) {
    if (!current() || !validAiSnapshot(value, boardId)) return false;
    let changed;
    try {
      changed = lifecycle.observe(value);
    } catch (error) {
      if (error.code !== 'BOARD_LIFECYCLE_STALE') {
        state.fresh = false;
        state.error = 'PROTOCOL_MISMATCH';
      }
      return false;
    }
    if (changed) {
      authorityChanged();
      forgetRecovery();
      deletedGenerations.clear();
      revisionFloor = 0n;
    }
    if (BigInt(value.revision) < revisionFloor) return false;
    if (deletedGenerations.has(generationKey(value.savedResult?.generationId)))
      return false;
    revisionFloor = BigInt(value.revision);
    // Board ACKs carry the result projection. The named choices belong to
    // the owner's last GET and are discarded on every authority change.
    if (role() !== 'owner') state.data = aiPublicSnapshot(value);
    else if (!value.routeOptions && state.data?.routeOptions)
      state.data = { ...value, routeOptions: state.data.routeOptions };
    else state.data = value;
    state.fresh = true;
    state.loading = false;
    state.denied = false;
    onChange(state.data);
    return true;
  }
  function schedule() {
    clearTimeout(timer);
    if (started && current() && visible() && state.data?.activeJob)
      timer = setTimeout(read, backoff);
  }
  function authorityChanged() {
    ++sourceSequence;
    ++editSequence;
    sourceController?.abort();
    state.sourceLoading = false;
    state.source = null;
    state.editorRecovery = null;
    state.acceptedResultBinding = null;
    ++authority;
    ++sendSequence;
    ++recoverySequence;
    ++sequence;
    controller?.abort();
    recoveryController?.abort();
    state.loading = false;
    state.busy = false;
    state.recoveryBusy = false;
    state.errorDetails = null;
    state.fresh = false;
    state.data = aiPublicSnapshot(state.data);
    clearPreview();
  }
  async function read() {
    if (!current()) return;
    const own = ++sequence;
    controller?.abort();
    controller = new AbortController();
    const pending = controller;
    state.loading = true;
    try {
      const value = await request(path, {
        cache: 'no-store',
        signal: pending.signal,
        isCurrent: current,
      });
      if (!current() || own !== sequence || pending.signal.aborted) return;
      if (!validAiSnapshot(value, boardId))
        throw new Error('PROTOCOL_MISMATCH');
      if (!apply(value) && state.error === 'PROTOCOL_MISMATCH') return;
      backoff = 8000;
      if (!state.recovery) state.error = '';
    } catch (error) {
      if (!current() || own !== sequence || pending.signal.aborted) return;
      state.fresh = false;
      state.error = requestErrorCode(error);
      backoff = Math.min(60000, backoff * 2);
      if ([403, 404].includes(error.status)) {
        authorityChanged();
        state.data = null;
        state.denied = true;
        clearPreview();
        onDenied();
      }
    } finally {
      if (own === sequence) {
        state.loading = false;
        if (current()) schedule();
      }
    }
  }
  function clearPreview() {
    ++previewSequence;
    previewController?.abort();
    state.preview = null;
    state.previewBusy = false;
    identity = null;
  }
  async function prepare(selection) {
    if (
      !current() ||
      state.busy ||
      state.recovery ||
      !state.fresh ||
      !canRequestSummary(state.data) ||
      (state.data?.routeOptions && !selection)
    )
      return;
    clearPreview();
    state.error = '';
    state.errorDetails = null;
    identity = createBoardIntent(
      actor.actorId,
      boardId,
      'ai:enqueue',
      {},
      lifecycle.generation,
    );
    const intended = identity,
      own = ++previewSequence;
    previewController = new AbortController();
    state.previewBusy = true;
    try {
      const value = await request(`${path}/preview`, {
        method: 'POST',
        body: {
          ...intended.payload,
          ...(selection ? { selection } : {}),
          commandId: intended.commandId,
          issuedAt: intended.issuedAt,
        },
        cache: 'no-store',
        signal: previewController.signal,
        isCurrent: current,
      });
      if (!current() || own !== previewSequence) return;
      assertLifecycle(intended.payload.expectedLifecycleGeneration, value);
      if (
        value.protocol !== AI_PROTOCOL ||
        value.boardId !== boardId ||
        value.commandId !== intended.commandId ||
        value.issuedAt !== intended.issuedAt ||
        typeof value.previewToken !== 'string' ||
        !value.route ||
        (selection &&
          (value.selection?.source !== selection.source ||
            value.selection?.profileId !== selection.profileId ||
            value.selection?.grantId !== selection.grantId)) ||
        (selection?.source === 'shared' &&
          (!value.profileName ||
            !value.profileOwnerName ||
            !Number.isSafeInteger(value.remaining) ||
            value.remaining < 1 ||
            !value.route.model ||
            !value.route.recipient?.origin ||
            typeof value.route.recipient.basePath !== 'string')) ||
        !Number.isFinite(Date.parse(value.expiresAt))
      )
        throw new Error('PROTOCOL_MISMATCH');
      state.preview = value;
    } catch (error) {
      if (current() && own === previewSequence) {
        state.error = requestErrorCode(error);
        state.errorDetails = error.details;
      }
    } finally {
      if (own === previewSequence) state.previewBusy = false;
    }
  }
  function forgetRecovery(expected) {
    persistence.clear(expected);
    state.recovery = null;
    state.expiredDeleteCommandId = null;
    frozen = null;
    attempts = 0;
  }
  function markDeleteExpired(commandId) {
    if (
      state.recovery?.operation === AI_DELETE_OPERATION &&
      state.recovery.commandId === commandId
    )
      state.expiredDeleteCommandId = commandId;
  }
  function applyDeleteReply(value, target) {
    if (
      !validAiDeleteReply(value, boardId, target.commandId, target.generationId)
    )
      throw new Error('PROTOCOL_MISMATCH');
    assertLifecycle(target.expectedLifecycleGeneration, value);
    ++sequence;
    controller?.abort();
    state.loading = false;
    revisionFloor =
      revisionFloor > BigInt(value.revision)
        ? revisionFloor
        : BigInt(value.revision);
    const key = generationKey(target.generationId);
    deletedGenerations.add(key);
    if (deletedGenerations.size > 128)
      deletedGenerations.delete(deletedGenerations.values().next().value);
    if (
      state.data &&
      generationKey(state.data.savedResult?.generationId) === key
    ) {
      state.data = {
        ...state.data,
        // The outer revision fences reads; only the historical effect proves
        // absence. It must not overwrite newer parent metadata about G2.
        revision: value.receipt.acceptedRevision,
        savedResult: null,
        status: state.data.activeJob?.status || null,
        capabilities: { ...state.data.capabilities, canDeleteResult: false },
      };
      onChange(state.data);
    }
    state.fresh = false;
    forgetRecovery();
    clearPreview();
  }
  async function send(intent, jobId) {
    if (!current() || state.busy || role() !== 'owner') return;
    if (
      state.data &&
      !sameLifecycle(
        intent.payload.expectedLifecycleGeneration,
        lifecycle.generation,
      )
    ) {
      forgetRecovery();
      clearPreview();
      state.error = 'BOARD_LIFECYCLE_STALE';
      return false;
    }
    const permission = authority,
      own = ++sendSequence;
    state.busy = true;
    state.error = '';
    state.errorDetails = null;
    frozen = intent;
    persistence.write(intent, jobId);
    state.recovery = {
      actorId: actor.actorId,
      boardId,
      operation: intent.operation,
      commandId: intent.commandId,
      issuedAt: intent.issuedAt,
      ...expectedLifecycle(intent.payload.expectedLifecycleGeneration),
      ...(intent.operation === AI_DELETE_OPERATION
        ? {
            generationId: intent.payload.generationId,
            ...(intent.payload.expectedContentRevision
              ? {
                  expectedContentRevision:
                    intent.payload.expectedContentRevision,
                }
              : {}),
          }
        : jobId
          ? { jobId }
          : {}),
    };
    try {
      const result = await mutate(
        intent.operation === AI_DELETE_OPERATION
          ? `${path}/result/delete`
          : intent.operation === 'ai:cancel'
            ? `${path}/jobs/${jobId}/cancel`
            : `${path}/jobs`,
        {
          actorId: actor.actorId,
          boardId,
          operation: intent.operation,
          intent,
          autoAttempts: attempts,
          isCurrent: () => current() && permission === authority,
          ...(intent.operation === AI_DELETE_OPERATION
            ? {
                validateReply: (value) =>
                  validAiDeleteReply(
                    value,
                    boardId,
                    intent.commandId,
                    intent.payload.generationId,
                  ),
              }
            : {}),
        },
      );
      if (!current() || permission !== authority) return;
      if (intent.operation === AI_DELETE_OPERATION && role() !== 'owner')
        return;
      if (
        intent.operation === AI_DELETE_OPERATION &&
        boardCommandApplied(result)
      ) {
        applyDeleteReply(result, {
          commandId: intent.commandId,
          generationId: intent.payload.generationId,
          ...expectedLifecycle(intent.payload.expectedLifecycleGeneration),
        });
        await read();
        return true;
      } else if (
        boardCommandApplied(result) &&
        result.commandId === intent.commandId &&
        result.receipt?.jobId
      ) {
        if (!validAiSnapshot(result.aiSummary, boardId))
          throw new Error('PROTOCOL_MISMATCH');
        assertLifecycle(intent.payload.expectedLifecycleGeneration, result);
        assertLifecycle(
          intent.payload.expectedLifecycleGeneration,
          result.aiSummary,
        );
        ++sequence;
        controller?.abort();
        apply(result.aiSummary);
        forgetRecovery();
        clearPreview();
      } else {
        state.error = result.code || 'COMMIT_UNKNOWN';
        if (
          intent.operation === AI_DELETE_OPERATION &&
          result.status === 'rejected' &&
          result.code === 'COMMAND_EXPIRED' &&
          result.commandId === intent.commandId
        )
          markDeleteExpired(intent.commandId);
        state.errorDetails = result.details;
        attempts = result.autoAttempts || attempts;
        if (result.status === 'rejected' && result.code !== 'COMMAND_EXPIRED')
          forgetRecovery();
        if (result.status === 'rejected') {
          clearPreview();
          await read();
          if (current() && permission === authority) state.error = result.code;
        }
      }
    } catch (error) {
      if (current() && permission === authority)
        state.error = requestErrorCode(error);
    } finally {
      if (own === sendSequence) state.busy = false;
      if (current() && permission === authority) schedule();
    }
  }
  async function confirm() {
    if (
      !state.preview ||
      !identity ||
      !state.fresh ||
      !canRequestSummary(state.data) ||
      boardTime() >= Date.parse(state.preview.expiresAt)
    ) {
      state.error = 'AI_CONFIRMATION_CHANGED';
      return;
    }
    const intent = Object.freeze({
      ...identity,
      payload: Object.freeze({
        ...identity.payload,
        previewToken: state.preview.previewToken,
        confirmed: true,
      }),
    });
    await send(intent);
  }
  async function cancel() {
    if (
      !state.fresh ||
      !state.data?.capabilities.canCancel ||
      !state.data.activeJob ||
      state.recovery
    )
      return;
    await send(
      createBoardIntent(
        actor.actorId,
        boardId,
        'ai:cancel',
        {},
        lifecycle.generation,
      ),
      state.data.activeJob.id,
    );
  }
  async function deleteResult(
    generationId,
    expectedGeneration,
    expectedContentRevision,
  ) {
    const targetGeneration =
      arguments.length < 2 ? lifecycle.generation : expectedGeneration;
    if (!sameLifecycle(targetGeneration, lifecycle.generation)) {
      state.error = 'BOARD_LIFECYCLE_STALE';
      return false;
    }
    if (
      !current() ||
      !state.fresh ||
      state.busy ||
      state.recovery ||
      role() !== 'owner' ||
      !state.data?.capabilities.canDeleteResult ||
      state.data.activeJob ||
      !aiGenerationId(generationId)
    )
      return;
    return send(
      createBoardIntent(
        actor.actorId,
        boardId,
        AI_DELETE_OPERATION,
        {
          generationId: generationKey(generationId),
          ...(expectedContentRevision ? { expectedContentRevision } : {}),
          confirmed: true,
        },
        targetGeneration,
      ),
    );
  }
  async function recover() {
    if (
      !current() ||
      role() !== 'owner' ||
      !state.recovery ||
      state.recoveryBusy ||
      state.busy
    )
      return;
    const permission = authority,
      own = ++recoverySequence;
    recoveryController?.abort();
    recoveryController = new AbortController();
    const pending = recoveryController;
    state.recoveryBusy = true;
    const recovery = { ...state.recovery };
    if (
      state.data &&
      !sameLifecycle(recovery.expectedLifecycleGeneration, lifecycle.generation)
    ) {
      forgetRecovery();
      state.recoveryBusy = false;
      state.error = 'BOARD_LIFECYCLE_STALE';
      return false;
    }
    const commandId = recovery.commandId;
    try {
      const value = await request(
        `${path}/commands/${encodeURIComponent(commandId)}`,
        { cache: 'no-store', signal: pending.signal, isCurrent: current },
      );
      if (
        !current() ||
        permission !== authority ||
        own !== recoverySequence ||
        pending.signal.aborted ||
        (recovery.operation === AI_DELETE_OPERATION && role() !== 'owner') ||
        state.recovery?.commandId !== commandId
      )
        return;
      if (recovery.operation === AI_DELETE_OPERATION) {
        if (value?.replayed !== true) throw new Error('PROTOCOL_MISMATCH');
        applyDeleteReply(value, recovery);
        state.error = '';
        await read();
        return true;
      } else {
        if (
          value.commandId !== commandId ||
          !value.receipt?.jobId ||
          !validAiSnapshot(value.aiSummary, boardId)
        )
          throw new Error('PROTOCOL_MISMATCH');
        assertLifecycle(recovery.expectedLifecycleGeneration, value.aiSummary);
        ++sequence;
        controller?.abort();
        apply(value.aiSummary);
        forgetRecovery();
        state.error = '';
      }
    } catch (error) {
      if (
        current() &&
        permission === authority &&
        own === recoverySequence &&
        !pending.signal.aborted
      ) {
        if (
          recovery.operation === AI_DELETE_OPERATION &&
          requestErrorCode(error) === 'COMMAND_EXPIRED' &&
          error.status === 409
        )
          markDeleteExpired(commandId);
        state.error = requestErrorCode(error);
        if (state.error === 'BOARD_LIFECYCLE_STALE') forgetRecovery();
        await read();
        if (
          current() &&
          permission === authority &&
          own === recoverySequence &&
          !pending.signal.aborted
        )
          state.error = requestErrorCode(error);
      }
    } finally {
      if (own === recoverySequence) state.recoveryBusy = false;
    }
  }
  function retry() {
    if (frozen && state.recovery) return send(frozen, state.recovery.jobId);
    if (state.recovery?.operation === AI_DELETE_OPERATION) {
      const recovery = state.recovery;
      return send(
        Object.freeze({
          actorId: actor.actorId,
          boardId,
          operation: AI_DELETE_OPERATION,
          commandId: recovery.commandId,
          issuedAt: recovery.issuedAt,
          payload: Object.freeze({
            ...expectedLifecycle(recovery.expectedLifecycleGeneration),
            generationId: generationKey(recovery.generationId),
            ...(recovery.expectedContentRevision
              ? { expectedContentRevision: recovery.expectedContentRevision }
              : {}),
            confirmed: true,
          }),
        }),
      );
    }
    return recover();
  }
  function newRequest(selection) {
    if (state.recovery?.operation === AI_DELETE_OPERATION) return;
    forgetRecovery();
    state.error = '';
    return prepare(selection);
  }
  async function showCurrentResult() {
    if (
      !current() ||
      role() !== 'owner' ||
      state.busy ||
      state.recoveryBusy ||
      state.recovery?.operation !== AI_DELETE_OPERATION ||
      state.expiredDeleteCommandId !== state.recovery.commandId
    )
      return;
    const expired = { ...state.recovery };
    ++authority;
    ++sendSequence;
    ++recoverySequence;
    ++sequence;
    controller?.abort();
    recoveryController?.abort();
    clearPreview();
    forgetRecovery(expired);
    state.error = '';
    state.errorDetails = null;
    state.fresh = false;
    await read();
    return true;
  }
  async function readSource() {
    if (!current() || role() !== 'owner') return null;
    const own = ++sourceSequence,
      permission = authority;
    sourceController?.abort();
    const pending = (sourceController = new AbortController());
    state.sourceLoading = true;
    state.error = '';
    try {
      const value = await request(`${path}/result/source`, {
        cache: 'no-store',
        signal: pending.signal,
        isCurrent: current,
      });
      if (
        !current() ||
        own !== sourceSequence ||
        permission !== authority ||
        role() !== 'owner' ||
        pending.signal.aborted
      )
        return null;
      if (!validAiSource(value, boardId)) throw new Error('PROTOCOL_MISMATCH');
      assertLifecycle(lifecycle.generation, value);
      const saved = state.data?.savedResult;
      if (
        !saved ||
        generationKey(saved.generationId) !==
          generationKey(value.generationId) ||
        (saved.contentRevision &&
          saved.contentRevision !== value.contentRevision)
      ) {
        await read();
        if (!current() || own !== sourceSequence || permission !== authority)
          return null;
        if (
          state.data?.savedResult?.generationId !== value.generationId ||
          state.data.savedResult.contentRevision !== value.contentRevision
        )
          throw new Error('AI_RESULT_CHANGED');
      }
      state.source = value;
      return value;
    } catch (error) {
      if (
        current() &&
        own === sourceSequence &&
        permission === authority &&
        !pending.signal.aborted
      )
        state.error = requestErrorCode(error);
      return null;
    } finally {
      if (own === sourceSequence) state.sourceLoading = false;
    }
  }
  async function sendEditor(intent, lookup = false) {
    if (!current() || role() !== 'owner' || state.busy || state.recovery)
      return false;
    if (
      !sameLifecycle(
        intent.payload.expectedLifecycleGeneration,
        lifecycle.generation,
      )
    ) {
      state.error = 'BOARD_LIFECYCLE_STALE';
      return false;
    }
    const own = ++editSequence,
      permission = authority;
    state.busy = true;
    state.error = '';
    // Text and the exact retry payload remain only in this mounted resource.
    state.editorRecovery = intent;
    try {
      const value = lookup
        ? await request(
            `${path}/commands/${encodeURIComponent(intent.commandId)}`,
            {
              cache: 'no-store',
              isCurrent: () => current() && permission === authority,
            },
          )
        : await mutate(
            `${path}/result/${intent.operation === AI_EDIT_OPERATION ? 'edit' : intent.operation === AI_CONFIRM_FRESHNESS_OPERATION ? 'confirm-freshness' : 'revert'}`,
            {
              actorId: actor.actorId,
              boardId,
              operation: intent.operation,
              intent,
              autoAttempts: 0,
              isCurrent: () => current() && permission === authority,
              validateReply: (reply) =>
                validAiEditReply(reply, boardId, intent),
            },
          );
      if (
        !current() ||
        own !== editSequence ||
        permission !== authority ||
        role() !== 'owner'
      )
        return false;
      if (boardCommandApplied(value)) {
        if (!validAiEditReply(value, boardId, intent))
          throw new Error('PROTOCOL_MISMATCH');
        assertLifecycle(lifecycle.generation, value);
        state.acceptedResultBinding = aiFreshnessTarget({
          freshnessConfirmationVersion: 1,
          currentSourceDigest: intent.payload.expectedSourceDigest,
          lifecycleGeneration: value.lifecycleGeneration,
          generationId: value.receipt.generationId,
          contentRevision: value.receipt.contentRevision,
        });
        state.editorRecovery = null;
        state.source = null;
        await read();
        return true;
      }
      state.error = value.code || 'COMMIT_UNKNOWN';
      if (value.status === 'rejected') {
        state.editorRecovery = null;
        await read();
        if (current() && permission === authority) state.error = value.code;
      }
    } catch (error) {
      if (current() && own === editSequence && permission === authority) {
        state.error = requestErrorCode(error);
        // A missing lookup is not proof that the original request failed.
        if (!lookup && error.status >= 400 && error.status < 500)
          state.editorRecovery = null;
      }
    } finally {
      if (own === editSequence) state.busy = false;
    }
    return false;
  }
  function editResult(source) {
    if (!validAiFreshnessContext(source)) {
      state.error = 'AI_FRESHNESS_UNAVAILABLE';
      return false;
    }
    if (
      !state.fresh ||
      !state.data?.capabilities.canEditResult ||
      state.data.activeJob ||
      state.editorRecovery ||
      !validAiSource(source, boardId)
    )
      return false;
    return sendEditor(
      createBoardIntent(
        actor.actorId,
        boardId,
        AI_EDIT_OPERATION,
        {
          generationId: source.generationId,
          expectedContentRevision: source.contentRevision,
          sourceText: source.sourceText,
          sourceFormat: source.sourceFormat,
          expectedSourceDigest: source.currentSourceDigest,
        },
        source.lifecycleGeneration,
      ),
    );
  }
  function confirmFreshness(target) {
    if (!aiFreshnessTarget(target)) {
      state.error = 'AI_FRESHNESS_UNAVAILABLE';
      return false;
    }
    if (
      !state.fresh ||
      !state.data?.capabilities.canConfirmFreshness ||
      state.data.activeJob ||
      state.editorRecovery
    )
      return false;
    return sendEditor(
      createBoardIntent(
        actor.actorId,
        boardId,
        AI_CONFIRM_FRESHNESS_OPERATION,
        {
          generationId: target.generationId,
          expectedContentRevision: target.contentRevision,
          expectedSourceDigest: target.currentSourceDigest,
          confirmed: true,
        },
        target.lifecycleGeneration,
      ),
    );
  }
  async function refreshFreshnessBinding(target) {
    if (
      !current() ||
      role() !== 'owner' ||
      state.busy ||
      state.editorRecovery ||
      state.recovery
    )
      return null;
    await read();
    if (!current() || !state.fresh) return null;
    const next = aiFreshnessTarget(state.data);
    if (!next) {
      state.error = 'AI_FRESHNESS_UNAVAILABLE';
      return null;
    }
    if (
      !target ||
      generationKey(target.generationId) !== generationKey(next.generationId) ||
      target.contentRevision !== next.contentRevision ||
      !sameLifecycle(target.lifecycleGeneration, next.lifecycleGeneration)
    ) {
      state.error = 'AI_RESULT_CHANGED';
      return null;
    }
    state.error = '';
    return next;
  }
  function revertResult(source) {
    if (
      !state.fresh ||
      !state.data?.capabilities.canRevertResult ||
      state.data.activeJob ||
      state.editorRecovery ||
      !validAiSource(source, boardId)
    )
      return false;
    return sendEditor(
      createBoardIntent(
        actor.actorId,
        boardId,
        AI_REVERT_OPERATION,
        {
          generationId: source.generationId,
          expectedContentRevision: source.contentRevision,
          confirmed: true,
        },
        source.lifecycleGeneration,
      ),
    );
  }
  const recoverEditor = () =>
    state.editorRecovery ? sendEditor(state.editorRecovery, true) : false;
  const retryEditor = () =>
    state.editorRecovery ? sendEditor(state.editorRecovery) : false;
  function discardEditorRecovery() {
    if (state.busy) return false;
    ++editSequence;
    state.editorRecovery = null;
    return true;
  }
  function foreground() {
    if (started && current() && visible()) read();
    else clearTimeout(timer);
  }
  function start() {
    if (!current()) return;
    if (started) return read();
    started = true;
    globalThis.window?.addEventListener('focus', foreground);
    globalThis.window?.addEventListener('online', foreground);
    globalThis.window?.addEventListener('offline', foreground);
    globalThis.document?.addEventListener('visibilitychange', foreground);
    read();
    if (state.recovery) recover();
  }
  function closeOverlay() {
    clearPreview();
    ++sequence;
    controller?.abort();
    ++recoverySequence;
    recoveryController?.abort();
    state.recoveryBusy = false;
    state.loading = false;
    schedule();
  }
  function dispose() {
    ++sourceSequence;
    ++editSequence;
    sourceController?.abort();
    state.source = null;
    state.editorRecovery = null;
    disposed = true;
    state.acceptedResultBinding = null;
    stopSession();
    ++sequence;
    clearPreview();
    controller?.abort();
    ++authority;
    ++recoverySequence;
    ++sendSequence;
    recoveryController?.abort();
    clearTimeout(timer);
    globalThis.window?.removeEventListener('focus', foreground);
    globalThis.window?.removeEventListener('online', foreground);
    globalThis.window?.removeEventListener('offline', foreground);
    globalThis.document?.removeEventListener('visibilitychange', foreground);
    state.data = null;
    state.preview = null;
    state.errorDetails = null;
    frozen = null;
    deletedGenerations.clear();
    state.expiredDeleteCommandId = null;
    state.busy = false;
    state.recoveryBusy = false;
  }
  return {
    state,
    get lifecycleGeneration() {
      return lifecycle.generation;
    },
    isCurrent: current,
    apply,
    read,
    prepare,
    confirm,
    cancel,
    deleteResult,
    readSource,
    editResult,
    confirmFreshness,
    refreshFreshnessBinding,
    revertResult,
    recoverEditor,
    retryEditor,
    discardEditorRecovery,
    recover,
    retry,
    newRequest,
    showCurrentResult,
    clearPreview,
    authorityChanged,
    start,
    closeOverlay,
    dispose,
  };
}
