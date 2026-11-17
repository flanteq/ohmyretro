import { unitSessions, testSettings, testRates } from '../../test/auth-fixture';
import type { FixtureSocket } from '../../test/test-types';
import { stub } from '../../test/test-types';
import { unitBoardRepository, bindUnitSocket } from '../../test/r3-fixture';
import { installFixtureCommands, FixtureGateway } from '../../test/r1-fixture';
import { BoardsGateway } from './boards.gateway';

const FIXTURE_IDS = {
  own: '00000000-0000-4000-8000-000000000001',
  foreign: '00000000-0000-4000-8000-000000000002',
  actor: '00000000-0000-4000-8000-000000000003',
  other: '00000000-0000-4000-8000-000000000004',
} as const;

describe('BoardsGateway authorization boundaries', () => {
  let gateway: FixtureGateway;
  function makeCards() {
    return {
      assertColumnsOnBoard: jest.fn<Promise<unknown>, unknown[]>(),
      createCard: jest.fn<Promise<unknown>, unknown[]>(),
      getCardById: jest.fn<Promise<unknown>, unknown[]>(),
      moveCard: jest.fn<Promise<unknown>, unknown[]>(),
      moveChildren: jest.fn<Promise<unknown>, unknown[]>(),
    };
  }
  let cards: ReturnType<typeof makeCards>;
  function makeBoards() {
    return {
      roleGet: jest
        .fn<Promise<unknown>, unknown[]>()
        .mockResolvedValue('participant'),
      roleSet: jest.fn<Promise<unknown>, unknown[]>(),
      getBoardById: jest.fn<Promise<unknown>, unknown[]>(),
    };
  }
  let boards: ReturnType<typeof makeBoards>;
  let comments: {
    getCommentById: jest.Mock<Promise<unknown>, unknown[]>;
    deleteComment: jest.Mock<Promise<unknown>, unknown[]>;
  };
  let permission: { assertCan: jest.Mock<Promise<void>, unknown[]> };
  function makeClient() {
    return stub<FixtureSocket>({
      data: {
        user: {
          sub: FIXTURE_IDS.actor,
          name: 'Actor',
          avatarUrl: null,
          type: 'guest',
        },
      },
      emit: jest.fn<Promise<unknown>, unknown[]>(),
    });
  }
  let client: ReturnType<typeof makeClient>;
  beforeEach(() => {
    process.env.JWT_SECRET = 'r3-unit-only';
    cards = makeCards();
    boards = makeBoards();
    comments = {
      getCommentById: jest.fn<Promise<unknown>, unknown[]>(),
      deleteComment: jest.fn<Promise<unknown>, unknown[]>(),
    };
    permission = { assertCan: jest.fn<Promise<void>, unknown[]>() };
    client = makeClient();
    gateway = new BoardsGateway(
      stub(boards),
      stub(cards),
      stub(comments),
      stub({}),
      stub(unitBoardRepository(() => ({ phase: 'brainstorm' }))),
      stub(permission),
      stub({}),
      unitSessions(),
      testSettings(),
      testRates(),
    );
    gateway.server = stub({
      to: jest.fn().mockReturnValue({ emit: jest.fn() }),
    });
    bindUnitSocket(gateway, client, FIXTURE_IDS.own);
    gateway = installFixtureCommands(gateway);
  });
  it('does not create a card in a column belonging to a different board', async () => {
    cards.assertColumnsOnBoard.mockRejectedValue(new Error('ACCESS_DENIED'));
    await expect(
      gateway.handleNewCard(
        {
          boardId: FIXTURE_IDS.own,
          columnId: FIXTURE_IDS.foreign,
          text: 'hello',
        },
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
          boardId: FIXTURE_IDS.own,
          fromColumn: FIXTURE_IDS.foreign,
          toColumn: FIXTURE_IDS.own,
          cardId: FIXTURE_IDS.foreign,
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
        {
          boardId: FIXTURE_IDS.own,
          cardId: FIXTURE_IDS.foreign,
          commentId: FIXTURE_IDS.foreign,
        },
        client,
      ),
    ).rejects.toThrow('CARD_NOT_FOUND');
    expect(comments.deleteComment).not.toHaveBeenCalled();
  });
  it.each(['owner', 'moderator'] as const)(
    'does not let a moderator assign %s',
    async (role) => {
      boards.roleGet.mockImplementation((_board, id) =>
        Promise.resolve(id === FIXTURE_IDS.actor ? 'moderator' : 'participant'),
      );
      await expect(
        gateway.handleUserToggleModerator(
          { boardId: FIXTURE_IDS.own, userId: FIXTURE_IDS.other, role },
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
        { boardId: FIXTURE_IDS.own, userId: FIXTURE_IDS.actor, role: 'owner' },
        client,
      ),
    ).rejects.toThrow('ROLE_SET_MODERATOR_DENIED');
    expect(boards.roleSet).not.toHaveBeenCalled();
  });
  it('acknowledges successful creation after authorization', async () => {
    cards.createCard.mockResolvedValue({ id: 'created' });
    await expect(
      gateway.handleNewCard(
        { boardId: FIXTURE_IDS.own, columnId: FIXTURE_IDS.own, text: 'hello' },
        client,
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(cards.assertColumnsOnBoard).toHaveBeenCalledWith(
      FIXTURE_IDS.own,
      [FIXTURE_IDS.own],
      expect.anything(),
    );
  });
});
