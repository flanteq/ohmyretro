import { test, expect } from '@playwright/test';
import { aiBoard } from './r16-ai-summary-fixture';
import { timerFixture } from './timer-fixture';

test.use({ trace: 'off' });
const base = Date.parse('2026-11-29T12:00:00Z');
const pill = (page) => page.locator('.timer-pill:visible');
const running = (now, duration = 2) => ({
  duration_minutes: duration,
  started_at: new Date(now).toISOString(),
  is_running: true,
});
async function assertInformation(page) {
  const indicator = pill(page);
  await expect(indicator).toBeVisible();
  await expect(indicator.locator('[data-icon="clock"]')).toBeVisible();
  expect(
    await indicator.evaluate((node) => ({
      tag: node.tagName,
      button: Boolean(node.closest('button')),
      tab: node.tabIndex,
      tooltip: node.getAttribute('title'),
      customTooltip: node.getAttribute('aria-describedby'),
    })),
  ).toMatchObject({ tag: 'SPAN', button: false, tab: -1, customTooltip: null });
  const controls = page.locator('.controls-toggle');
  const before = (await controls.count())
    ? await controls.getAttribute('aria-expanded')
    : null;
  await indicator.click();
  if (before !== null)
    await expect(controls).toHaveAttribute('aria-expanded', before);
  else await expect(controls).toHaveCount(0);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const box = await indicator.boundingBox(),
    width = page.viewportSize().width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}
for (const sample of [
  {
    language: 'en',
    theme: 'light',
    width: 1440,
    role: 'owner',
    offset: 300_000,
  },
  {
    language: 'ru',
    theme: 'dark',
    width: 320,
    role: 'observer',
    offset: -300_000,
  },
  {
    language: 'ru',
    theme: 'light',
    visualStyle: 'alloy',
    width: 390,
    role: 'owner',
    offset: 0,
  },
]) {
  test(`persistent timer information normal/presentation ${sample.language}/${sample.theme}/${sample.width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: sample.width, height: 1000 });
    await page.clock.install({ time: new Date(base + sample.offset) });
    await page.clock.pauseAt(new Date(base + sample.offset));
    const fixture = await timerFixture(page, sample);
    await page.goto(`/board/${aiBoard}`);
    await expect(pill(page)).toHaveAttribute('data-timer-state', 'idle');
    await expect(pill(page)).toHaveText('--:--');
    await expect(pill(page).locator('.timer-state-marker')).toHaveCount(0);
    await expect(pill(page)).toHaveAttribute(
      'title',
      sample.language === 'ru'
        ? 'Таймер ещё не запускался'
        : 'The timer has not been started',
    );
    await assertInformation(page);
    fixture.setTimer({
      duration_minutes: null,
      started_at: null,
      is_running: null,
    });
    await expect(pill(page)).toHaveAttribute('data-timer-state', 'idle');
    await expect(pill(page).locator('.timer-state-marker')).toHaveCount(0);
    await expect(pill(page)).toHaveAttribute(
      'title',
      sample.language === 'ru'
        ? 'Таймер ещё не запускался'
        : 'The timer has not been started',
    );
    fixture.setTimer(running(base));
    await expect(pill(page)).toHaveText('2:00');
    if (sample.visualStyle === 'alloy') {
      await expect(pill(page)).toHaveAccessibleName(/2:00/);
      await expect(pill(page).locator('.timer-value')).toHaveCSS(
        'font-family',
        /Alloy Segment/,
      );
      expect(
        await page.evaluate(async () => {
          await document.fonts.ready;
          return [...document.fonts].some(
            (face) =>
              face.family === 'Alloy Segment' && face.status === 'loaded',
          );
        }),
      ).toBe(true);
    }
    await expect(pill(page).locator('.lucide-play')).toBeVisible();
    await expect(pill(page)).not.toHaveClass(/is-warning/);
    fixture.setTimer({ ...running(base), is_running: false, started_at: null });
    await expect(pill(page)).toHaveText('--:--');
    await expect(pill(page).locator('.lucide-square')).toBeVisible();
    fixture.present(true);
    await expect(page.locator('.board-page')).toHaveClass(/is-presenting/);
    await assertInformation(page);
    fixture.setTimer(running(base - 90_000));
    await expect(pill(page)).toHaveText('0:30');
    await expect(pill(page)).toHaveClass(/is-warning/);
    fixture.setTimer(running(base - 125_000));
    await expect(pill(page)).toHaveText('0:00');
    await expect(pill(page)).toHaveClass(/is-expired/);
    await expect(pill(page)).not.toHaveClass(/is-warning/);
    expect(
      await pill(page).evaluate((node) => getComputedStyle(node).animationName),
    ).toBe('none');
    await page.screenshot({
      path: test.info().outputPath('timer-expired.png'),
      animations: 'disabled',
    });
    fixture.setTimer({ ...running(base - 125_000), is_running: false });
    await expect(pill(page)).toHaveText('0:00');
    fixture.setElapsed(20_000);
    await page.clock.fastForward(20_000);
    await page.reload();
    await expect
      .poll(async () => {
        await page.clock.runFor(100);
        return page.locator('.presentation-root').count();
      })
      .toBe(1);
    await expect(pill(page)).toHaveText('0:00');
    fixture.setElapsed(55_000);
    await page.clock.fastForward(35_000);
    await expect(pill(page)).toHaveText('--:--');
    await page.reload();
    await expect
      .poll(async () => {
        await page.clock.runFor(100);
        return page.locator('.presentation-root').count();
      })
      .toBe(1);
    await expect(pill(page)).toHaveText('--:--');
    await expect(pill(page)).toHaveClass(/is-stopped/);
    fixture.setTimer(running(base + 55_000, 3));
    await expect(pill(page)).toHaveText('3:00');
    fixture.present(false);
    await expect(page.locator('.board-page')).not.toHaveClass(/is-presenting/);
    await assertInformation(page);
    fixture.setTimer({ ...running(base), started_at: null, is_running: false });
    await expect(pill(page)).toHaveText('--:--');
    expect(
      fixture.commands.filter((packet) => packet.event.startsWith('timer:')),
    ).toEqual([]);
    expect(fixture.mock.errors).toEqual([]);
    await page.screenshot({
      path: test.info().outputPath('timer-stopped.png'),
      animations: 'disabled',
    });
  });
}
