import { describe, expect, it } from 'vitest';
import {
  aiRouteProviderLabel,
  routeChoices,
  initialRouteChoice,
  canRequestSummary,
} from '../src/lib/ai-profiles';

describe('provider names in the consent dialog', () => {
  it('uses the editor names and recognizes an OpenAI profile by its exact address and authorization', () => {
    const compatible = {
      provider: 'openai-compatible',
      authMode: 'bearer',
      recipient: { origin: 'https://api.openai.com', basePath: '/v1' },
    };
    expect(aiRouteProviderLabel(compatible)).toBe('OpenAI');
    expect(
      aiRouteProviderLabel({
        ...compatible,
        recipient: 'https://api.openai.com/v1',
      }),
    ).toBe('OpenAI');
    expect(
      aiRouteProviderLabel({
        ...compatible,
        recipient: 'https://unrelated.invalid/v1',
      }),
    ).toBe('OpenAI-compatible');
    expect(
      aiRouteProviderLabel({
        ...compatible,
        recipient: { ...compatible.recipient, basePath: '/' },
      }),
    ).toBe('OpenAI-compatible');
    expect(aiRouteProviderLabel({ ...compatible, authMode: 'none' })).toBe(
      'OpenAI-compatible',
    );
    expect(aiRouteProviderLabel({ provider: 'anthropic' })).toBe('Anthropic');
    expect(aiRouteProviderLabel({ provider: 'cloudflare-workers-ai' })).toBe(
      'Cloudflare Workers AI',
    );
  });
});

const profile = (id, ready = true, type = 'generative') => ({
  id,
  name: id,
  type,
  routeRevision: '3',
  route: { model: 'sample' },
  personalReadiness: {
    generationRouteReady: ready,
    reason: ready ? null : 'AI_MODEL_REQUIRED',
  },
});
const system = { route: { model: 'system-model' }, errorCode: null };
const choices = (options) => routeChoices(options, (key) => key);
describe('per-run summary profile choice', () => {
  it('preselects only the ready default, and keeps system available next to it', () => {
    const options = {
      system,
      profiles: [profile('a'), profile('b'), profile('c', true, 'embedding')],
      defaultProfileId: 'b',
    };
    expect(choices(options).map(({ selection }) => selection)).toEqual([
      { source: 'system' },
      { source: 'profile', profileId: 'a' },
      { source: 'profile', profileId: 'b' },
    ]);
    expect(initialRouteChoice(options, choices(options))).toBe('b');
  });
  it('preselects an available system route when no default is set', () => {
    const options = {
      system,
      profiles: [profile('a'), profile('b', false)],
      defaultProfileId: null,
    };
    expect(initialRouteChoice(options, choices(options))).toBe('system');
  });
  it('shows an exhausted system connection when no default is set', () => {
    const options = {
      system: { ...system, quota: { available: false } },
      profiles: [profile('a'), profile('b', false)],
    };
    expect(initialRouteChoice(options, choices(options))).toBe('system');
    const withReadyDefault = { ...options, defaultProfileId: 'a' };
    expect(
      initialRouteChoice(withReadyDefault, choices(withReadyDefault)),
    ).toBe('a');
    for (const id of ['missing', 'b']) {
      const current = { ...options, defaultProfileId: id };
      expect(initialRouteChoice(current, choices(current))).toBe('');
    }
    expect(choices(options)[0]).toMatchObject({
      disabled: true,
      reason: 'AI_DAILY_QUOTA_EXCEEDED',
    });
    for (const id of ['missing', 'b']) {
      const current = { ...options, system, defaultProfileId: id };
      expect(initialRouteChoice(current, choices(current))).toBe('');
    }
    const noSystem = { profiles: [profile('a')], defaultProfileId: null };
    expect(initialRouteChoice(noSystem, choices(noSystem))).toBe('');
  });
  it('allows the only system connection and honors independent board eligibility as well as legacy capabilities', () => {
    const options = {
      system,
      profiles: [],
      defaultProfileId: null,
      unavailableReason: null,
    };
    expect(initialRouteChoice(options, choices(options))).toBe('system');
    expect(
      canRequestSummary({
        routeOptions: options,
        capabilities: { canGenerate: false },
      }),
    ).toBe(true);
    expect(
      canRequestSummary({
        routeOptions: { ...options, unavailableReason: 'AI_EMPTY_BOARD' },
      }),
    ).toBe(false);
    expect(canRequestSummary({ capabilities: { canGenerate: true } })).toBe(
      true,
    );
  });
  it('shows the system connection when no personal route is ready, including at the quota limit', () => {
    const options = {
      profiles: [profile('a', false)],
      defaultProfileId: 'a',
    };
    const exhausted = {
      ...system,
      errorCode: 'AI_DAILY_QUOTA_EXCEEDED',
      quota: { available: false },
    };
    for (const route of [system, exhausted]) {
      const current = { ...options, system: route };
      expect(initialRouteChoice(current, choices(current))).toBe('system');
    }
    const unavailable = { ...options, system: { ...exhausted, route: null } };
    expect(initialRouteChoice(unavailable, choices(unavailable))).toBe('');
  });
});

it('a shared summary route accepts legacy grants and excludes both analytics operations', () => {
  const legacy = { grantId: 'old', remaining: 1, available: true },
    options = {
      sharedProfiles: [
        legacy,
        {
          ...legacy,
          grantId: 'summary',
          operation: 'summary',
          profileType: 'generative',
        },
        {
          ...legacy,
          grantId: 'other',
          operation: 'analytics_generative',
          profileType: 'generative',
        },
        {
          ...legacy,
          grantId: 'vectors',
          operation: 'analytics_embedding',
          profileType: 'embedding',
        },
      ],
    };
  expect(choices(options).map((row) => row.selection.grantId)).toEqual([
    'old',
    'summary',
  ]);
});
