import type { PoolClient } from 'pg';

export const AI_PROTOCOL = 'ai-summary-v1' as const;
export const OPENAI_ENDPOINT = 'https://api.openai.com/v1';
export type DeleteResultInput = {
  expectedLifecycleGeneration?: string;
  commandId: string;
  issuedAt: number;
  generationId: string;
  expectedContentRevision?: string;
  confirmed: true;
};
export type DeleteResultReply = {
  lifecycleGeneration?: string;
  protocol: typeof AI_PROTOCOL;
  ok: true;
  operation: 'ai:delete_result';
  status: 'applied' | 'noop';
  boardId: string;
  revision: string;
  commandId: string;
  replayed: boolean;
  receipt: {
    generationId: string;
    acceptedRevision: string;
    status: 'applied' | 'noop';
  };
};
export const AI_LIMITS = Object.freeze({
  concurrency: 2,
  perRouteConcurrency: 1,
  maxAttempts: 3,
  maxInputBytes: 2097152,
  maxResponseBytes: 1048576,
  maxResultChars: 131072,
  maxOutputTokens: 10000,
  leaseSeconds: 60,
  heartbeatSeconds: 15,
});
export type QuotaPolicy = 'system_daily' | 'personal_exempt' | 'dev_bypass';
export type JobState =
  | 'waiting'
  | 'running'
  | 'retry_wait'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'stopped';
export type Envelope = {
  v: 1;
  keyId: string;
  nonce: string;
  ciphertext: string;
  tag: string;
};
export type ProviderOverride = {
  provider: 'openai-compatible' | 'anthropic' | 'cloudflare-workers-ai';
  model: string;
  baseUrl: string;
  accountId?: string;
  authMode: 'bearer' | 'api_key' | 'none';
};
export type SavedProviderOverride = Omit<ProviderOverride, 'model'> & {
  model?: string;
};
export type PersonalReadiness = {
  credentialsReady: boolean;
  modelSelected: boolean;
  generationRouteReady: boolean;
  canDiscoverModels: boolean;
  reason:
    | null
    | 'AI_DISABLED'
    | 'AI_CREDENTIAL_INVALID'
    | 'AI_ENDPOINT_FORBIDDEN'
    | 'AI_TRANSPORT_FORBIDDEN'
    | 'AI_ROUTE_UNAVAILABLE'
    | 'AI_MODEL_REQUIRED';
};
export type TransportRoute = Pick<
  FrozenRoute,
  'authMode' | 'transportMode' | 'apiTrustProfile'
>;
export type PersonalConnection = Omit<SavedProviderOverride, 'model'> &
  TransportRoute & {
    source: 'user_override';
    profileId?: string;
    profileRevision: string;
    credentialGeneration: string;
  };
export type ProfileRow = {
  user_id: string;
  profile_id?: string | null;
  revision: string;
  provider_override: SavedProviderOverride | null;
  transport_mode: 'direct' | 'global_proxy';
  credential_generation: string;
  secret_envelope: Envelope | null;
};
export type AiProfileType = 'generative' | 'embedding';
export function supportsEmbeddingProvider(
  provider: ProviderOverride['provider'] | undefined,
) {
  return (
    provider === 'openai-compatible' || provider === 'cloudflare-workers-ai'
  );
}
export type AiRouteSelection =
  | { source: 'system' }
  | { source: 'profile'; profileId: string }
  | { source: 'shared'; grantId: string };
export type FrozenRoute = {
  source: 'server_default' | 'user_override';
  selection?: AiRouteSelection;
  provider: ProviderOverride['provider'];
  model: string;
  baseUrl: string;
  accountId?: string;
  authMode: ProviderOverride['authMode'];
  transportMode: 'direct' | 'global_proxy';
  apiTrustProfile: string;
  requestProfile?: { tokenParameter: 'max_tokens' | 'max_completion_tokens' };
  proxyLabel?: string;
  credentialGeneration: string;
  budgetScope: string;
  fingerprint: string;
  configFingerprint: string;
  profileRevision: string;
  limits: typeof AI_LIMITS & { attemptTimeoutSeconds: number };
};
export type JobRow = {
  id: string;
  board_id: string;
  owner_id: string;
  command_id: string;
  enqueue_revision: string;
  board_lifecycle_generation?: string;
  route_source: FrozenRoute['source'];
  quota_policy: QuotaPolicy;
  quota_date: string | Date | null;
  quota_zone: string | null;
  quota_day_start: Date | null;
  quota_day_end: Date | null;
  route_fingerprint: string;
  profile_revision: string;
  route_snapshot: FrozenRoute;
  input_snapshot: string | null;
  input_digest: string | null;
  credential_envelope: Envelope | null;
  digest_version: string;
  prompt_version: string;
  state: JobState;
  created_at: Date;
  deadline_at: Date;
  next_attempt_at: Date;
  attempt_count: number;
  first_attempt_intent_at: Date | null;
  attempt_started_at: Date | null;
  lease_owner: string | null;
  lease_until: Date | null;
  fence: string;
  terminal_at: Date | null;
  outcome_code: string | null;
};
export type ResultRow = {
  board_id: string;
  generation_id: string;
  source_digest: string;
  confirmed_source_digest: string | null;
  digest_version: string;
  prompt_version: string;
  result_schema_version: string;
  text: string;
  generated_at: Date;
  provider: string;
  model: string;
  edited_text: string | null;
  edited_result_schema_version: string | null;
  content_revision: string;
  edited_at: Date | null;
  edited_by: string | null;
};
export type DayBounds = {
  localDate: string;
  timeZone: string;
  start: string;
  end: string;
};
export type SendPermit = {
  jobId: string;
  workerId: string;
  fence: string;
  input: string;
  route: FrozenRoute;
  credentials: { apiKey?: string; proxy?: unknown };
  deadlineAt: string;
};
export type ExecutionOutcome =
  | { kind: 'success'; text: string }
  | {
      kind: 'definiteRetry';
      notBefore: string;
      retryAfterMs?: number;
      code: string;
    }
  | { kind: 'permanent'; code: string }
  | { kind: 'unknown'; code: string };
export interface ExecutorPreparation {
  dispose(): void;
}
export interface SummaryExecutor {
  preflight(
    route: FrozenRoute,
    input: string,
    signal?: AbortSignal,
  ): Promise<ExecutorPreparation | void>;
  execute(
    permit: SendPermit,
    signal: AbortSignal,
    preparation?: ExecutorPreparation,
  ): Promise<ExecutionOutcome>;
}
export type Clock = { now(db: PoolClient): Promise<string> };
