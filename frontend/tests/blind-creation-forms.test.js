import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSSRApp, nextTick, ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
const harness = vi.hoisted(() => ({
  api: vi.fn(),
  mutate: vi.fn(),
  push: vi.fn(),
  report: vi.fn(),
}));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: harness.push }),
  onBeforeRouteLeave: vi.fn(),
}));
vi.mock('../src/lib/api', () => ({
  api: harness.api,
  createBoardApiScope: () =>
    Object.assign(harness.mutate, { dispose: vi.fn() }),
}));
vi.mock('../src/lib/session', () => ({
  session: { user: { id: 'actor', type: 'ldap' } },
  report: harness.report,
  captureSession: () => ({ actorId: 'actor' }),
  isSessionCurrent: () => true,
}));
vi.mock('../src/lib/board-creation', () => ({ rememberCreatedBoard: vi.fn() }));
vi.mock('../src/lib/retro-series', () => ({
  createSeriesResource: () => {
    const data = {
      series: { id: 'series', name: 'Existing series' },
      continuation: { canContinue: true, version: 1 },
      seed: {
        anonymous: true,
        hide_ideas: true,
        hide_votes: true,
        columns: [
          { name: 'Ideas', color: 'sand' },
          { name: 'Next', color: 'rose' },
        ],
      },
    };
    return {
      state: { data, loading: false, error: null },
      read: async () => data,
      dispose: vi.fn(),
    };
  },
}));
vi.mock('../src/lib/i18n', () => ({
  t: (key) =>
    key === 'pages.myboards.templates'
      ? {
          classic_scrum: {
            title: 'Classic',
            description: '',
            columns: ['Ideas', 'Next'],
          },
        }
      : {
          'app.visibility.creation': 'Слепой режим',
          'app.visibility.creationHint':
            'Визуальное скрытие без конфиденциальности',
        }[key] || key,
}));
vi.mock('../src/components/Modal.vue', () => ({
  default: {
    inheritAttrs: false,
    props: ['title'],
    emits: ['close'],
    setup:
      (_, { slots }) =>
      () =>
        slots.default?.(),
  },
}));
vi.mock('../src/components/BoardCapacity.vue', () => ({
  default: { render: () => null },
}));
vi.mock('../src/components/ChoiceDropdown.vue', () => ({
  default: { render: () => null },
}));
vi.mock('../src/components/Icon.vue', () => ({
  default: { render: () => null },
}));
import CreateBoard from '../src/components/CreateBoard.vue';
import ContinueRetro from '../src/components/ContinueRetro.vue';
import VisibilityOptions from '../src/components/VisibilityOptions.vue';
import VisibilityControls from '../src/components/VisibilityControls.vue';
import RetroCard from '../src/components/RetroCard.vue';
const instances = [];
async function form(component, props) {
  const app = createSSRApp(component, props);
  app.component('RouterLink', { render: () => null });
  let instance;
  app.mixin({
    created() {
      if (this.$options.__name === component.__name) instance = this.$;
    },
  });
  const html = await renderToString(app);
  instances.push(instance);
  // SSR does not run mounted hooks. Invoke the continuation's actual initial
  // read so its seed initialization participates in this form/payload test.
  await instance.setupState.refresh?.();
  await nextTick();
  return { html, setup: instance.setupState };
}
beforeEach(() => {
  harness.api.mockReset();
  harness.mutate.mockReset().mockResolvedValue({
    ok: true,
    status: 'applied',
    boardId: 'new-board',
    result: { refs: { boardId: 'new-board' } },
  });
  harness.push.mockReset().mockResolvedValue(undefined);
  harness.report.mockReset();
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});
afterEach(() => {
  for (const instance of instances.splice(0))
    for (const hook of instance.bum || []) hook();
  vi.unstubAllGlobals();
});
describe('one default-off Blind creation switch', () => {
  it.each(['normal', 'root', 'child'])(
    'anonymous %s cards never render names, avatars or identity tooltips',
    async (presentationMode) => {
      const card = {
        id: 'idea',
        text: 'An idea',
        author: 'foreign',
        isMine: false,
        likesCount: 0,
        likedByMe: false,
        comments: 1,
      };
      const board = {
        state: {
          board: { anonymous: true, phase: 'brainstorm' },
          cards: [card],
          comments: [
            {
              id: 'reply',
              card: 'idea',
              text: 'A reply',
              author: 'foreign',
              isMine: false,
            },
          ],
          users: [
            { id: 'foreign', name: 'Secret author', avatar: '/secret-avatar' },
          ],
          edits: [{ cardId: 'idea', editing: true, name: 'Secret editor' }],
          columns: [],
          actionItems: [],
        },
        activeEdit: ref(null),
        savingEdit: ref(false),
        editUsable: ref(false),
        ready: ref(true),
        busy: ref(false),
        visibilityEpoch: ref(0),
        grabbed: new Set(),
        drag: { state: {} },
        can: () => false,
        isCardLocked: () => true,
      };
      const html = await renderToString(
        createSSRApp(RetroCard, { card, board, presentationMode }),
      );
      expect(html).not.toMatch(
        /Secret author|Secret editor|secret-avatar|class="avatar|class="card-author"/,
      );
      expect(html).toContain('app.anonymity.author');
      if (presentationMode === 'normal')
        expect(html).toContain('app.anonymity.editing');
    },
  );
  it('uses all raw cards and votes for existing-board eligibility instead of the empty display projection', async () => {
    const board = {
      state: {
        board: { phase: 'created', hide_ideas: false, hide_votes: false },
        cards: [],
      },
      rawState: {
        cards: [
          {
            id: 'foreign-child',
            parent: 'foreign-parent',
            author: 'other',
            likes: ['other'],
          },
        ],
      },
      busy: { value: false },
      command: vi.fn(),
    };
    const html = await renderToString(
      createSSRApp(VisibilityControls, { board }),
    );
    const inputs = [...html.matchAll(/<input\b[^>]*>/g)].map(
      (match) => match[0],
    );
    expect(inputs).toHaveLength(2);
    expect(inputs.every((input) => /\sdisabled(?:\s|>|=)/.test(input))).toBe(
      true,
    );
    expect(board.command).not.toHaveBeenCalled();
  });
  it('keeps reveal switches enabled even when the full raw data contain foreign entities', async () => {
    const board = {
      state: {
        board: { phase: 'brainstorm', hide_ideas: true, hide_votes: true },
        cards: [],
      },
      rawState: {
        cards: [{ id: 'foreign', author: 'other', likes: ['other'] }],
      },
      busy: { value: false },
      command: vi.fn(),
    };
    const html = await renderToString(
      createSSRApp(VisibilityControls, { board }),
    );
    const inputs = [...html.matchAll(/<input\b[^>]*>/g)].map(
      (match) => match[0],
    );
    expect(inputs).toHaveLength(2);
    expect(inputs.every((input) => /\schecked(?:\s|>|=)/.test(input))).toBe(
      true,
    );
    expect(inputs.some((input) => /\sdisabled(?:\s|>|=)/.test(input))).toBe(
      false,
    );
  });
  it('renders a single native switch with an accessible label and checked state', async () => {
    const off = await renderToString(createSSRApp(VisibilityOptions));
    const on = await renderToString(
      createSSRApp(VisibilityOptions, { modelValue: true }),
    );
    expect(off.match(/role="switch"/g) || []).toHaveLength(1);
    expect(off).toContain('Слепой режим');
    expect(off).not.toMatch(/\schecked(?:\s|>|=)/);
    expect(on).toMatch(/\schecked(?:\s|>|=)/);
    expect(off).toContain('aria-describedby=');
  });
  it.each([
    ['CreateBoard', CreateBoard, { capacity: {} }],
    ['ContinueRetro', ContinueRetro, { boardId: 'previous-board' }],
  ])(
    '%s starts unchecked and submits both flags for default, on and off',
    async (name, component, props) => {
      const { html, setup } = await form(component, props);
      expect(html.match(/role="switch"/g) || []).toHaveLength(2);
      expect(setup.blindMode).toBe(false);
      expect(setup.anonymous).toBe(name === 'ContinueRetro');
      setup.name = 'New retrospective';
      for (const enabled of [false, true, false]) {
        setup.blindMode = enabled;
        setup.anonymous = enabled;
        await setup.create();
        const options = harness.mutate.mock.calls.at(-1)?.[1];
        expect(options).toBeDefined();
        const payload =
          name === 'ContinueRetro' ? options.body.board : options.body;
        expect(payload).toMatchObject({
          hide_ideas: enabled,
          hide_votes: enabled,
          anonymous: enabled,
        });
        if (name === 'ContinueRetro')
          expect(payload.columns).toEqual([
            { name: 'Ideas', color: 'sand' },
            { name: 'Next', color: 'rose' },
          ]);
      }
      expect(harness.mutate).toHaveBeenCalledTimes(3);
      expect(harness.report).not.toHaveBeenCalled();
    },
  );
});

it('renders the preserved child editor when a collapsed parent is newly visible, without opening unrelated or filtered groups', async () => {
  const parent = {
    id: 'parent',
    author: 'other',
    column: 'column',
    text: 'Revealed parent',
    likes: [],
  };
  const child = {
    id: 'child',
    parent: parent.id,
    author: 'actor',
    column: 'column',
    text: 'Saved child',
    likes: [],
  };
  const edit = {
    cardId: child.id,
    editId: 'same-lease',
    text: 'Unsaved exact draft',
  };
  for (const [active, visible, expected] of [
    [edit, true, true],
    [null, true, false],
    [edit, false, false],
  ]) {
    const board = {
      state: {
        board: { phase: 'brainstorm', hide_ideas: false },
        cards: visible ? [parent, child] : [parent],
        comments: [],
        edits: [],
        users: [],
        columns: [],
        actionItems: [],
      },
      rawState: { cards: [parent, child] },
      activeEdit: ref(active),
      savingEdit: ref(false),
      editUsable: ref(true),
      ready: ref(true),
      busy: ref(false),
      visibilityEpoch: ref(0),
      grabbed: new Set(),
      drag: { state: {} },
      can: () => false,
      isCardLocked: () => false,
    };
    const html = await renderToString(
      createSSRApp(RetroCard, { card: parent, board }),
    );
    expect(html.includes('class="card-edit-form"')).toBe(expected);
    expect(html.includes('Unsaved exact draft')).toBe(expected);
    expect(board.activeEdit.value).toEqual(active);
    expect(board.rawState.cards).toEqual([parent, child]);
  }
});
