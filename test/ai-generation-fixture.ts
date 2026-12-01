import type { r3Fixture } from './r3-fixture';

// Explicitly opt generation fixtures into the persisted-card prerequisite.
// The general board fixture and dedicated empty-board scenarios stay empty.
export async function nonemptyAiBoard(
  fixture: Pick<Awaited<ReturnType<typeof r3Fixture>>, 'board' | 'cards'>,
  ...args: Parameters<Awaited<ReturnType<typeof r3Fixture>>['board']>
) {
  const board = await fixture.board(...args);
  await fixture.cards.createCard(
    args[0],
    board.columns[0],
    'Generation fixture',
  );
  return board;
}
