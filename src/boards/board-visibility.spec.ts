import { boardCreate, boardSemantic } from '../common/runtime-validation';

describe('R10 phase-local view preferences', () => {
  it('accepts boolean preferences and rejects non-boolean config and create inputs', () => {
    for (const mode of ['ideas', 'votes'])
      for (const hidden of [true, false])
        expect(() =>
          boardSemantic('visibility:set', { mode, hidden }),
        ).not.toThrow();
    for (const hidden of [null, undefined, 'true', 1, {}])
      expect(() =>
        boardSemantic('visibility:set', { mode: 'ideas', hidden }),
      ).toThrow('VALIDATION_ERROR');
    expect(() =>
      boardSemantic('visibility:set', { mode: 'other', hidden: true }),
    ).toThrow('VALIDATION_ERROR');
    const input = {
      name: 'Retro',
      columns: ['0', '1'],
      column_names: ['Good', 'Improve'],
    };
    for (const key of ['hide_ideas', 'hide_votes'])
      expect(() => boardCreate({ ...input, [key]: 'false' })).toThrow(
        'VALIDATION_ERROR',
      );
  });
});
