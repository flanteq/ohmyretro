import {
  boardCreate,
  boardSemantic,
  boardShape,
  InputError,
  object,
  page,
  password,
  text,
} from './runtime-validation';
import { randomUUID } from 'node:crypto';
describe('R5 shared input boundaries', () => {
  it.each([null, undefined, [], 1, 'x', true])(
    'rejects nonobjects %p',
    (value) => expect(() => object(value)).toThrow(InputError),
  );
  it.each([-1, 0, 241, 1.5, '1', null, undefined, Infinity])(
    'rejects timer %p',
    (minutes) =>
      expect(() => boardSemantic('timer:start', { minutes })).toThrow(
        'TIMER_INVALID_DURATION',
      ),
  );
  it.each([1, 240])('accepts timer %p', (minutes) =>
    expect(() => boardSemantic('timer:start', { minutes })).not.toThrow(),
  );
  it.each([-1, 1001, 0.5, '0', null, undefined])(
    'requires explicit numeric vote budget %p',
    (limit) =>
      expect(() => boardSemantic('likes:limit', { limit })).toThrow(
        'LIKES_INVALID_LIMIT',
      ),
  );
  it.each([0, 1000])('accepts vote budget %p', (limit) =>
    expect(() => boardSemantic('likes:limit', { limit })).not.toThrow(),
  );
  it('uses raw UTF16 text max then trim nonempty, including Cyrillic and emoji', () => {
    boardSemantic('card:create', { text: 'я'.repeat(8000) });
    boardSemantic('card:edit:save', { text: '😀'.repeat(4000) });
    expect(() =>
      boardSemantic('card:create', { text: ' ' + 'я'.repeat(8000) }),
    ).toThrow('CARD_TEXT_TOO_LONG');
    expect(() =>
      boardSemantic('comment:create', { text: 'я'.repeat(4001) }),
    ).toThrow('COMMENT_TEXT_TOO_LONG');
    expect(() => boardSemantic('comment:create', { text: ' \n ' })).toThrow(
      'COMMENT_EMPTY_TEXT',
    );
    expect(() => text('a\0b', 'text', 8000)).toThrow(InputError);
  });
  it('checks new raw password bytes, retains legacy raw semantics', () => {
    password('я'.repeat(36), true);
    expect(() => password('я'.repeat(36) + 'x', true)).toThrow(
      'BOARD_PASSWORD_TOO_LONG',
    );
    password(' meaningful ', true);
    expect(() => password('  ', true)).toThrow(InputError);
    expect(() => password('a\0b', true)).toThrow(InputError);
    for (const value of ['x'.repeat(4097), 'a\0b', '  ', ''])
      password(value, false);
  });
  it.each([
    '0',
    '-1',
    '1.5',
    'Infinity',
    ' 1',
    '1e2',
    [],
    null,
    '9007199254740992',
  ])('rejects nondecimal page %p', (value) =>
    expect(() => page(value, 'ownerPage')).toThrow(InputError),
  );
  it('keeps sparse selection shape and ignores beforeCard extras', () => {
    boardCreate({
      name: '  x  ',
      columns: ['0', '1'],
      column_names: ['a', 'b'],
    });
    const id = randomUUID();
    boardShape('card:move', {
      boardId: id,
      joinRequestId: id,
      cardId: id,
      fromColumn: id,
      toColumn: id,
      beforeCard: '',
    });
    expect(() =>
      boardShape('card:create', {
        boardId: id,
        joinRequestId: id,
        columnId: [],
      }),
    ).toThrow(InputError);
  });
});
