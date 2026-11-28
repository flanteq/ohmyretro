import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
let t, locale, removeBoard;
beforeAll(async () => {
  vi.stubGlobal('document', { cookie: 'lang=en', documentElement: {} });
  ({ t, locale } = await import('../src/lib/i18n'));
  ({ createBoardDeletion: removeBoard } =
    await import('../src/lib/board-delete'));
});
afterAll(() => vi.unstubAllGlobals());
it.each(['ru', 'en'])(
  'uses reversible ordinary deletion copy and irreversible guest/purge copy in %s',
  async (language) => {
    locale.value = language;
    await nextTick();
    const messages = [],
      request = vi.fn(async () => ({
        lifecycleGeneration: '0',
        commitRevision: '1',
        actionItemsTotal: 7,
        actionItemsOpen: 3,
      }));
    const remove = (guest) =>
      removeBoard({
        isCurrent: () => true,
        isGuest: () => guest,
        request,
        mutate: vi.fn(async () => ({ ok: true, status: 'applied' })),
        confirm: async (_title, options) => {
          messages.push(options.message);
          return true;
        },
      });
    await remove(false)('ordinary');
    await remove(true)('guest');
    expect(messages[0]).toContain('7');
    expect(messages[0]).not.toContain('3');
    expect(messages[0]).toContain('(7)');
    expect(messages[0]).toMatch(/permanently|окончательно/i);
    expect(messages[0]).not.toMatch(
      /cannot be undone|нельзя отменить|без возможности восстановления/i,
    );
    expect(messages[1]).toMatch(/cannot be undone|нельзя отменить/i);
    expect(t('app.trash.purgeMessage')).toMatch(
      /cannot be undone|без возможности восстановления/i,
    );
    expect(messages[0]).toMatch(/restor|восстанов/i);
    expect(messages[0]).not.toMatch(/14/);
    request.mockResolvedValue({
      lifecycleGeneration: '0',
      commitRevision: '2',
      actionItemsTotal: 0,
      actionItemsOpen: 0,
    });
    await remove(false)('empty');
    expect(messages[2]).toContain('(0)');
    expect(t('app.trash.restoreMessage')).toMatch(
      /at the time of deletion|на момент удаления/i,
    );
  },
);
