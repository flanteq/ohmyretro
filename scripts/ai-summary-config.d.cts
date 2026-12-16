export type AiProvider =
  | 'openai-compatible'
  | 'anthropic'
  | 'cloudflare-workers-ai';
export type AiTransportMode = 'direct' | 'global_proxy';
export type AiAuthMode = 'bearer' | 'api_key' | 'none';
export type ProviderOverride = Readonly<{
  provider: AiProvider;
  model: string;
  baseUrl: string;
  accountId?: string;
  authMode: AiAuthMode;
}>;
export type SavedProviderOverride = Omit<ProviderOverride, 'model'> &
  Readonly<{ model?: string }>;
export type AiDefaultRoute = Readonly<{
  provider: AiProvider;
  model: string;
  baseUrl: string;
  accountId?: string;
  auth: Readonly<{ mode: AiAuthMode; apiKey?: string }>;
  transport: Readonly<{ mode: AiTransportMode; apiTrustProfile: string }>;
  allowForAnalytics?: boolean;
}>;
export type AiProxy = Readonly<{
  type: 'http' | 'https' | 'socks5';
  host: string;
  port: number;
  auth?: Readonly<{ username: string; password: string }>;
  trustProfile: string;
  allowPublicAddresses: boolean;
  allowedCidrs: readonly string[];
  allowInsecureAuth: boolean;
}>;
export type AiTrustProfile = Readonly<{
  systemRoots: boolean;
  caFile?: string;
  ca?: readonly string[];
}>;
export type AiEgressRule = Readonly<{
  id: string;
  endpointOrigin: string;
  basePath: string;
  allowPublicAddresses: boolean;
  allowedCidrs: readonly string[];
  chatTokenParameter: 'max_tokens' | 'max_completion_tokens';
}>;
export type AiSummaryConfig = Readonly<{
  enabled: boolean;
  encryption: Readonly<{
    activeKeyId: string;
    keys: Readonly<Record<string, string>>;
    identityKey: string;
  }> | null;
  default: AiDefaultRoute | null;
  proxy: AiProxy | null;
  trustProfiles: Readonly<Record<string, AiTrustProfile>>;
  egress: Readonly<{
    requireProxy: boolean;
    rules: readonly AiEgressRule[];
  }>;
  worker: Readonly<{ attemptTimeoutSeconds: number }>;
  quotas: Readonly<{ systemDailyLimit: number }>;
}>;
export type AiAnalyticsConfig = Readonly<{
  enabled: boolean;
  embedding: Readonly<{
    default: AiDefaultRoute | null;
    quotas: AiSummaryConfig['quotas'];
  }>;
  egress: AiSummaryConfig['egress'];
  proxy: AiProxy | null;
  trustProfiles: AiSummaryConfig['trustProfiles'];
}>;
type TransportNormalizationOptions = {
  resolveCa?: (name: string, key: string) => readonly string[];
  systemRoots?: readonly string[];
  sharedProxy?: unknown;
};
export const DISABLED_AI_SUMMARY: AiSummaryConfig;
export function cloudflareAiUrl(accountId: unknown): string | undefined;
export function validateProviderOverride(input: unknown): ProviderOverride;
export function validateSavedProviderOverride(
  input: unknown,
  profileType?: 'generative' | 'embedding',
): SavedProviderOverride;
export function normalizeAiSummaryConfig(
  input: unknown,
  options?: TransportNormalizationOptions,
): AiSummaryConfig;
export function normalizeAiAnalyticsConfig(
  input: unknown,
  options?: TransportNormalizationOptions & {
    legacyProxy?: unknown;
    trustProfiles?: unknown;
  },
): AiAnalyticsConfig;
