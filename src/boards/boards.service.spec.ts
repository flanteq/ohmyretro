import { BoardsService } from './boards.service';

describe('BoardsService', () => {
  let repo: any;
  let service: BoardsService;
  beforeEach(() => {
    repo = {
      getBoardById: jest.fn(),
      roleGet: jest.fn(),
      changePhase: jest.fn(),
    };
    service = new BoardsService(
      repo,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
  });
  it('does not expose a password hash in a board view', async () => {
    repo.getBoardById.mockResolvedValue({
      id: 'board',
      name: 'Retro',
      password_hash: 'private',
    });
    const board = await service.getBoardById('board');
    expect(board.board_type).toBe('protected');
    expect(board).not.toHaveProperty('password_hash');
  });
  it('does not grant a default participant role on a protected board', async () => {
    repo.getBoardById.mockResolvedValue({
      id: 'board',
      password_hash: 'private',
    });
    repo.roleGet.mockResolvedValue(undefined);
    expect(await service.roleGet('board', 'stranger')).toBeNull();
  });
  it('does not reopen a closed board through a normal phase change', async () => {
    repo.getBoardById.mockResolvedValue({
      id: 'board',
      phase: 'closed',
      password_hash: null,
    });
    await expect(service.changePhase('board', 'brainstorm')).rejects.toThrow(
      'PHASE_BOARD_CLOSED',
    );
    expect(repo.changePhase).not.toHaveBeenCalled();
  });
  it('applies a manual transition only to the phase that was validated', async () => {
    repo.getBoardById.mockResolvedValue({ id: 'board', phase: 'discussion' });
    repo.changePhase.mockRejectedValue(new Error('PHASE_INVALID_TRANSITION'));
    await expect(service.changePhase('board', 'brainstorm')).rejects.toThrow(
      'PHASE_INVALID_TRANSITION',
    );
    expect(repo.changePhase).toHaveBeenCalledWith(
      'board',
      'brainstorm',
      'discussion',
    );
  });
});
