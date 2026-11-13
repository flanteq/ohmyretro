import { BoardsGateway } from './boards.gateway';
import { PermissionService } from '../permissions/permissions.service';
import { CARD_EDIT_TTL } from './card-edit-locks';

describe('Card editing authorization and structural locks', () => {
  let gateway: BoardsGateway;
  let cards: any;
  let client: any;
  let phase: string;
  let role: string;
  let permission: PermissionService;
  const data = { boardId: 'board', cardId: 'card' };
  beforeEach(() => {
    jest.useFakeTimers();
    phase = 'brainstorm';
    role = 'participant';
    cards = {
      getCardById: jest.fn().mockResolvedValue({
        id: 'card',
        author: 'user',
        column: 'a',
        text: 'Original',
      }),
      getCardFamilyIds: jest.fn().mockResolvedValue(['card', 'child']),
      assertColumnsOnBoard: jest.fn(),
      editCard: jest.fn().mockResolvedValue({ id: 'card', text: 'Saved' }),
      moveCard: jest.fn(),
      deleteCard: jest.fn(),
      regroupChildren: jest.fn(),
    };
    permission = new PermissionService({
      getBoardById: async () => ({ phase }),
      roleGet: async () => role,
    } as any);
    gateway = new BoardsGateway(
      {} as any,
      cards,
      {} as any,
      {} as any,
      { withBoardTransaction: async (_id, work) => work({client:undefined,board:undefined}) } as any,
      permission,
      {} as any,
    );
    gateway.server = {
      to: jest.fn().mockReturnValue({ emit: jest.fn() }),
    } as any;
    client = {
      id: 'tab',
      connected: true,
      data: { user: { sub: 'user', name: 'User', type: 'guest' } },
    };
    (gateway as any).socketToUser.set('tab', 'board:user');
  });
  afterEach(() => {
    gateway.onModuleDestroy();
    jest.useRealTimers();
  });
  async function begin() {
    const result = await gateway.handleEditStart(data, client);
    expect(result.ok).toBe(true);
    return (result as any).edit.editId;
  }
  it.each(['brainstorm', 'discussion'])(
    'allows authors to edit their own cards during %s',
    async (value) => {
      phase = value;
      const editId = await begin();
      await expect(
        gateway.handleEditSave({ ...data, editId, text: '  Saved  ' }, client),
      ).resolves.toEqual({ ok: true });
      expect(cards.editCard).toHaveBeenCalledWith('board', 'card', 'Saved', undefined);
    },
  );
  it.each(['created', 'voting', 'closed'])(
    'does not permit editing during %s',
    async (value) => {
      phase = value;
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
    const another = { ...client, id: 'other-tab' };
    (gateway as any).socketToUser.set(another.id, 'board:user');
    await expect(
      gateway.handleEditSave({ ...data, editId, text: 'Stolen' }, another),
    ).resolves.toMatchObject({ ok: false, message: 'CARD_EDIT_EXPIRED' });
    gateway.handleEditCancel({ ...data, editId }, another);
    await expect(
      gateway.handleEditSave({ ...data, editId, text: 'Saved' }, client),
    ).resolves.toEqual({ ok: true });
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
    cards.getCardById.mockImplementation(async (_: string, id: string) => ({
      id,
      column: id === 'target' ? 'b' : 'a',
      author: 'user',
    }));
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
    (gateway as any).socketToUser.set(client.id, 'board:user');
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
    gateway.handleEditCancel({ ...data, editId: freshId }, client);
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
          new Promise((resolve) => {
            proceed = () => resolve({ author: 'user' });
          }),
      );
      const pending = gateway.handleEditStart(data, client);
      await Promise.resolve();
      if (reason === 'disconnect') client.connected = false;
      else await gateway.notifyBoardPhase({ id: 'board', phase: 'voting' });
      proceed!();
      expect((await pending).ok).toBe(false);
      expect((gateway as any).cardEdits.snapshot('board')).toEqual([]);
    },
  );
  it('does not apply a queued movement after its socket disconnects', async () => {
    let complete: (ids: string[]) => void;
    cards.getCardFamilyIds.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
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
    let complete: (state: any) => void;
    const state = jest.fn(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    (gateway as any).boardsService = {
      getBoardById: async () => ({}),
      roleGet: async () => 'participant',
      getBoardState: state,
      getUsersByBoard: async () => [],
      getUserLikesCount: async () => 0,
    };
    (gateway as any).boardsRepo = { ...(gateway as any).boardsRepo, getBoardRoles: async () => [] };
    (gateway as any).icebreakerService = { getOrCreate: async () => [] };
    client.join = jest.fn();
    client.to = () => gateway.server.to('board');
    client.emit = jest.fn();
    const joining = gateway.handleJoinBoard('board', client);
    for (let tick = 0; tick < 12 && !state.mock.calls.length; tick++)
      await Promise.resolve();
    expect(state).toHaveBeenCalled();
    const editing = gateway.handleEditStart(data, client);
    await Promise.resolve();
    expect(cards.getCardById).not.toHaveBeenCalled();
    complete!({ cards: [{ id: 'card', text: 'Original' }] });
    await joining;
    expect(client.emit).toHaveBeenCalledWith(
      'board:state',
      expect.objectContaining({ edits: [] }),
    );
    expect((await editing).ok).toBe(true);
  });
});
