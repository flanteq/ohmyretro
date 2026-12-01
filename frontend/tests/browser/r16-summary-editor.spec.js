import { test, expect } from '@playwright/test';
import { aiFixture, aiBoard } from './r16-ai-summary-fixture';
import { editorToSummaryDocument } from '../../src/lib/summary-editor-adapter';
import * as codec from '../../../scripts/ai-summary-document.cjs';
test.use({ trace: 'off' });
async function setup(page, options = {}) {
  const fixture = await aiFixture(page, { language: 'en', ...options });
  await page.route('**/api/boards/trash?*', (route) =>
    route.fulfill({
      json: { items: [], pagination: { total: 0, pages: 1, page: 1 } },
    }),
  );
  let text = options.raw || '## Exact source\r\n  **bold** &copy;',
    format = options.format || 'limited_markdown_v1',
    content = '1',
    edited = false;
  const writes = [];
  let acceptedCommand;
  await page.route('**/api/boards/*/ai-summary', (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const value = fixture.snapshot();
    value.lifecycleGeneration = '0';
    value.freshnessConfirmationVersion = 1;
    value.currentSourceDigest = 'a'.repeat(64);
    value.savedResult = {
      ...value.savedResult,
      contentRevision: content,
      edited,
      editedAt: edited ? '2026-11-28T12:00:00Z' : null,
    };
    value.capabilities = {
      ...value.capabilities,
      canEditResult: !value.activeJob,
      canRevertResult: edited && !value.activeJob,
    };
    return route.fulfill({ json: value });
  });
  await page.route('**/api/boards/*/ai-summary/result/source', (route) =>
    route.fulfill({
      json: {
        protocol: 'ai-summary-v1',
        boardId: aiBoard,
        revision: fixture.snapshot().revision,
        lifecycleGeneration: '0',
        generationId: fixture.snapshot().savedResult.generationId,
        contentRevision: content,
        sourceText: text,
        sourceFormat: format,
        edited,
        editedAt: edited ? '2026-11-28T12:00:00Z' : null,
        freshnessConfirmationVersion: 1,
        currentSourceDigest: 'a'.repeat(64),
      },
    }),
  );
  await page.route('**/api/boards/*/ai-summary/result/edit', async (route) => {
    const body = route.request().postDataJSON();
    writes.push(body);
    if (options.conflict)
      return route.fulfill({
        status: 409,
        json: { code: 'AI_RESULT_CHANGED' },
      });
    if (acceptedCommand !== body.commandId) {
      text = body.sourceText;
      format = body.sourceFormat;
      content = String(BigInt(content) + 1n);
      edited = true;
      acceptedCommand = body.commandId;
    }
    if (options.lostReply) return route.abort('connectionreset');
    return route.fulfill({
      json: {
        protocol: 'ai-summary-v1',
        ok: true,
        operation: 'ai:edit_result',
        status: 'applied',
        boardId: aiBoard,
        revision: fixture.snapshot().revision,
        lifecycleGeneration: '0',
        commandId: body.commandId,
        replayed: false,
        receipt: {
          generationId: body.generationId,
          contentRevision: content,
          acceptedRevision: fixture.snapshot().revision,
          status: 'applied',
        },
      },
    });
  });
  await page.goto('/myboards');
  const actions = page
    .locator('.tile-actions')
    .getByRole('button', { name: 'Actions', exact: true });
  await actions.scrollIntoViewIfNeeded();
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  await actions.evaluate((node) => node.focus({ preventScroll: true }));
  await page.keyboard.press('Enter');
  const item = page.getByRole('menuitem', { name: 'AI Summary', exact: true });
  await expect(item).toBeVisible();
  await item.evaluate((node) => node.focus({ preventScroll: true }));
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Edit summary', exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: 'Editable summary', exact: true }),
  ).toBeVisible();
  return { writes, fixture };
}
test('raw source survives mode switches without dirty save or format changes', async ({
  page,
}) => {
  const raw =
    '### Alone\r\n-  original\n\n[link](https://invalid.example) &copy;';
  const { writes } = await setup(page, { raw });
  await page.getByRole('button', { name: 'As code', exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: 'Summary source text' }),
  ).toHaveValue(raw.replace(/\r\n/g, '\n'));
  await page.getByRole('button', { name: 'Visual', exact: true }).click();
  await page.getByRole('button', { name: 'As code', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Save', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(writes).toHaveLength(0);
});
test('plain code edit stays plain and rich formatting deliberately transitions to v2', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const { writes } = await setup(page, {
    format: 'plain_text',
    raw: '# Literal **bold** &copy;',
  });
  await page.getByRole('button', { name: 'As code', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Summary source text' })
    .fill('# Changed **literal**');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect(writes[0].sourceFormat).toBe('plain_text');
  expect(writes[0].sourceText).toBe('# Changed **literal**');
  await expect(
    page.getByText('Manually edited', { exact: true }),
  ).toBeVisible();
  await page
    .locator('.ai-summary-dialog')
    .screenshot({ path: test.info().outputPath('edited-badge.png') });
  await page.getByRole('button', { name: 'Edit summary', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Editable summary', exact: true })
    .focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect(writes[1].sourceFormat).toBe('limited_markdown_edit_v2');
  const stored = await page.evaluate(() =>
    JSON.stringify({ ...localStorage, ...sessionStorage }),
  );
  expect(stored).not.toContain('Changed');
});
test('conflict retains the draft and Escape asks before discarding', async ({
  page,
}) => {
  await setup(page, { conflict: true });
  await page.getByRole('button', { name: 'As code', exact: true }).click();
  const code = page.getByRole('textbox', { name: 'Summary source text' });
  await code.fill('My unsaved private draft');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(code).toHaveValue('My unsaved private draft');
  await expect(page.getByText(/saved summary changed/)).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Save', exact: true }),
  ).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('dialog', { name: 'Discard changes?' }),
  ).toBeVisible();
});
for (const [width, theme] of [
  [1440, 'light'],
  [390, 'dark'],
  [320, 'dark'],
])
  test(`editor keyboard and layout ${width}/${theme}`, async ({ page }) => {
    await page.setViewportSize({
      width: width === 320 ? 390 : width,
      height: 780,
    });
    await setup(page, { theme });
    if (width === 320) await page.setViewportSize({ width, height: 780 });
    const dialog = page.locator('.ai-summary-dialog');
    const first = page.getByRole('button', { name: 'Paragraph', exact: true });
    await first.focus();
    await page.keyboard.press('ArrowRight');
    await expect(
      page.getByRole('button', { name: 'Heading 1', exact: true }),
    ).toBeFocused();
    await page
      .getByRole('textbox', { name: 'Editable summary', exact: true })
      .focus();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' Typed');
    await expect(
      page.getByRole('button', { name: 'Save', exact: true }),
    ).toBeEnabled();
    const bounds = await dialog.evaluate((el) => ({
      overflow: el.scrollWidth - el.clientWidth,
      bottom: el.getBoundingClientRect().bottom,
      footer: el.querySelector('.ai-viewer-actions').getBoundingClientRect()
        .bottom,
    }));
    expect(bounds.overflow).toBe(0);
    expect(bounds.bottom).toBeLessThanOrEqual(780);
    expect(bounds.footer).toBeLessThanOrEqual(780);
    await dialog.screenshot({
      path: test.info().outputPath(`editor-${width}-${theme}.png`),
    });
    if (width < 400) {
      await page.getByRole('button', { name: 'As code', exact: true }).click();
      await dialog.screenshot({
        path: test.info().outputPath(`editor-code-${width}-${theme}.png`),
      });
    }
  });
test('paste imports literal text without HTML, links or network resources', async ({
  page,
}) => {
  await setup(page, { format: 'plain_text', raw: 'Existing text' });
  const editor = page.getByRole('textbox', {
    name: 'Editable summary',
    exact: true,
  });
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await editor.evaluate((node) => {
    const data = new DataTransfer();
    data.setData(
      'text/html',
      '<img src="https://invalid.example/secret" onerror="window.pasteExecuted=true"><a href="javascript:alert(1)">link</a>',
    );
    data.setData(
      'text/plain',
      '<img src="https://invalid.example/secret"> [literal](javascript:x)',
    );
    node.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(editor).toContainText('<img src=');
  await expect(editor.locator('img,a,script,iframe')).toHaveCount(0);
  expect(await page.evaluate(() => Boolean(window.pasteExecuted))).toBe(false);
  await page.getByRole('button', { name: 'As code', exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: 'Summary source text' }),
  ).toHaveValue(
    '<img src="https://invalid.example/secret"> [literal](javascript:x)',
  );
});
for (const width of [1280, 390, 320]) {
  test(`unknown save keeps code editor and Cancel separated at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: width === 320 ? 390 : width,
      height: 720,
    });
    await setup(page, {
      lostReply: true,
      theme: width === 1280 ? 'light' : 'dark',
    });
    if (width === 320) await page.setViewportSize({ width, height: 720 });
    await page.getByRole('button', { name: 'As code', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'Summary source text' })
      .fill('Accepted despite lost reply');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await expect(
      page.getByText(
        'The request outcome is still unknown. Check it or retry the same request. Your draft remains in this window.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(cancel).toBeEnabled();
    if (width === 320)
      await expect(page.locator('.ai-summary-dialog')).toHaveClass(
        /ai-saved-compact/,
      );
    const geometry = await page
      .locator('.ai-edit-result')
      .evaluate((section) => {
        const scroll = section
          .querySelector('.ai-edit-scroll')
          .getBoundingClientRect();
        const footer = section
          .querySelector('.ai-viewer-actions')
          .getBoundingClientRect();
        const button = section.querySelector('.ai-viewer-actions button');
        const bounds = button.getBoundingClientRect();
        return {
          scrollBottom: scroll.bottom,
          footerTop: footer.top,
          hit:
            document.elementFromPoint(
              bounds.x + bounds.width / 2,
              bounds.y + bounds.height / 2,
            ) === button,
        };
      });
    expect(geometry.scrollBottom).toBeLessThanOrEqual(geometry.footerTop);
    expect(geometry.hit).toBe(true);
    await page.locator('.ai-summary-dialog').screenshot({
      path: test.info().outputPath(`unknown-save-${width}.png`),
    });
    await cancel.click();
    await expect(
      page.getByRole('dialog', { name: 'Discard changes?' }),
    ).toBeVisible();
  });
}
function paragraphContexts(document) {
  const rows = [];
  const visit = (blocks, context = []) => {
    for (const block of blocks) {
      if (block.type === 'list')
        block.items.forEach((item, index) =>
          visit(item.blocks, [
            ...context,
            {
              ordered: block.ordered,
              ordinal: block.ordered ? block.start + index : null,
            },
          ]),
        );
      else rows.push({ type: block.type, runs: block.runs, context });
    }
  };
  visit(document.blocks);
  return rows;
}
for (const sample of [
  {
    name: 'bullet middle',
    raw: '- Parent\n  - Before\n  - Target\n  - After\n- Sibling',
    active: 'Bullet list',
    promoted: { After: [{ ordered: false, ordinal: null }] },
  },
  {
    name: 'ordered nested middle',
    raw: '0. Parent\n\n   9. Before\n   10. Target\n   11. After\n\n1. Sibling',
    active: 'Numbered list',
    promoted: { After: [{ ordered: true, ordinal: 0 }] },
  },
  {
    name: 'mixed depth three last',
    raw: '9. Parent\n   - Before branch\n   - Branch\n\n     0. Previous\n     1. Target\n   - After branch\n10. Root sibling',
    active: 'Numbered list',
    promoted: { 'After branch': [{ ordered: false, ordinal: null }] },
  },
  {
    name: 'duplicate target text',
    raw: 'Target\n\n- Parent\n  - Target\n  - Target\n- Sibling',
    active: 'Bullet list',
  },
  {
    name: 'nonempty ordered continuation',
    raw: '0. Parent\n\n   9. Before\n   10. Target\n\n       Continuation\n\n       - Child\n   11. After\n\n1. Sibling',
    active: 'Numbered list',
    promoted: {
      Continuation: [{ ordered: true, ordinal: 0 }],
      Child: [
        { ordered: true, ordinal: 0 },
        { ordered: false, ordinal: null },
      ],
      After: [{ ordered: true, ordinal: 1 }],
      Sibling: [{ ordered: true, ordinal: 2 }],
    },
  },
]) {
  test(`Paragraph unlists ${sample.name}, promotes continuation without empty markers and one Undo restores the tree`, async ({
    page,
  }) => {
    const { writes } = await setup(page, { raw: sample.raw });
    const editor = page.getByRole('textbox', {
      name: 'Editable summary',
      exact: true,
    });
    const before = await editor.evaluate((node) =>
      node.pmViewDesc.node.toJSON(),
    );
    const beforeRows = paragraphContexts(editorToSummaryDocument(before));
    const targetIndex = beforeRows.findLastIndex(
      (row) => row.runs.map((run) => run.text).join('') === 'Target',
    );
    expect(targetIndex).toBeGreaterThanOrEqual(0);
    await editor
      .locator('p')
      .filter({ hasText: /^Target$/ })
      .last()
      .click();
    const toolbar = page.getByRole('toolbar', {
      name: 'Summary formatting',
      exact: true,
    });
    await expect(
      toolbar.getByRole('button', { name: 'Paragraph', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false');
    await expect(
      toolbar.getByRole('button', { name: sample.active, exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(
      toolbar.getByRole('button', {
        name: sample.active === 'Bullet list' ? 'Numbered list' : 'Bullet list',
        exact: true,
      }),
    ).toHaveAttribute('aria-pressed', 'false');
    for (const level of [1, 2, 3])
      await expect(
        toolbar.getByRole('button', { name: `Heading ${level}`, exact: true }),
      ).toBeDisabled();
    await toolbar
      .getByRole('button', { name: 'Paragraph', exact: true })
      .click();
    const after = editorToSummaryDocument(
      await editor.evaluate((node) => node.pmViewDesc.node.toJSON()),
    );
    const expected = beforeRows.map((row, index) => {
      if (index === targetIndex)
        return { ...row, type: 'paragraph', context: [] };
      const text = row.runs.map((run) => run.text).join('');
      return sample.promoted?.[text]
        ? { ...row, context: sample.promoted[text] }
        : row;
    });
    expect(paragraphContexts(after)).toEqual(expected);
    expect(
      await editor
        .locator('li')
        .evaluateAll(
          (items) =>
            items.filter((item) =>
              [...item.children].every((child) =>
                ['UL', 'OL'].includes(child.tagName),
              ),
            ).length,
        ),
    ).toBe(0);
    await expect(page.getByText(/This formatting cannot be saved/)).toHaveCount(
      0,
    );
    await expect(
      page.getByRole('button', { name: 'As code', exact: true }),
    ).toBeEnabled();
    await expect(
      page.getByRole('button', { name: 'Save', exact: true }),
    ).toBeEnabled();
    await expect(
      toolbar.getByRole('button', { name: 'Paragraph', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    for (const level of [1, 2, 3])
      await expect(
        toolbar.getByRole('button', { name: `Heading ${level}`, exact: true }),
      ).toBeEnabled();
    await page.locator('.ai-summary-dialog').screenshot({
      path: test
        .info()
        .outputPath(`paragraph-${sample.name.replaceAll(' ', '-')}.png`),
    });
    await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(
      await editor.evaluate((node) => node.pmViewDesc.node.toJSON()),
    ).toEqual(before);
    await toolbar.getByRole('button', { name: 'Redo', exact: true }).click();
    expect(
      paragraphContexts(
        editorToSummaryDocument(
          await editor.evaluate((node) => node.pmViewDesc.node.toJSON()),
        ),
      ),
    ).toEqual(expected);
    await page.getByRole('button', { name: 'As code', exact: true }).click();
    const source = await page
      .getByRole('textbox', { name: 'Summary source text' })
      .inputValue();
    expect(
      codec.normalizeSummaryDocument(codec.parseSummaryEditV2(source)),
    ).toEqual(codec.normalizeSummaryDocument(after));
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    expect(writes[0].sourceFormat).toBe('limited_markdown_edit_v2');
    expect(
      paragraphContexts(codec.parseSummaryEditV2(writes[0].sourceText)),
    ).toEqual(expected);
    await expect(
      page.getByText('Manually edited', { exact: true }),
    ).toBeVisible();
  });
}
for (const [width, theme] of [
  [1280, 'light'],
  [390, 'dark'],
  [320, 'light'],
]) {
  test(`long summary scrolls inside a stable frame and formats the bottom selection at ${width}/${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: width === 320 ? 390 : width,
      height: 720,
    });
    await setup(page, {
      theme,
      raw: `## Summary\n\n${Array.from({ length: 48 }, (_, index) => `Paragraph ${index}: A team observation with enough detail to read together.`).join('\n\n')}\n\nTarget phrase`,
    });
    if (width === 320) await page.setViewportSize({ width, height: 720 });
    const editor = page.getByRole('textbox', {
      name: 'Editable summary',
      exact: true,
    });
    const toolbar = page.getByRole('toolbar', {
      name: 'Summary formatting',
      exact: true,
    });
    const frame = page.locator('.summary-editor');
    const initialFrame = await frame.boundingBox();
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Shift+Home');
    await expect
      .poll(() => page.evaluate(() => window.getSelection().toString()))
      .toBe('Target phrase');
    const scroll = page.locator('.summary-editor-host');
    await expect
      .poll(() => scroll.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(100);
    const geometry = await toolbar.evaluate((node) => {
      const rect = node.getBoundingClientRect(),
        parent = node.closest('.summary-editor').getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        parentTop: parent.top,
        parentBottom: parent.bottom,
      };
    });
    expect(geometry.top).toBeGreaterThanOrEqual(geometry.parentTop);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.parentBottom);
    expect(
      await page.locator('.ai-edit-scroll').evaluate((node) => node.scrollTop),
    ).toBe(0);
    const scrolledFrame = await frame.boundingBox();
    expect(scrolledFrame.y).toBeCloseTo(initialFrame.y, 0);
    expect(scrolledFrame.y + scrolledFrame.height).toBeCloseTo(
      initialFrame.y + initialFrame.height,
      0,
    );
    expect(
      await frame.evaluate((node) => getComputedStyle(node).borderBottomWidth),
    ).toBe('1px');
    await toolbar.getByRole('button', { name: 'Bold', exact: true }).click();
    await expect(editor.locator('p').last().locator('strong')).toHaveText(
      'Target phrase',
    );
    await expect(editor.locator('p').first().locator('strong')).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Shift+Tab');
    await expect(toolbar).toContainText('H2');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(
      toolbar.getByRole('button', { name: 'Heading 2', exact: true }),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(editor.locator('h2').last()).toHaveText('Target phrase');
    await expect(editor.locator('h2').last().locator('strong')).toHaveText(
      'Target phrase',
    );
    await expect
      .poll(() => scroll.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(100);
    await page.locator('.ai-summary-dialog').screenshot({
      path: test.info().outputPath(`internal-scroll-${width}-${theme}.png`),
    });
  });
}
