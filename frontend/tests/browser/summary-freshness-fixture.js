import { expect } from '@playwright/test';
import { aiFixture, aiBoard } from './r16-ai-summary-fixture';

export async function freshnessFixture(page, options = {}) {
  const fixture = await aiFixture(page, { language: 'en', ...options });
  await page.route('**/api/boards/trash?*', (route) =>
    route.fulfill({
      json: { items: [], pagination: { total: 0, pages: 1, page: 1 } },
    }),
  );
  let digest = 'a'.repeat(64),
    acceptedDigest = null,
    text = 'Original saved summary',
    contentRevision = '1',
    edited = false,
    lostReply = false;
  const writes = [],
    receipts = new Map();
  const snapshot = () => {
    const value = fixture.snapshot();
    const owner = options.role === undefined || options.role === 'owner';
    const state = acceptedDigest === digest ? 'complete' : 'stale';
    return {
      ...value,
      lifecycleGeneration: '0',
      ...(owner && !options.legacy
        ? {
            freshnessConfirmationVersion: 1,
            currentSourceDigest: options.noContext ? null : digest,
          }
        : {}),
      status: value.activeJob?.status || state,
      savedResult: {
        ...value.savedResult,
        text,
        contentRevision,
        edited,
        editedAt: edited ? '2026-11-30T12:00:00Z' : null,
        state,
      },
      capabilities: {
        ...value.capabilities,
        canEditResult: owner && !value.activeJob,
        canRevertResult:
          owner && !value.activeJob && (edited || Boolean(acceptedDigest)),
        canConfirmFreshness:
          owner &&
          !options.legacy &&
          !options.noContext &&
          !value.activeJob &&
          state === 'stale',
      },
    };
  };
  await page.route('**/api/boards/*/ai-summary', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: snapshot() })
      : route.fallback(),
  );
  await page.route('**/api/boards/*/ai-summary/result/source', (route) =>
    route.fulfill({
      json: {
        ...snapshot(),
        savedResult: undefined,
        generationId: snapshot().savedResult.generationId,
        contentRevision,
        sourceText: text,
        sourceFormat: 'plain_text',
        edited,
        editedAt: null,
      },
    }),
  );
  await page.route('**/api/boards/*/ai-summary/commands/*', (route) => {
    const receipt = receipts.get(
      decodeURIComponent(
        new URL(route.request().url()).pathname.split('/').at(-1),
      ),
    );
    return receipt
      ? route.fulfill({ json: { ...receipt, replayed: true } })
      : route.fallback();
  });
  for (const action of ['edit', 'confirm-freshness', 'revert'])
    await page.route(
      `**/api/boards/*/ai-summary/result/${action}`,
      async (route) => {
        const body = route.request().postDataJSON();
        writes.push({ action, body });
        let receipt = receipts.get(body.commandId);
        if (!receipt) {
          const code =
            body.expectedContentRevision !== contentRevision
              ? 'AI_RESULT_CHANGED'
              : action !== 'revert' && body.expectedSourceDigest !== digest
                ? 'AI_SOURCE_CHANGED'
                : null;
          if (code) return route.fulfill({ status: 409, json: { code } });
          if (action === 'edit') {
            if (body.sourceText !== text || body.sourceFormat !== 'plain_text')
              edited = true;
            text = body.sourceText;
          }
          acceptedDigest = action === 'revert' ? null : digest;
          if (action === 'revert') {
            text = 'Original saved summary';
            edited = false;
          }
          contentRevision = String(BigInt(contentRevision) + 1n);
          fixture.bumpUnrelated();
          receipt = {
            protocol: 'ai-summary-v1',
            ok: true,
            operation:
              action === 'edit'
                ? 'ai:edit_result'
                : action === 'revert'
                  ? 'ai:revert_result'
                  : 'ai:confirm_result_freshness',
            status: 'applied',
            boardId: aiBoard,
            revision: snapshot().revision,
            lifecycleGeneration: '0',
            commandId: body.commandId,
            replayed: false,
            receipt: {
              generationId: body.generationId,
              contentRevision,
              acceptedRevision: snapshot().revision,
              status: 'applied',
            },
          };
          receipts.set(body.commandId, receipt);
        }
        return lostReply
          ? route.abort('connectionreset')
          : route.fulfill({ json: receipt });
      },
    );
  return {
    fixture,
    writes,
    snapshot,
    changeBoard() {
      digest = (digest[0] === 'a' ? 'b' : 'a').repeat(64);
      fixture.bumpUnrelated();
    },
    changeResult() {
      contentRevision = String(BigInt(contentRevision) + 1n);
      fixture.bumpUnrelated();
    },
    loseReply(value = true) {
      lostReply = value;
    },
  };
}

export async function openFreshnessViewer(page, language = 'en') {
  await page.goto('/myboards');
  const trigger = page.locator('.tile-actions').getByRole('button', {
    name: language === 'ru' ? 'Действия' : 'Actions',
    exact: true,
  });
  await trigger.click();
  await page
    .getByRole('menuitem', {
      name: language === 'ru' ? 'ИИ-сводка' : 'AI Summary',
      exact: true,
    })
    .click();
  await expect(page.locator('.ai-summary-dialog')).toBeVisible();
  await expect(page.locator('.ai-saved-scroll')).toContainText(
    'Original saved summary',
  );
}
