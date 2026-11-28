import { expect, it } from 'vitest';
import { cardEditDraft } from '../src/lib/card-edit-draft';
it('retains interrupted text across clients/reload without retaining a lease or leaking to another actor', () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  cardEditDraft('first', 'board', 'card', storage).write('Manual draft');
  expect(cardEditDraft('first', 'board', 'card', storage).read()).toBe(
    'Manual draft',
  );
  expect(cardEditDraft('second', 'board', 'card', storage).read()).toBe(null);
  expect(cardEditDraft('first', 'other-board', 'card', storage).read()).toBe(
    null,
  );
  expect([...values.values()]).toEqual(['Manual draft']);
  cardEditDraft('first', 'board', 'card', storage).clear();
  expect(values.size).toBe(0);
});
