import { BoardsGateway } from './boards.gateway';

describe('BoardsGateway authorization boundaries', () => {
  let gateway: BoardsGateway;
  let cards: any;
  let boards: any;
  let comments: any;
  let permission: any;
  let client: any;
  beforeEach(() => {
    cards = {
      assertColumnsOnBoard: jest.fn(),
      createCard: jest.fn(),
      getCardById: jest.fn(),
      moveCard: jest.fn(),
      moveChildren: jest.fn(),
    };
    boards = {
      roleGet: jest.fn(),
      roleSet: jest.fn(),
      getBoardById: jest.fn(),
    };
    comments = { getCommentById: jest.fn(), deleteComment: jest.fn() };
    permission = { assertCan: jest.fn() };
    client = {
      data: { user: { sub: 'actor', type: 'guest' } },
      emit: jest.fn(),
    };
    gateway = new BoardsGateway(
      boards,
      cards,
      comments,
      {} as any,
      { withBoardTransaction: async (_id, work) => work({client:undefined,board:undefined}) } as any,
      permission,
      {} as any,
    );
    gateway.server = {
      to: jest.fn().mockReturnValue({ emit: jest.fn() }),
    } as any;
  });
  it('does not create a card in a column belonging to a different board', async () => {
    cards.assertColumnsOnBoard.mockRejectedValue(new Error('ACCESS_DENIED'));
    await expect(
      gateway.handleNewCard(
        { boardId: 'own', columnId: 'foreign', text: 'hello' },
        client,
      ),
    ).rejects.toThrow('ACCESS_DENIED');
    expect(cards.createCard).not.toHaveBeenCalled();
  });
  it('does not move a foreign card before checking its actual board', async () => {
    cards.getCardById.mockRejectedValue(new Error('CARD_NOT_FOUND'));
    await expect(
      gateway.handleMoveCard(
        {
          boardId: 'own',
          fromColumn: 'foreign',
          toColumn: 'own',
          cardId: 'foreign',
          beforeCard: '',
        },
        client,
      ),
    ).rejects.toThrow('CARD_NOT_FOUND');
    expect(cards.moveCard).not.toHaveBeenCalled();
  });
  it('does not delete a foreign comment before checking the card board', async () => {
    cards.getCardById.mockRejectedValue(new Error('CARD_NOT_FOUND'));
    await expect(
      gateway.handleDeleteCardComment(
        { boardId: 'own', cardId: 'foreign', commentId: 'foreign' },
        client,
      ),
    ).rejects.toThrow('CARD_NOT_FOUND');
    expect(comments.deleteComment).not.toHaveBeenCalled();
  });
  it.each(['owner', 'moderator'])(
    'does not let a moderator assign %s',
    async (role) => {
      boards.roleGet
        .mockResolvedValueOnce('moderator')
        .mockResolvedValueOnce('participant');
      await expect(
        gateway.handleUserToggleModerator(
          { boardId: 'board', userId: 'other', role },
          client,
        ),
      ).rejects.toThrow('ROLE_SET_MODERATOR_DENIED');
      expect(boards.roleSet).not.toHaveBeenCalled();
    },
  );
  it('does not let a moderator promote themselves', async () => {
    boards.roleGet.mockResolvedValue('moderator');
    await expect(
      gateway.handleUserToggleModerator(
        { boardId: 'board', userId: 'actor', role: 'owner' },
        client,
      ),
    ).rejects.toThrow('ROLE_SET_MODERATOR_DENIED');
    expect(boards.roleSet).not.toHaveBeenCalled();
  });
  it('acknowledges successful creation after authorization', async () => {
    cards.createCard.mockResolvedValue({ id: 'created' });
    await expect(
      gateway.handleNewCard(
        { boardId: 'own', columnId: 'own', text: 'hello' },
        client,
      ),
    ).resolves.toEqual({ ok: true });
    expect(cards.assertColumnsOnBoard).toHaveBeenCalledWith('own', ['own'], undefined);
  });
});
