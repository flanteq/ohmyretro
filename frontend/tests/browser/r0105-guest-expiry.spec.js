import { expect, test } from '@playwright/test';
import { aiFixture, openAiBoard } from './r16-ai-summary-fixture';

for (const [language, message] of [
  ['ru', 'Срок доступа к гостевой доске истёк.'],
  ['en', 'Access to this guest board has expired.'],
]) {
  test(`only the active guest board subscription announces expiry in ${language}`, async ({
    page,
  }) => {
    const fixture = await aiFixture(page, {
      language,
      guestBoard: true,
      registered: false,
      phase: 'brainstorm',
    });
    await openAiBoard(page);
    const composer = page.locator('.card-composer').first();
    await expect(composer).toBeVisible();
    const expired = 'event:board:expired';
    const payload = { code: 'BOARD_NOT_FOUND' };
    // Advance the reliable cursor before delivering old or unrelated signals.
    fixture.setRole('participant');
    for (const cursor of [
      { boardId: 'another-board' },
      { joinRequestId: 'previous-join' },
      { subscriptionId: 'previous-subscription' },
      { epoch: 'previous-epoch' },
      { revision: 0 },
      { revision: undefined },
    ])
      fixture.sendBoardSignal(expired, payload, cursor);
    fixture.sendBoardSignal(expired, { code: 'ACCESS_DENIED' });
    // A later ordinary role event still reaches this board.
    fixture.setRole('readonly');
    await expect(composer).toHaveCount(0);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(page.getByText(message, { exact: true })).toHaveCount(0);

    // The expiry remains authoritative if a reliable delta was missed.
    fixture.sendBoardSignal(
      expired,
      payload,
      language === 'en' ? { revision: 3 } : {},
    );
    await expect(page).toHaveURL(/\/myboards$/);
    await expect(
      page.locator('.toast-region[role="status"] .toast'),
    ).toHaveText(message);
    await expect(page.locator('.board-page')).toHaveCount(0);
    await expect(page.locator('.profile-link')).toBeVisible();
    expect(fixture.errors).toEqual([]);
  });
}
