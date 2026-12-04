import { test, expect } from '@playwright/test';
import { aiBoard } from './r16-ai-summary-fixture';
import { timerFixture } from './timer-fixture';

const baseline = process.env.SIDEBAR_BASELINE === '1';
const settings = (page) => page.locator('.timer-auto-transition input');

for (const width of [320, 390, 1440]) {
  test(`normal board panels keep keyboard focus visible at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await timerFixture(page, {
      language: 'ru',
      theme: width === 390 ? 'dark' : 'light',
      role: 'owner',
    });
    await page.goto(`/board/${aiBoard}`);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    const trigger = page.locator('.controls-toggle');
    const panel = page.locator('#board-controls');
    const minutes = panel.locator('#timer-minutes');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(minutes).toBeVisible();
    if (width > 1100) {
      await expect(trigger).toBeFocused();
      await minutes.focus();
      await page.keyboard.press('Escape');
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await expect(minutes).toBeFocused();
      return;
    }

    await expect(panel.getByRole('heading', { level: 2 })).toBeFocused();
    const close = panel.getByRole('button', { name: 'Закрыть панель' });
    const last = panel.locator('button.danger-outline');
    await page.keyboard.press('Shift+Tab');
    await expect(last).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(last).toBeFocused();
    const phases = panel.locator('.phase-menu-trigger');
    await phases.press('Enter');
    await expect(panel.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(phases).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await minutes.focus();
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();

    await trigger.click();
    await expect(panel.getByRole('heading', { level: 2 })).toBeInViewport();
    const people = page.locator('.participants-toggle');
    await people.click();
    const participants = page.locator('#board-participants');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(participants.getByRole('heading', { level: 2 })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(participants.locator('.board-panel-close')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(people).toBeFocused();
    await expect(people).toHaveAttribute('aria-expanded', 'false');
  });
}

for (const [both, focus, kept] of [
  [false, '.card-author', 'board-controls'],
  [true, '.card-author', 'board-controls'],
  [true, '#timer-minutes', 'board-controls'],
  [true, '#board-participants h2', 'board-participants'],
]) {
  test(`resize to an overlay with ${both ? 'both panels' : 'management'} open and focus on ${focus}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await timerFixture(page, { language: 'ru', theme: 'dark', role: 'owner' });
    await page.goto(`/board/${aiBoard}`);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    const people = page.locator('.participants-toggle');
    const controls = page.locator('.controls-toggle');
    if (!both) await people.click();
    await controls.click();
    const focused = page.locator(focus).first();
    await focused.focus();
    await expect(focused).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    const keepPeople = kept === 'board-participants';
    const panel = page.locator(`#${kept}`);
    const trigger = keepPeople ? people : controls;
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(keepPeople ? controls : people).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    const expectedFocus =
      focus === '.card-author' ? panel.locator('h2') : focused;
    await expect(expectedFocus).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(panel.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Shift+Tab');
    await expect(panel.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
  });
}

async function settled(page) {
  await expect(
    page.locator(
      '.sidebar-enter-active, .sidebar-leave-active, .controls-slot-enter-active, .controls-slot-leave-active',
    ),
  ).toHaveCount(0);
  await expect
    .poll(() =>
      page
        .locator('.board-right-content')
        .evaluateAll((nodes) =>
          nodes.every(
            (node) =>
              !node.inert &&
              node
                .getAnimations()
                .every((animation) => animation.playState !== 'running'),
          ),
        ),
    )
    .toBe(true);
}

async function geometry(panel, heading) {
  return panel.evaluate((node, selector) => {
    const box = node.getBoundingClientRect();
    const title = node.querySelector(selector).getBoundingClientRect();
    const icon = node.querySelector(`${selector} svg`).getBoundingClientRect();
    return {
      top: title.top - box.top,
      height: title.height,
      panelHeight: box.height,
      panelWidth: box.width,
      paddingTop: getComputedStyle(node).paddingTop,
      iconLeft: icon.left - box.left,
      contentWidth:
        box.width -
        parseFloat(getComputedStyle(node).paddingLeft) -
        parseFloat(getComputedStyle(node).paddingRight) -
        2,
    };
  }, heading);
}

async function timerLayout(page) {
  const row = await page.locator('#timer-minutes').locator('..').boundingBox();
  const setting = await page.locator('.timer-options').boundingBox();
  expect(setting.y - row.y - row.height).toBeCloseTo(8, 1);
  await fitsPanel(page.locator('.board-aside'), [
    '#timer-minutes',
    '.input-row button',
    '.timer-options',
    '.timer-auto-transition',
    '.timer-options .hint-tooltip-trigger',
  ]);
}

async function actionSizes(controls) {
  const { minimum, heights } = await controls.evaluate((panel) => ({
    minimum: parseFloat(
      getComputedStyle(panel).getPropertyValue('--action-height'),
    ),
    heights: [...panel.querySelectorAll('.control-section .button')].map(
      (button) => button.getBoundingClientRect().height,
    ),
  }));
  expect(heights.length).toBeGreaterThanOrEqual(2);
  for (const height of heights) expect(height).toBeCloseTo(minimum, 1);
}

async function fitsPanel(panel, selectors) {
  const sizes = await panel.evaluate((node, selectors) => {
    const panel = node.getBoundingClientRect();
    return selectors.flatMap((selector) =>
      [...node.querySelectorAll(selector)].map((element) => {
        const box = element.getBoundingClientRect();
        return {
          selector,
          left: box.left - panel.left,
          right: panel.right - box.right,
          width: box.width,
        };
      }),
    );
  }, selectors);
  for (const size of sizes) {
    expect(size.left, size.selector).toBeGreaterThanOrEqual(1);
    expect(size.right, size.selector).toBeGreaterThanOrEqual(1);
    expect(size.width, size.selector).toBeGreaterThan(0);
  }
}

async function record(page) {
  await page.evaluate(() => {
    window.sidebarSpacingFrames = [];
    window.sidebarSpacingRecording = true;
    const sample = () => {
      if (!window.sidebarSpacingRecording) return;
      window.sidebarSpacingFrames.push({
        columns: document.querySelector('.columns').getBoundingClientRect()
          .width,
        slot:
          document.querySelector('.board-right-slot')?.getBoundingClientRect()
            .width || 0,
      });
      requestAnimationFrame(sample);
    };
    sample();
  });
}
async function frames(page) {
  await settled(page);
  return page.evaluate(() => {
    window.sidebarSpacingRecording = false;
    return window.sidebarSpacingFrames;
  });
}

for (const [width, language, theme] of [
  [1440, 'en', 'light'],
  [390, 'ru', 'dark'],
]) {
  test(`sidebar spacing, count, timer order and panel swap ${language}/${theme}/${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const fixture = await timerFixture(page, {
      language,
      theme,
      role: 'owner',
      autoTransition: true,
    });
    await page.goto(`/board/${aiBoard}`);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    const measurements = {};
    const people = page.locator('.participants-toggle');
    await expect(people.locator('.count')).toHaveText('1');
    if ((await people.getAttribute('aria-expanded')) !== 'true')
      await people.click();
    await settled(page);
    const participants = page.locator('.participants-panel');
    measurements.normalPeople = await geometry(participants, 'h2');
    await expect(participants.locator('.participant-entry')).toHaveCount(1);
    if (!baseline)
      await expect(participants.locator('h2 .count')).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath('normal-people.png'),
    });
    await people.click();
    await settled(page);

    await record(page);
    await page.locator('.controls-toggle').click();
    const opening = await frames(page);
    if (width > 1100)
      expect(
        new Set(opening.map((frame) => frame.columns)).size,
      ).toBeGreaterThan(3);
    else
      for (const frame of opening)
        expect(frame.columns).toBeCloseTo(opening[0].columns, 0);
    const controls = page.locator('.board-aside');
    measurements.normalControls = await geometry(
      controls,
      '.presentation-panel-heading',
    );
    if (!baseline) {
      const row = await page
        .locator('#timer-minutes')
        .locator('..')
        .boundingBox();
      const setting = await page.locator('.timer-options').boundingBox();
      expect(setting.y).toBeGreaterThanOrEqual(row.y + row.height);
      await timerLayout(page);
      await actionSizes(controls);
    }
    const setting = settings(page);
    await expect(setting).toBeChecked();
    await setting.focus();
    await page.keyboard.press('Space');
    await expect(setting).toBeChecked();
    await expect(setting).toBeDisabled();
    await expect
      .poll(
        () =>
          fixture.commands.filter(
            (command) => command.event === 'timer:auto-transition:set',
          ).length,
      )
      .toBe(1);
    expect(fixture.commands.at(-1).payload.enabled).toBe(false);
    fixture.finishSetting();
    await expect(setting).not.toBeChecked();
    await expect(setting).toBeEnabled();
    fixture.setPhase('closed');
    await expect(setting).toHaveCount(0);
    await expect(page.locator('#timer-minutes')).toHaveCount(0);
    await expect(controls).toBeVisible();
    if (!baseline) await actionSizes(controls);
    fixture.setPhase('created');
    await expect(setting).toHaveCount(0);
    await expect(page.locator('#timer-minutes')).toHaveCount(0);
    fixture.setPhase('discussion');
    await expect(setting).not.toBeChecked();
    await expect(setting).toBeEnabled();
    await page.screenshot({
      path: test.info().outputPath('normal-controls.png'),
    });
    await page.locator('.controls-toggle').click();
    await settled(page);

    fixture.present(true);
    await expect(page.locator('.board-page')).toHaveClass(/is-presenting/);
    await settled(page);
    const presentationPeople = page.locator('.presentation-people-trigger');
    await expect(presentationPeople.locator('.count')).toHaveText('1');
    if ((await presentationPeople.getAttribute('aria-expanded')) !== 'true')
      await presentationPeople.click();
    await settled(page);
    measurements.presentationPeople = await geometry(participants, 'h2');
    if (!baseline)
      await expect(participants.locator('h2 .count')).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath('presentation-people.png'),
    });
    if (width <= 1100) {
      await presentationPeople.click();
      await settled(page);
    }
    const cardsTrigger = page.locator('.presentation-cards-trigger');
    if ((await cardsTrigger.getAttribute('aria-expanded')) !== 'true')
      await cardsTrigger.click();
    await settled(page);
    measurements.cards = await geometry(
      page.locator('.presentation-picker'),
      '.presentation-panel-heading',
    );
    await fitsPanel(page.locator('.presentation-picker'), [
      '.presentation-stop',
      '.presentation-search input',
      '.sort-dropdown',
      '.presentation-card-choice',
    ]);
    await page.screenshot({
      path: test.info().outputPath('presentation-cards.png'),
    });
    const reserved = await page.locator('.board-right-slot').boundingBox();
    await record(page);
    await page.locator('.presentation-settings-trigger').click();
    const swapping = await frames(page);
    for (const frame of swapping)
      expect(frame.slot).toBeCloseTo(reserved.width, 0);
    measurements.presentationControls = await geometry(
      controls,
      '.presentation-panel-heading',
    );
    await expect(setting).not.toBeChecked();
    await expect(setting).toBeEnabled();
    await timerLayout(page);
    fixture.setPhase('closed');
    await expect(setting).toHaveCount(0);
    await expect(page.locator('#timer-minutes')).toHaveCount(0);
    await settled(page);
    fixture.setPhase('discussion');
    await page.locator('.presentation-settings-trigger').click();
    await settled(page);
    await expect(setting).not.toBeChecked();
    await expect(setting).toBeEnabled();
    await page.screenshot({
      path: test.info().outputPath('presentation-controls.png'),
    });
    await setting.focus();
    await page.keyboard.press('Escape');
    await settled(page);
    await expect(page.locator('.presentation-settings-trigger')).toBeFocused();
    await expect(
      page.locator('.presentation-settings-trigger'),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);

    fixture.present(false);
    await expect(page.locator('.board-page')).not.toHaveClass(/is-presenting/);
    await page.locator('.controls-toggle').click();
    await settled(page);
    fixture.setPhase('closed');
    await expect(page.locator('#timer-minutes')).toHaveCount(0);
    await expect(setting).toHaveCount(0);
    if (width === 390) {
      await page.setViewportSize({ width: 320, height: 1000 });
      measurements.compactControls = await geometry(
        controls,
        '.presentation-panel-heading',
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: test.info().outputPath('compact-controls.png'),
      });
      fixture.setPhase('discussion');
      await expect(setting).not.toBeChecked();
      await timerLayout(page);
      await page.screenshot({
        path: test.info().outputPath('compact-timer.png'),
      });
      fixture.present(true);
      await expect(page.locator('.board-page')).toHaveClass(/is-presenting/);
      await page.locator('.presentation-cards-trigger').click();
      await settled(page);
      measurements.compactCards = await geometry(
        page.locator('.presentation-picker'),
        '.presentation-panel-heading',
      );
      await fitsPanel(page.locator('.presentation-picker'), [
        '.presentation-stop',
        '.presentation-search input',
        '.sort-dropdown',
        '.presentation-card-choice',
      ]);
      await page.screenshot({
        path: test.info().outputPath('compact-presentation.png'),
      });
      await presentationPeople.click();
      await settled(page);
      measurements.compactPeople = await geometry(participants, 'h2');
      if (!baseline)
        await expect(participants.locator('h2 .count')).toHaveCount(0);
      await expect(presentationPeople.locator('.count')).toHaveText('1');
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
    if (!baseline)
      for (const sample of Object.values(measurements)) {
        expect(sample.top).toBe(11);
        expect(sample.height).toBe(24);
        expect(sample.paddingTop).toBe('10px');
        expect(sample.iconLeft).toBe(17);
      }
    await test.info().attach('geometry', {
      body: JSON.stringify(measurements, null, 2),
      contentType: 'application/json',
    });
    expect(errors).toEqual([]);
    expect(fixture.mock.errors).toEqual([]);
  });
}

for (const [width, language, theme] of [
  [1440, 'en', 'light'],
  [390, 'ru', 'dark'],
])
  test(`presentation controls remain interactive after normal close and panel/role cycles ${width}/${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    const fixture = await timerFixture(page, {
      language,
      theme,
      role: 'owner',
      autoTransition: true,
    });
    await page.goto('/board/' + aiBoard);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await page.locator('.controls-toggle').click();
    await expect(page.locator('#board-controls')).toBeVisible();
    await page.locator('.controls-toggle').click();
    await expect(page.locator('#board-controls')).toBeHidden();
    await expect(page.locator('.controls-slot-leave-active')).toHaveCount(0);
    const slot = page.locator('.board-right-slot');
    await expect(slot).toHaveAttribute('inert', '');
    await expect(slot).toHaveAttribute('aria-hidden', 'true');
    fixture.present(true);
    await expect(page.locator('.board-page')).toHaveClass(/is-presenting/);
    await expect.poll(() => slot.evaluate((node) => node.inert)).toBe(false);
    await expect(slot).not.toHaveAttribute('aria-hidden');
    const cards = page.locator('[data-presentation-panel="cards"]');
    const controls = page.locator('[data-presentation-panel="controls"]');
    if ((await cards.getAttribute('aria-expanded')) !== 'true')
      await cards.click();
    await expect(page.locator('.presentation-picker')).toBeVisible();
    await settled(page);
    const stage = await page.locator('.columns').boundingBox();
    const sort = page.locator('.presentation-picker .sort-trigger');
    await sort.focus();
    await sort.press('Enter');
    await expect(
      page.getByRole('menuitemradio', {
        name: language === 'ru' ? 'По комментариям' : 'By comments',
        exact: true,
      }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sort).toBeFocused();
    await controls.click();
    await expect(page.locator('#board-controls')).toBeVisible();
    await settled(page);
    const setting = page.locator('.timer-auto-transition input');
    await setting.focus();
    await setting.press('Space');
    await expect
      .poll(
        () =>
          fixture.commands.filter(
            (command) => command.event === 'timer:auto-transition:set',
          ).length,
      )
      .toBe(1);
    fixture.finishSetting();
    await expect(setting).not.toBeChecked();
    await expect(setting).toBeEnabled();
    await cards.click();
    await settled(page);
    const after = await page.locator('.columns').boundingBox();
    expect(after.x).toBeCloseTo(stage.x, 1);
    expect(after.width).toBeCloseTo(stage.width, 1);
    await expect(slot).not.toHaveAttribute('inert');
    await expect(slot).not.toHaveAttribute('aria-hidden');
    await cards.click();
    await expect(page.locator('.presentation-picker')).toBeHidden();
    await cards.click();
    await expect(page.locator('.presentation-picker')).toBeVisible();
    await settled(page);
    await expect(sort).toBeEnabled();
    fixture.setRole('readonly');
    await expect(slot).toHaveCount(0);
    await expect(controls).toHaveCount(0);
    fixture.setRole('owner');
    await expect(cards).toBeVisible();
    await cards.click();
    await settled(page);
    fixture.present(false);
    await expect(page.locator('.board-page')).not.toHaveClass(/is-presenting/);
    const normal = page.locator('.controls-toggle');
    if ((await normal.getAttribute('aria-expanded')) !== 'true')
      await normal.click();
    await expect(page.locator('#timer-minutes')).toBeVisible();
    await page.locator('#timer-minutes').focus();
    await expect(page.locator('#timer-minutes')).toBeFocused();
    await expect(slot).not.toHaveAttribute('inert');
    await expect(slot).not.toHaveAttribute('aria-hidden');
    await page.screenshot({
      path: test.info().outputPath(`restored-controls-${width}-${theme}.png`),
    });
    expect(fixture.mock.errors).toEqual([]);
  });
