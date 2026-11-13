import { reactive, ref, computed, watch, onBeforeUnmount } from 'vue';
import { io } from 'socket.io-client';
import { useRouter } from 'vue-router';
import { session, notify, report, logout } from './session';
import { t } from './i18n';
import { can as check } from './policy';
import { boardEvents, applyBoardEvent } from './board-state';

export function useBoard(boardId) {
  const router = useRouter();
  const state = reactive({
    board: {},
    columns: [],
    cards: [],
    comments: [],
    users: [],
    icebreakers: [],
    edits: [],
  });
  const status = ref('connecting'),
    ready = ref(false),
    busy = ref(false),
    failure = ref(null);
  const grabbed = reactive(new Set());
  const activeEdit = ref(null),
    savingEdit = ref(false);
  function isCardLocked(id) {
    const card = state.cards.find((card) => card.id === id);
    if (!card) return false;
    const root = card.parent || card.id;
    return state.edits.some((edit) => {
      const edited = state.cards.find((card) => card.id === edit.cardId);
      return edited && (edited.parent || edited.id) === root;
    });
  }
  function cancelEdit() {
    const edit = activeEdit.value;
    activeEdit.value = null;
    if (edit && socket?.connected)
      socket.emit('card:edit:cancel', {
        boardId,
        cardId: edit.cardId,
        editId: edit.editId,
      });
  }
  let socket, rejectPending;
  let requestEpoch = 0,
    activeRequest = null,
    disposed = false;
  const queuedRequests = [];
  function updateBusy() {
    busy.value = Boolean(
      (activeRequest && !activeRequest.background) ||
      queuedRequests.some((entry) => !entry.background),
    );
  }
  function cancelRequests(error) {
    requestEpoch++;
    const pending = activeRequest
      ? [activeRequest, ...queuedRequests]
      : [...queuedRequests];
    activeRequest = null;
    rejectPending = null;
    queuedRequests.length = 0;
    updateBusy();
    for (const entry of pending) entry.resolve(false);
    if (error && pending.length) report(error);
  }
  function cancelQueuedRequests() {
    const pending = queuedRequests.splice(0);
    updateBusy();
    for (const entry of pending) entry.resolve(false);
  }
  function finishRequest(entry, response, error) {
    if (activeRequest !== entry || entry.epoch !== requestEpoch) return;
    activeRequest = null;
    rejectPending = null;
    if (error) report(error);
    entry.resolve(error ? false : response);
    updateBusy();
    sendNextRequest();
  }
  function sendNextRequest() {
    if (disposed || activeRequest || !ready.value || !socket?.connected) return;
    const entry = queuedRequests.shift();
    if (!entry) return;
    activeRequest = entry;
    rejectPending = entry.run
      ? null
      : (error) => finishRequest(entry, false, error);
    updateBusy();
    if (entry.run) {
      Promise.resolve()
        .then(() => {
          if (activeRequest === entry && entry.epoch === requestEpoch)
            return entry.run();
        })
        .then(
          () => finishRequest(entry, true),
          (error) => finishRequest(entry, false, error),
        );
      return;
    }
    try {
      socket
        .timeout(10000)
        .emit(entry.event, { boardId, ...entry.data }, (error, response) => {
          if (activeRequest !== entry || entry.epoch !== requestEpoch) return;
          if (error) cancelRequests(new Error('NETWORK_ERROR'));
          else if (!response?.ok)
            finishRequest(
              entry,
              false,
              new Error(response?.message || 'ACCESS_DENIED'),
            );
          else finishRequest(entry, response);
        });
    } catch (error) {
      cancelRequests(error);
    }
  }
  const me = computed(() =>
    state.users.find((user) => user.id === session.user?.id),
  );
  const myRole = computed(() => me.value?.role || null);
  const usedLikes = computed(() =>
    state.cards.reduce(
      (count, card) => count + (card.likes?.includes(session.user?.id) ? 1 : 0),
      0,
    ),
  );
  const can = (action, subject) =>
    ready.value &&
    check(
      session.config?.policies,
      myRole.value,
      state.board.phase,
      session.user?.id,
      action,
      subject,
    );
  function connect() {
    if (socket || disposed) return;
    socket = io({ autoConnect: false, withCredentials: true });
    socket.on('connect', () => {
      status.value = 'connecting';
      ready.value = false;
      cancelRequests();
      socket.emit('board:join', boardId);
    });
    socket.on('disconnect', () => {
      status.value = 'offline';
      ready.value = false;
      grabbed.clear();
      state.edits = [];
      cancelRequests(new Error('NETWORK_ERROR'));
    });
    socket.on('connect_error', () => {
      status.value = 'offline';
    });
    socket.on('auth:logout', () => {
      ready.value = false;
      grabbed.clear();
      cancelEdit();
      cancelRequests(new Error('AUTH_UNAUTHORIZED'));
      logout();
    });
    socket.on('board:state', (snapshot) => {
      cancelQueuedRequests();
      cancelEdit();
      for (const key of [
        'board',
        'columns',
        'cards',
        'comments',
        'users',
        'icebreakers',
        'edits',
      ])
        state[key] = snapshot[key] || (key === 'board' ? {} : []);
      grabbed.clear();
      ready.value = true;
      status.value = 'connected';
      failure.value = null;
      document.title = `${state.board.name} · OhMyRetro`;
    });
    socket.on('exception', (error) => {
      const problem = new Error(error.message || 'ACCESS_DENIED');
      if (rejectPending) rejectPending(problem);
      else report(problem);
      if (!ready.value) failure.value = problem;
    });
    boardEvents.forEach((event) =>
      socket.on(event, (payload) => applyBoardEvent(state, event, payload)),
    );
    socket.on('event:card:grab', (id) => {
      grabbed.add(id);
      setTimeout(() => grabbed.delete(id), 10000);
    });
    socket.on('event:card:release', (id) => grabbed.delete(id));
    socket.on('state:board:phase', () => grabbed.clear());
    socket.on('event:card:move', ({ card }) => grabbed.delete(card.id));
    socket.on('event:card:group', ({ card }) => grabbed.delete(card.id));
    socket.on('event:board:delete', () => {
      notify(t('notifications.BOARD_DELETED'));
      router.replace('/myboards');
    });
    socket.connect();
  }
  function enqueueRequest(event, data = {}, run) {
    if (disposed || !ready.value || !socket?.connected)
      return Promise.resolve(false);
    // Likes use per-card pending state, but still share the same wire queue.
    const background = !run && event === 'card:like';
    if (!background && busy.value) return Promise.resolve(false);
    if (background) {
      const pending = [activeRequest, ...queuedRequests].find(
        (entry) => entry?.event === event && entry.data.cardId === data.cardId,
      );
      if (pending) return pending.promise;
    }
    let resolve;
    const promise = new Promise((done) => {
      resolve = done;
    });
    queuedRequests.push({
      event,
      data: { ...data },
      run,
      background,
      epoch: requestEpoch,
      promise,
      resolve,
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
  async function command(event, data = {}) {
    return Boolean(await request(event, data));
  }
  async function beginEdit(card) {
    if (activeEdit.value) return false;
    const response = await request('card:edit:start', { cardId: card.id });
    if (
      !response ||
      !ready.value ||
      !state.edits.some((edit) => edit.editId === response.edit.editId)
    )
      return false;
    activeEdit.value = {
      ...response.edit,
      text:
        state.cards.find((current) => current.id === card.id)?.text ||
        card.text,
    };
    return true;
  }
  async function saveEdit() {
    const edit = activeEdit.value;
    if (!edit || busy.value || savingEdit.value) return false;
    savingEdit.value = true;
    try {
      const saved = await command('card:edit:save', {
        cardId: edit.cardId,
        editId: edit.editId,
        text: edit.text,
      });
      if (saved && activeEdit.value?.editId === edit.editId)
        activeEdit.value = null;
      return saved;
    } finally {
      savingEdit.value = false;
    }
  }
  watch(
    () =>
      activeEdit.value &&
      (!ready.value ||
        !state.edits.some((edit) => edit.editId === activeEdit.value.editId) ||
        !can(
          'card:edit',
          state.cards.find((card) => card.id === activeEdit.value.cardId),
        )),
    (lost) => {
      if (lost) {
        cancelEdit();
        if (!savingEdit.value) notify(t('app.editInterrupted'), true);
      }
    },
  );
  watch(
    () => activeEdit.value?.editId,
    (id, _, onCleanup) => {
      if (!id) return;
      let waiting = false;
      const heartbeat = setInterval(() => {
        const edit = activeEdit.value;
        if (!edit || waiting || !ready.value || !socket?.connected) return;
        waiting = true;
        socket
          .timeout(5000)
          .emit(
            'card:edit:heartbeat',
            { boardId, cardId: edit.cardId, editId: id },
            (error, response) => {
              waiting = false;
              if (activeEdit.value?.editId === id && (error || !response?.ok)) {
                cancelEdit();
                notify(t('app.editInterrupted'), true);
              }
            },
          );
      }, 10000);
      onCleanup(() => clearInterval(heartbeat));
    },
  );
  function presence(event, cardId) {
    if (ready.value) socket?.emit(event, { boardId, cardId });
  }
  function retry() {
    failure.value = null;
    if (socket?.connected) socket.emit('board:join', boardId);
    else socket?.connect();
  }
  onBeforeUnmount(() => {
    disposed = true;
    cancelEdit();
    cancelRequests();
    socket?.removeAllListeners();
    socket?.disconnect();
  });
  return {
    state,
    status,
    ready,
    busy,
    failure,
    grabbed,
    activeEdit,
    savingEdit,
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
  };
}
