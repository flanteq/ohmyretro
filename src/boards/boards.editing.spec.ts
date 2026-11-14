import { unitSessions, testSettings, testRates } from '../../test/auth-fixture';
import type { FixtureSocket } from '../../test/test-types';
import { gatewayInternals, socketSpies } from '../../test/test-types';
import { stub } from '../../test/test-types';
import { unitBoardRepository, bindUnitSocket } from '../../test/r3-fixture';
import { installFixtureCommands, FixtureGateway } from '../../test/r1-fixture';
import { BoardsGateway } from './boards.gateway';
import { PermissionService } from '../permissions/permissions.service';
import { CARD_EDIT_TTL } from './card-edit-locks';

describe('Card editing authorization and structural locks', () => {
  let gateway: FixtureGateway;
  function makeCards() {
    return {
      getCardById: jest.fn<Promise<unknown>, unknown[]>().mockResolvedValue({
        id: 'card',
        author: 'user',
        column: 'a',
        text: 'Original',
      }),
      getCardFamilyIds: jest
        .fn<Promise<unknown>, unknown[]>()
        .mockResolvedValue(['card', 'child']),
      assertColumnsOnBoard: jest.fn<Promise<unknown>, unknown[]>(),
      editCard: jest
        .fn<Promise<unknown>, unknown[]>()
        .mockResolvedValue({ id: 'card', text: 'Saved' }),
      moveCard: jest.fn<Promise<unknown>, unknown[]>(),
      deleteCard: jest.fn<Promise<unknown>, unknown[]>(),
      regroupChildren: jest.fn<Promise<unknown>, unknown[]>(),
    };
  }
  let cards: ReturnType<typeof makeCards>;
  function makeClient() {
    return stub<FixtureSocket>({
      id: 'tab',
      connected: true,
      data: {
        user: { sub: 'user', name: 'User', avatarUrl: null, type: 'guest' },
      },
    });
  }
  let client: ReturnType<typeof makeClient>;
  let phase: import('./boards.policy').RetroPhase;
  let role: string;
  let permission: PermissionService;
  const data = { boardId: 'board', cardId: 'card' };
  beforeEach(() => {
    process.env.JWT_SECRET = 'r3-unit-only';
    jest.useFakeTimers();
    phase = 'brainstorm';
    role = 'participant';
    cards = makeCards();
    permission = new PermissionService(
      stub({
        getBoardById: () => Promise.resolve({ phase }),
        roleGet: () => Promise.resolve(role),
      }),
    );
    gateway = new BoardsGateway(
      stub({ roleGet: () => Promise.resolve(role) }),
      stub(cards),
      stub({}),
      stub({}),
      stub(
        unitBoardRepository(() => ({
          phase: typeof phase === 'undefined' ? 'brainstorm' : phase,
        })),
      ),
      stub(permission),
      stub({}),
      unitSessions(),
      testSettings(),
      testRates(),
    );
    gateway.server = stub({
      to: jest.fn().mockReturnValue({ emit: jest.fn() }),
    });
    client = makeClient();
    bindUnitSocket(gateway, client, 'board');
    gateway = installFixtureCommands(gateway);
  });
  afterEach(() => {
    gateway.onModuleDestroy();
    jest.useRealTimers();
  });
  async function begin() {
    const result = await gateway.handleEditStart(data, client);
    expect(result.ok).toBe(true);
    if (!result.ok || !result.edit)
      throw new Error('START did not grant an edit');
    return result.edit.editId;
  }
  it.each(['brainstorm', 'discussion'])(
    'allows authors to edit their own cards during %s',
    async (value) => {
      phase = value as typeof phase;
      const editId = await begin();
      await expect(
        gateway.handleEditSave({ ...data, editId, text: '  Saved  ' }, client),
      ).resolves.toMatchObject({ ok: true });
      expect(cards.editCard).toHaveBeenCalledWith(
        'board',
        'card',
        'Saved',
        expect.anything(),
      );
    },
  );
  it.each(['created', 'voting', 'closed'])(
    'does not permit editing during %s',
    async (value) => {
      phase = value as typeof phase;
      await expect(
        gateway.handleEditStart(data, client),
      ).resolves.toMatchObject({
        ok: false,
        message: 'ACTION_NOT_ALLOWED_IN_PHASE',
      });
    },
  );
  it('denies foreign cards to participants and all cards to readonly users', async () => {
    cards.getCardById.mockResolvedValue({ author: 'other' });
    await expect(gateway.handleEditStart(data, client)).resolves.toMatchObject({
      ok: false,
      message: 'CARD_EDIT_FORBIDDEN',
    });
    role = 'readonly';
    cards.getCardById.mockResolvedValue({ author: 'user' });
    await expect(gateway.handleEditStart(data, client)).resolves.toMatchObject({
      ok: false,
      message: 'CARD_EDIT_FORBIDDEN',
    });
  });
  it.each(['owner', 'moderator'])(
    'allows %s to edit foreign cards',
    async (value) => {
      role = value;
      cards.getCardById.mockResolvedValue({ author: 'other' });
      await begin();
    },
  );
  it('requires the exact tab and lease id when saving or cancelling', async () => {
    const editId = await begin();
    const another = stub<FixtureSocket>({ ...client, id: 'other-tab' });
    gatewayInternals(gateway).socketToUser.set(another.id, 'board:user');
    await expect(
      gateway.handleEditSave({ ...data, editId, text: 'Stolen' }, another),
    ).resolves.toMatchObject({ ok: false, message: 'CARD_EDIT_EXPIRED' });
    await gateway.handleEditCancel({ ...data, editId }, another);
    await expect(
      gateway.handleEditSave({ ...data, editId, text: 'Saved' }, client),
    ).resolves.toMatchObject({ ok: true });
    expect(cards.editCard).toHaveBeenCalledTimes(1);
  });
  it('blocks movement, grouping and deleting the stack of an edited child on the server', async () => {
    await begin();
    const movement = {
      boardId: 'board',
      cardId: 'child',
      fromColumn: 'a',
      toColumn: 'b',
      beforeCard: '',
    };
    await expect(gateway.handleMoveCard(movement, client)).rejects.toThrow(
      'CARD_EDIT_LOCKED',
    );
    role = 'owner';
    await expect(
      gateway.handleDeleteCard({ ...data, cardId: 'child' }, client),
    ).rejects.toThrow('CARD_EDIT_LOCKED');
    cards.getCardById.mockImplementation((_: string, id: string) =>
      Promise.resolve({
        id,
        column: id === 'target' ? 'b' : 'a',
        author: 'user',
      }),
    );
    await expect(
      gateway.handleGroupCard({ ...movement, toCard: 'target' }, client),
    ).rejects.toThrow('CARD_EDIT_LOCKED');
    expect(cards.moveCard).not.toHaveBeenCalled();
    expect(cards.deleteCard).not.toHaveBeenCalled();
    expect(cards.regroupChildren).not.toHaveBeenCalled();
  });
  it('rejects empty/oversized text without changing the stored text', async () => {
    const editId = await begin();
    for (const text of [' ', 'x'.repeat(8001)])
      expect(
        (await gateway.handleEditSave({ ...data, editId, text }, client)).ok,
      ).toBe(false);
    expect(cards.editCard).not.toHaveBeenCalled();
  });
  it('releases immediately on disconnect and rejects stale saves after reconnect', async () => {
    const editId = await begin();
    client.connected = false;
    gateway.handleDisconnect(client);
    client.connected = true;
    bindUnitSocket(gateway, client, 'board');
    expect(
      (await gateway.handleEditSave({ ...data, editId, text: 'Stale' }, client))
        .ok,
    ).toBe(false);
    await begin();
    expect(cards.editCard).not.toHaveBeenCalled();
  });
  it('rejects late saves after lease expiry and cancellation', async () => {
    const editId = await begin();
    jest.advanceTimersByTime(CARD_EDIT_TTL);
    expect(
      (await gateway.handleEditSave({ ...data, editId, text: 'Stale' }, client))
        .ok,
    ).toBe(false);
    const freshId = await begin();
    await gateway.handleEditCancel({ ...data, editId: freshId }, client);
    expect(
      (
        await gateway.handleEditSave(
          { ...data, editId: freshId, text: 'Stale' },
          client,
        )
      ).ok,
    ).toBe(false);
    expect(cards.editCard).not.toHaveBeenCalled();
  });
  it.each(['disconnect', 'phase'])(
    'cannot grant a pending editor after a concurrent %s',
    async (reason) => {
      let proceed: () => void;
      cards.getCardById.mockImplementationOnce(
        () =>
          new Promise<{ author: string }>((resolve) => {
            proceed = () => resolve({ author: 'user' });
          }),
      );
      const pending = gateway.handleEditStart(data, client);
      for (let tick = 0; tick < 50 && !proceed!; tick++)
        await Promise.resolve();
      expect(proceed!).toBeDefined();
      if (reason === 'disconnect') client.connected = false;
      else
        await gateway.notifyBoardPhase(stub({ id: 'board', phase: 'voting' }));
      proceed!();
      expect((await pending).ok).toBe(false);
      expect(gatewayInternals(gateway).cardEdits.snapshot('board')).toEqual([]);
    },
  );
  it('does not apply a queued movement after its socket disconnects', async () => {
    let complete: (ids: string[]) => void;
    cards.getCardFamilyIds.mockImplementationOnce(
      () =>
        new Promise<string[]>((resolve) => {
          complete = resolve;
        }),
    );
    const moving = gateway.handleMoveCard(
      { ...data, fromColumn: 'a', toColumn: 'b', beforeCard: '' },
      client,
    );
    for (
      let tick = 0;
      tick < 12 && !cards.getCardFamilyIds.mock.calls.length;
      tick++
    )
      await Promise.resolve();
    expect(cards.getCardFamilyIds).toHaveBeenCalled();
    client.connected = false;
    complete!(['card']);
    await expect(moving).rejects.toThrow('AUTH_UNAUTHORIZED');
    expect(cards.moveCard).not.toHaveBeenCalled();
  });

  it('delivers a joining snapshot before allowing a concurrent editor to acquire its lease', async () => {
    let complete: (state: unknown) => void;
    const state = jest.fn(
      () =>
        new Promise<unknown>((resolve) => {
          complete = resolve;
        }),
    );
    gatewayInternals(gateway).boardsService = stub({
      getBoardById: () => Promise.resolve({}),
      roleGet: () => Promise.resolve('participant'),
      getBoardState: state,
      getUsersByBoard: () => Promise.resolve([]),
      getUserLikesCount: () => Promise.resolve(0),
    });
    gatewayInternals(gateway).boardsRepo = stub({
      ...gatewayInternals(gateway).boardsRepo,
      getBoardRoles: () => Promise.resolve([]),
    });
    gatewayInternals(gateway).icebreakerService = stub({
      getOrCreate: () => Promise.resolve([]),
    });
    client.join = jest.fn();
    client.to = () => stub(gateway.server.to('board'));
    client.emit = jest.fn();
    gatewayInternals(gateway).assertRequest = () => {};
    const editor = stub<FixtureSocket>({
      ...client,
      id: 'other-editor',
      data: { ...client.data },
    });
    bindUnitSocket(gateway, editor, 'board');
    const joining = gateway.handleJoinBoard(
      { boardId: 'board', joinRequestId: 'joining', requestId: 'snapshot' },
      client,
    );
    for (let tick = 0; tick < 60 && !state.mock.calls.length; tick++)
      await Promise.resolve();
    expect(state).toHaveBeenCalled();
    const editing = gateway.handleEditStart(data, editor);
    await Promise.resolve();
    expect(cards.getCardById).not.toHaveBeenCalled();
    complete!({
      board: { phase: 'brainstorm' },
      cards: [{ id: 'card', text: 'Original' }],
    });
    await joining;
    expect(socketSpies(client).emit).toHaveBeenCalledWith(
      'board:state',
      expect.objectContaining({ edits: [] }),
    );
    expect((await editing).ok).toBe(true);
  });
});
