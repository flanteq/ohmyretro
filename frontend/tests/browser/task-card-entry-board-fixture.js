import { expect } from '@playwright/test';
import { aiFixture, aiBoard } from './r16-ai-summary-fixture';
export { aiBoard } from './r16-ai-summary-fixture';
// Extend the shared transport fixture only for canonical task writes/reads.
export async function taskBoardFixture(page, options = {}) {
  const tasks = options.tasks || [];
  const fixture = await aiFixture(page, {
    ...options,
    actionItems: tasks,
    series: options.continuation
      ? { id: '77777777-7777-4777-8777-777777777777', name: 'Synthetic series' }
      : undefined,
    taskCommand: async (packet) => {
      const outcome = options.taskCommand
        ? await options.taskCommand(packet, tasks)
        : {
            ok: true,
            status: 'applied',
            commandId: packet.payload.commandId,
            result: {
              refs: { boardId: aiBoard, actionItemId: options.createdId },
            },
            stream: null,
            needsSync: false,
          };
      if (
        !outcome.ok ||
        outcome.status !== 'applied' ||
        outcome.result?.resourceGone
      )
        return { ...outcome, value: null };
      const id = outcome.result.refs.actionItemId;
      const index = tasks.findIndex((item) => item.id === id);
      const value = {
        ...options.taskSeed,
        ...(index >= 0 ? tasks[index] : {}),
        ...(packet.event === 'action-item:create'
          ? packet.payload
          : packet.payload.patch),
        id,
        boardId: aiBoard,
        version: String(index >= 0 ? Number(tasks[index].version) + 1 : 1),
      };
      if (index < 0) tasks.push(value);
      else tasks[index] = value;
      return { ...outcome, value };
    },
  });
  await page.route('**/api/boards/*/series/action-items*', (route) => {
    fixture.requests.push({
      path: new URL(route.request().url()).pathname,
      method: route.request().method(),
    });
    return route.fulfill({
      json: {
        series: {
          id: '77777777-7777-4777-8777-777777777777',
          name: 'Synthetic series',
        },
        items: [],
        today: '2026-11-29',
        timeZone: 'UTC',
        pagination: { total: 0, page: 1, pages: 1 },
      },
    });
  });
  await page.route('**/api/boards/*/action-items/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/assignee-candidates')) return route.fallback();
    fixture.requests.push({ path, method: route.request().method() });
    const item = tasks.find((task) => task.id === path.split('/').pop());
    return route.fulfill({
      status: item ? 200 : 404,
      json: item
        ? {
            actionItem: { ...item, sourceCard: null },
            today: '2026-11-29',
            todayUtc: '2026-11-29',
            timeZone: 'UTC',
          }
        : { code: 'ACTION_ITEM_NOT_FOUND' },
    });
  });
  return fixture;
}
export async function openTimerBoard(page) {
  await page.goto('/board/' + aiBoard);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
