import { aiFixture, aiActor, aiBoard } from './r16-ai-summary-fixture';
import { parseSocketPacket } from './r3-helpers';

const target = '66666666-6666-4666-8666-666666666666';
const base = Date.parse('2026-11-29T12:00:00Z');
const emptyPresentation = () => ({
  version: 0,
  sessionId: null,
  targetCardId: null,
  leaderLostDeadline: null,
  targetGeneration: null,
  visitedRootCardIds: [],
});

// Same synthetic auth/config fixture as other compiled UI tests; all timer and
// presentation snapshots/deltas stay local. No database or timer commands.
export async function timerFixture(page, options) {
  const mock = await aiFixture(page, { ...options, phase: 'discussion' });
  let timer = [],
    elapsed = 0,
    presentation = emptyPresentation();
  let revision = 0,
    binding,
    engine;
  let autoTransition = options.autoTransition,
    phase = options.phase || 'discussion',
    role = options.role;
  let pendingSetting;
  const connections = new Map(),
    commands = [];
  let advancingClock = false;
  const heldClockPosts = [],
    pendingClockPosts = new Set(),
    clockReceipts = new Map();
  if (options.gateClockDelivery) {
    await page.exposeBinding('__timerFixtureClockReceipt', (_, ack) => {
      clockReceipts.get(String(ack))?.();
      clockReceipts.delete(String(ack));
    });
    await page.addInitScript(() => {
      const open = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        if (new URL(url, location.href).pathname.includes('/socket.io/'))
          this.addEventListener('loadend', () => {
            if (
              this.status !== 200 ||
              (this.responseType && this.responseType !== 'text')
            )
              return;
            for (const packet of this.responseText.split('\x1e')) {
              const ack = /^43(\d+)\[/.exec(packet);
              if (ack) window.__timerFixtureClockReceipt(ack[1]);
            }
          });
        return open.call(this, method, url, ...rest);
      };
    });
  }
  async function drainClockPosts() {
    while (pendingClockPosts.size)
      await Promise.all([...pendingClockPosts].map((post) => post.done));
  }
  function send(packet, connection = engine) {
    connection.packets.push(packet);
    connection.waiting.splice(0).forEach((resolve) => resolve());
  }
  const board = () => ({
    id: aiBoard,
    name: 'Synthetic timer board',
    phase,
    ...(typeof autoTransition === 'boolean'
      ? { timer_auto_transition: autoTransition }
      : {}),
    timers: timer,
    isGuest: false,
    anonymous: false,
    hide_ideas: false,
    hide_votes: false,
    max_likes: 5,
    actionItemCapabilities: { canCreate: true },
  });
  const snapshot = (payload, serverTime = base + elapsed) => ({
    ...payload,
    boardProtocol: 'anonymous-v3',
    boardId: aiBoard,
    epoch: 'timer-ui-epoch',
    subscriptionId: 'timer-ui-subscription',
    revision,
    board: board(),
    columns: [
      { id: 'ideas', name: 'Ideas', style: 'mint' },
      { id: 'next', name: 'Next', style: 'coral' },
    ],
    cards: [
      {
        id: target,
        column: 'ideas',
        author: aiActor,
        text: 'Synthetic timer card',
        parent: null,
        likes: [],
        created_at: new Date(base).toISOString(),
      },
    ],
    comments: [],
    users: [
      {
        id: aiActor,
        name: 'Timer participant',
        role,
        status: 'online',
      },
    ],
    icebreakers: [],
    edits: [],
    ownEdit: null,
    actionItems: [],
    presentation,
    presentationHands: {
      sessionId: presentation.sessionId,
      version: 0,
      entries: [],
      ownHand: presentation.sessionId
        ? { raised: false, revision: null }
        : null,
    },
    today: '2026-11-29',
    timeZone: 'UTC',
    serverTime,
  });
  function event(change) {
    revision++;
    send(
      '42' +
        JSON.stringify([
          'board:event',
          {
            boardId: aiBoard,
            epoch: 'timer-ui-epoch',
            subscriptionId: 'timer-ui-subscription',
            revision,
            joinRequestId: binding,
            changes: [change],
          },
        ]),
    );
  }
  await page.route('**/socket.io/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    let body = 'ok';
    let clockPost;
    if (request.method() === 'POST') {
      const connection = connections.get(url.searchParams.get('sid'));
      const packets = (request.postData() || '').split('\x1e');
      if (
        options.gateClockDelivery &&
        packets.some((raw) => {
          const packet = parseSocketPacket(raw);
          return packet?.ack && packet.event !== 'timer:auto-transition:set';
        })
      ) {
        let finish;
        clockPost = {
          done: new Promise((resolve) => (finish = resolve)),
          finish: () => finish(),
          receipts: [],
        };
        pendingClockPosts.add(clockPost);
        if (advancingClock)
          await new Promise((resolve) => heldClockPosts.push(resolve));
      }
      const serverTime = options.clockFollowsPage
        ? await page.evaluate(() => Date.now())
        : base + elapsed;
      for (const raw of packets) {
        if (raw.startsWith('40'))
          send('40' + JSON.stringify({ sid: 'timer-ui-socket' }), connection);
        const packet = parseSocketPacket(raw);
        if (!packet?.event) continue;
        commands.push(packet);
        if (packet.event === 'timer:auto-transition:set') {
          pendingSetting = { packet, connection };
          continue;
        }
        if (packet.ack) {
          if (clockPost)
            clockPost.receipts.push(
              new Promise((resolve) =>
                clockReceipts.set(String(packet.ack), resolve),
              ),
            );
          send(
            `43${packet.ack}${JSON.stringify([{ ok: true, ...packet.payload, epoch: 'timer-ui-epoch', revision, serverTime }])}`,
            connection,
          );
        }
        if (['board:join', 'board:sync'].includes(packet.event)) {
          binding = packet.payload.joinRequestId;
          send(
            '42' +
              JSON.stringify([
                'board:state',
                snapshot(packet.payload, serverTime),
              ]),
            connection,
          );
        }
      }
    } else if (!url.searchParams.has('sid')) {
      const sid = `timer-engine-${connections.size + 1}`;
      engine = { packets: [], waiting: [] };
      connections.set(sid, engine);
      body =
        '0' +
        JSON.stringify({
          sid,
          upgrades: [],
          pingInterval: 600_000,
          pingTimeout: 600_000,
        });
    } else {
      const connection = connections.get(url.searchParams.get('sid'));
      if (!connection.packets.length)
        await new Promise((resolve) => connection.waiting.push(resolve));
      body = connection.packets.splice(0).join('\x1e');
    }
    await route.fulfill({ status: 200, contentType: 'text/plain', body });
    if (clockPost) {
      await Promise.all(clockPost.receipts);
      clockPost.finish();
      pendingClockPosts.delete(clockPost);
    }
  });
  return {
    mock,
    commands,
    async runClockFor(milliseconds) {
      if (!options.gateClockDelivery)
        throw Error('TIMER_CLOCK_DELIVERY_GATE_REQUIRED');
      await drainClockPosts();
      let remaining = milliseconds;
      while (remaining > 0) {
        const step = Math.min(1000, remaining);
        while (pendingClockPosts.size) await drainClockPosts();
        advancingClock = true;
        try {
          await page.clock.runFor(step);
        } finally {
          advancingClock = false;
          heldClockPosts.splice(0).forEach((resolve) => resolve());
        }
        await drainClockPosts();
        remaining -= step;
      }
    },
    setTimer(value) {
      timer = value;
      event({ event: 'state:timer', payload: timer });
    },
    setElapsed(value) {
      elapsed = value;
    },
    disconnect() {
      send('41');
    },
    setting(value) {
      autoTransition = value;
      event({
        event: 'state:board:timer-settings',
        payload: {
          id: aiBoard,
          timer_auto_transition: value,
        },
      });
    },
    finishSetting(code) {
      const { packet, connection } = pendingSetting;
      if (!code) this.setting(packet.payload.enabled);
      send(
        `43${packet.ack}${JSON.stringify([
          {
            ...packet.payload,
            ok: !code,
            status: code ? 'rejected' : 'applied',
            ...(code ? { code, message: code } : {}),
            epoch: 'timer-ui-epoch',
            revision,
            serverTime: base + elapsed,
          },
        ])}`,
        connection,
      );
      pendingSetting = null;
    },
    setRole(value) {
      role = value;
      event({ event: 'event:role:set', payload: { client: aiActor, role } });
    },
    setPhase(value) {
      phase = value;
      event({ event: 'state:board:phase', payload: { phase } });
    },
    present(value) {
      presentation = value
        ? {
            version: presentation.version + 1,
            sessionId: '33333333-3333-4333-8333-333333333333',
            targetCardId: target,
            leaderLostDeadline: null,
            targetGeneration: 1,
            visitedRootCardIds: [target],
          }
        : { ...emptyPresentation(), version: presentation.version + 1 };
      event({ event: 'state:presentation', payload: presentation });
    },
  };
}
