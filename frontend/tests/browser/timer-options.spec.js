import { test, expect } from '@playwright/test';
import { aiBoard } from './r16-ai-summary-fixture';
import { timerFixture } from './timer-fixture';

const base = Date.parse('2026-11-29T12:00:00Z');
const soundButton = (page) => page.locator('.timer-sound-toggle:visible');
const boardActions = (page) => page.locator('.board-mobile-actions > button');
const switchInput = (page) =>
  page.getByRole('switch', {
    name: /Automatic phase transitions|Автопереключение фаз/,
  });
const timer = (now = base) => ({
  duration_minutes: 1,
  started_at: new Date(now).toISOString(),
  is_running: true,
});
async function audioFixture(page) {
  await page.addInitScript(() => {
    window.timerAudio = { contexts: 0, nodes: [], state: 'suspended' };
    class TestAudioContext {
      constructor() {
        window.timerAudio.contexts++;
        this.listener = null;
      }
      get state() {
        return window.timerAudio.state;
      }
      get currentTime() {
        return Date.now() / 1000;
      }
      get destination() {
        return {};
      }
      addEventListener(_, fn) {
        this.listener = fn;
      }
      removeEventListener() {
        this.listener = null;
      }
      async resume() {
        window.timerAudio.state = 'running';
        this.listener?.();
      }
      async close() {
        window.timerAudio.state = 'closed';
      }
      createOscillator() {
        const node = {
          frequency: { setValueAtTime() {} },
          connect() {},
          disconnect() {},
          start(time) {
            this.startAt = time;
          },
          stop(time) {
            if (time === undefined) this.cancelled = true;
            else this.stopAt = time;
          },
        };
        window.timerAudio.nodes.push(node);
        return node;
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
          connect() {},
          disconnect() {},
        };
      }
    }
    window.AudioContext = TestAudioContext;
  });
}
async function open(page, options, { mockAudio = true } = {}) {
  await page.setViewportSize({ width: options.width, height: 1000 });
  await page.clock.install({ time: new Date(base) });
  await page.clock.pauseAt(new Date(base));
  if (mockAudio) await audioFixture(page);
  const fixture = await timerFixture(page, {
    ...options,
    clockFollowsPage: true,
  });
  await page.goto(`/board/${aiBoard}`);
  await expect(
    options.width <= 360 ? boardActions(page) : soundButton(page),
  ).toBeVisible();
  return fixture;
}
async function bounds(page, soundControl = soundButton(page)) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  for (const element of [soundControl, page.locator('.timer-pill:visible')]) {
    const box = await element.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
  }
}
async function openSoundMenu(page) {
  const actions = boardActions(page);
  await actions.press('Enter');
  await expect(actions).toHaveAttribute('aria-expanded', 'true');
  const sound = page.getByRole('menuitemcheckbox', {
    name: 'Звук таймера у меня',
    exact: true,
  });
  await expect(sound).toBeVisible();
  return sound;
}
async function checkCompactSound(page) {
  const actions = boardActions(page);
  await expect(soundButton(page)).toHaveCount(0);
  await bounds(page, actions);
  const states = [
    { checked: 'true', key: 'Enter' },
    { checked: 'false', state: 'muted', key: 'Space' },
    { checked: 'true', state: 'ready', key: 'Space' },
  ];
  for (const { checked, state, key } of states) {
    const sound = await openSoundMenu(page);
    await expect(sound).toHaveAttribute('aria-checked', checked);
    if (state) await expect(sound).toHaveAttribute('data-sound-state', state);
    await bounds(page, sound);
    await sound.press(key);
    await expect(actions).toHaveAttribute('aria-expanded', 'false');
    await expect(actions).toBeFocused();
    await expect(sound).toHaveCount(0);
  }
}
for (const sample of [
  { language: 'en', theme: 'light', width: 1440, role: 'owner' },
  { language: 'ru', theme: 'dark', width: 320, role: 'moderator' },
]) {
  test(`timer options authoritative switch and keyboard ${sample.language}/${sample.theme}/${sample.width}`, async ({
    page,
  }) => {
    const fixture = await open(page, sample);
    if (sample.width <= 360) {
      await checkCompactSound(page);
    } else {
      const sound = soundButton(page);
      await expect(sound).toHaveAttribute('data-sound-state', 'locked');
      await sound.press('Enter');
      await expect(sound).toHaveAttribute('aria-pressed', 'false');
      await expect(sound).toHaveAttribute('data-sound-state', 'muted');
      await sound.press('Space');
      await expect(sound).toHaveAttribute('data-sound-state', 'ready');
      await sound.press('Space');
      await bounds(page);
    }
    await page.screenshot({
      path: test.info().outputPath('timer-normal.png'),
      animations: 'disabled',
    });
    await page.locator('.controls-toggle').click();
    await page.clock.runFor(400);
    const setting = switchInput(page);
    await expect(setting).toBeChecked();
    await setting.focus();
    await page.keyboard.press('Space');
    await expect(setting).toBeChecked();
    await expect(setting).toBeDisabled();
    await expect
      .poll(
        () =>
          fixture.commands.filter(
            (p) => p.event === 'timer:auto-transition:set',
          ).length,
      )
      .toBe(1);
    expect(fixture.commands.at(-1).payload.enabled).toBe(false);
    fixture.finishSetting();
    await expect(setting).not.toBeChecked();
    await expect(setting).toBeEnabled();
    await setting.click();
    await expect(setting).not.toBeChecked();
    await expect(setting).toBeDisabled();
    await expect
      .poll(
        () =>
          fixture.commands.filter(
            (p) => p.event === 'timer:auto-transition:set',
          ).length,
      )
      .toBe(2);
    fixture.finishSetting('TIMER_ALREADY_EXPIRED');
    await expect(setting).not.toBeChecked();
    await expect(setting).toBeEnabled();
    await expect(page.locator('.toast')).toContainText(
      sample.language === 'ru' ? 'Таймер уже завершён' : 'The timer has ended',
    );
    expect(
      fixture.commands.filter((p) => p.event === 'timer:auto-transition:set'),
    ).toHaveLength(2);
    fixture.present(true);
    await expect(page.locator('.board-page')).toHaveClass(/is-presenting/);
    await expect(soundButton(page)).toHaveAttribute(
      'data-sound-state',
      'muted',
    );
    await bounds(page);
    await page
      .locator('.presentation-toolbar .presentation-settings-trigger')
      .click();
    await page.clock.runFor(400);
    await expect(setting).not.toBeChecked();
    await page.screenshot({
      path: test.info().outputPath('timer-presentation-controls.png'),
      animations: 'disabled',
    });
    fixture.setting(true);
    await expect(setting).toBeChecked();
    fixture.setPhase('closed');
    await expect(setting).toHaveCount(0);
    await expect(page.locator('#timer-minutes')).toHaveCount(0);
    await page.clock.runFor(400);
    fixture.setPhase('discussion');
    await page.locator('.presentation-settings-trigger').click();
    await page.clock.runFor(400);
    await expect(setting).toBeChecked();
    await expect(setting).toBeEnabled();
    fixture.setRole('participant');
    await expect(page.locator('.timer-auto-transition')).toHaveCount(0);
    await expect(page.locator('#timer-minutes')).toHaveCount(0);
    await page.clock.runFor(400);
    fixture.setRole(sample.role);
    await page.clock.runFor(400);
    await page.locator('.presentation-settings-trigger').click();
    await page.clock.runFor(400);
    await expect(setting).toBeChecked();
    await expect(setting).toBeEnabled();
    fixture.present(false);
    await expect(page.locator('.board-page')).not.toHaveClass(/is-presenting/);
    expect(fixture.mock.errors).toEqual([]);
    await page.reload();
    const sound =
      sample.width <= 360 ? await openSoundMenu(page) : soundButton(page);
    await expect(sound).toHaveAttribute('data-sound-state', 'muted');
    if (sample.width <= 360) {
      await expect(sound).toHaveAttribute('aria-checked', 'false');
      await sound.press('Escape');
      await expect(boardActions(page)).toBeFocused();
    }
  });
}
test('single countdown sound across normal/presentation; disconnect cancels queued audio', async ({
  page,
}) => {
  const fixture = await open(page, {
    language: 'en',
    theme: 'dark',
    width: 390,
    role: 'observer',
    gateClockDelivery: true,
  });
  await expect(page.locator('.controls-toggle')).toHaveCount(0);
  await page.locator('.timer-pill:visible').click();
  await expect(soundButton(page)).toHaveAttribute('data-sound-state', 'ready');
  fixture.setTimer(timer(base - 48_000));
  await expect(page.locator('.timer-pill:visible')).toHaveText('0:12');
  await fixture.runClockFor(1_900);
  await expect
    .poll(() => page.evaluate(() => window.timerAudio.nodes.length))
    .toBe(1);
  fixture.present(true);
  await expect(page.locator('.board-page')).toHaveClass(/is-presenting/);
  fixture.setTimer(timer(base - 48_000));
  await fixture.runClockFor(10_000);
  await test.info().attach('timer-audio-clock', {
    contentType: 'application/json',
    body: JSON.stringify(
      await page.evaluate(() => ({
        now: Date.now(),
        nodes: window.timerAudio.nodes.map((node) => ({
          startAt: node.startAt,
          cancelled: node.cancelled,
        })),
      })),
      null,
      2,
    ),
  });
  expect(await page.evaluate(() => window.timerAudio.contexts)).toBe(1);
  expect(
    await page.evaluate(() =>
      window.timerAudio.nodes.map(
        (n) => n.startAt * 1000 - Date.parse('2026-11-29T12:00:00Z'),
      ),
    ),
  ).toEqual([2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000]);
  await bounds(page);
  await page.screenshot({
    path: test.info().outputPath('timer-observer-presentation.png'),
    animations: 'disabled',
  });
  fixture.setTimer(timer(base - 37_950));
  await expect(page.locator('.timer-pill:visible')).toHaveText('0:11');
  await fixture.runClockFor(60);
  await expect
    .poll(() => page.evaluate(() => window.timerAudio.nodes.length))
    .toBe(11);
  expect(
    await page.evaluate(
      () => window.timerAudio.nodes.at(-1).startAt * 1000 > Date.now(),
    ),
  ).toBe(true);
  fixture.disconnect();
  await expect(page.locator('.connection-banner')).toBeVisible();
  expect(
    await page.evaluate(() => window.timerAudio.nodes.at(-1).cancelled),
  ).toBe(true);
  await fixture.runClockFor(8_000);
  expect(await page.evaluate(() => window.timerAudio.nodes.length)).toBe(11);
});
test('native WebAudio trusted unlock and local mute in Chromium', async ({
  page,
}) => {
  await open(
    page,
    { language: 'en', theme: 'light', width: 1440, role: 'readonly' },
    { mockAudio: false },
  );
  await expect(soundButton(page)).toHaveAttribute('data-sound-state', 'locked');
  await page.locator('.timer-pill:visible').click();
  await expect(soundButton(page)).toHaveAttribute('data-sound-state', 'ready');
  await soundButton(page).click();
  await expect(soundButton(page)).toHaveAttribute('data-sound-state', 'muted');
});
