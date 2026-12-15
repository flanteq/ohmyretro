import { createHmac } from 'node:crypto';
import { DISABLED_AI_SUMMARY } from '../../scripts/ai-summary-config.cjs';
import { AiCrypto } from '../ai-summary/crypto';
import { RouteResolver } from '../ai-summary/route';
import type { AiProfileType } from '../ai-summary/types';
import type { AppConfig } from '../config/app-config';

export function createAnalyticsRouteResolvers(
  config: AppConfig,
): Record<AiProfileType, RouteResolver> | null {
  const analytics = config.ai?.analytics;
  if (!analytics?.enabled) return null;
  const settings = config.ai?.summary ?? DISABLED_AI_SUMMARY;
  // System-only routes still need an identity distinct from user envelopes.
  const derive = (purpose: string) =>
    createHmac('sha256', config.auth.jwtSecret)
      .update('retro-analytics-system:' + purpose)
      .digest('base64');
  const encryption = settings.encryption ?? {
    activeKeyId: 'system',
    identityKey: derive('identity'),
    keys: { system: derive('unused-envelope-key') },
  };
  const resolver = (stage: AiProfileType) => {
    const summary = {
      ...settings,
      enabled: true,
      encryption,
      default:
        stage === 'embedding'
          ? analytics.embedding.default
          : settings.default?.allowForAnalytics
            ? settings.default
            : null,
      egress: analytics.egress,
      proxy: analytics.proxy,
      trustProfiles: analytics.trustProfiles,
    };
    return new RouteResolver(
      { ...config, ai: { ...config.ai, summary, analytics } },
      new AiCrypto(summary),
    );
  };
  return {
    embedding: resolver('embedding'),
    generative: resolver('generative'),
  };
}
