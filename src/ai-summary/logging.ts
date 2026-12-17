import { cloudflareProjection } from './adapters';
import type { FrozenRoute } from './types';
import { AI_LIMITS } from './types';
import { safeOutcomeCode } from './errors';

type Provider = FrozenRoute['provider'];
const EVENTS = new Set([
  'ai_attempt_started',
  'ai_provider_response',
  'ai_attempt_finished',
]);
const PROVIDERS = new Set([
  'openai-compatible',
  'anthropic',
  'cloudflare-workers-ai',
]);
const STAGES = new Set(['preflight', 'intent', 'response', 'finish']);
const CODES = new Set([
  'AI_SEND_INTENT_COMMITTED',
  'AI_RESPONSE_ACCEPTED',
  'AI_JOB_SUCCEEDED_OBSERVED',
  'AI_RETRY_SCHEDULED',
  'AI_FINISH_NOT_RECORDED',
]);
const SHAPE = {
  projectionReason: [
    'none',
    'result_not_object',
    'choices_not_array',
    'choice_count_invalid',
    'choice_not_object',
    'message_not_object',
    'dual_text_invalid',
    'dual_text_conflict',
  ],
  json: ['object', 'invalid', 'other'],
  payload: ['object', 'missing', 'other'],
  success: ['true', 'false', 'missing', 'invalid'],
  errors: ['empty_array', 'nonempty_array', 'missing', 'invalid'],
  text: ['nonempty', 'empty', 'missing', 'invalid'],
  toolCalls: ['absent', 'null', 'empty_array', 'nonempty_array', 'invalid'],
  finishReason: [
    'missing',
    'null',
    'stop',
    'length',
    'tool_calls',
    'content_filter',
    'end_turn',
    'max_tokens',
    'stop_sequence',
    'other',
  ],
} as const;
const USAGE = ['promptTokens', 'completionTokens', 'totalTokens'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type LogField = string | number | undefined;
type LogDetails = Record<string, LogField>;
type WorkerEvent = Record<string, LogField | LogDetails>;

const SUMMARY_LABELS: Record<string, string> = {
  ai_attempt_started: 'Attempt started',
  ai_provider_response: 'Provider response',
  ai_attempt_finished: 'Attempt finished',
};
const ANALYTICS_LABELS: Record<string, string> = {
  queue: 'Job claimed',
  stage: 'Stage',
  cache: 'Embedding cache',
  request: 'Provider request',
  failure: 'Job failed',
};

function displayField(key: string, value: string | number): string {
  if (typeof value !== 'number') return `${key}=${value}`;
  if (key === 'at' || key === 'enqueuedAt')
    return `${key}=${new Date(value).toISOString()}`;
  if (key === 'durationMs') return `duration=${value} ms`;
  return `${key}=${value}`;
}

// Render only diagnostics already selected by the worker, never provider data.
export function writeAiWorkerEvent(event: WorkerEvent): void {
  try {
    if (process.env.OHMYRETRO_AI_LOG_FORMAT !== 'text') {
      console.info(JSON.stringify(event));
      return;
    }
    const { event: name, kind, ...details } = event;
    const analytics = name === 'ai_analytics';
    const area = analytics ? 'AI analytics' : 'AI summary';
    const labels = analytics ? ANALYTICS_LABELS : SUMMARY_LABELS;
    const key = analytics ? kind : name;
    const title = typeof key === 'string' ? labels[key] : undefined;
    const fields: string[] = [];
    for (const [key, value] of Object.entries(details)) {
      if (value === undefined) continue;
      if (typeof value === 'object') {
        const nested = Object.entries(value)
          .filter(
            (entry): entry is [string, string | number] =>
              entry[1] !== undefined,
          )
          .map(([field, item]) => displayField(field, item));
        if (nested.length) fields.push(`${key}: ${nested.join(', ')}`);
      } else {
        fields.push(displayField(key, value));
      }
    }
    console.info([`[${area}] ${title ?? 'Diagnostic'}`, ...fields].join(' | '));
  } catch {
    /* A diagnostic output failure must not change the result of a job. */
  }
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function integer(value: unknown, maximum: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= maximum
  );
}
export function diagnosticCode(value: unknown): string {
  return typeof value === 'string' &&
    (CODES.has(value) || safeOutcomeCode(value) === value)
    ? value
    : 'AI_GENERATION_FAILED';
}
export function elapsed(start: number): number {
  return Math.min(86400000, Math.max(0, Math.floor(performance.now() - start)));
}
// Deliberately rebuild every level: no spread of provider, route or Error data.
// Logging, including a broken stdout, must never change a job's outcome.
export function logAiDiagnostic(input: unknown): void {
  try {
    const value = object(input);
    if (
      !value ||
      typeof value.event !== 'string' ||
      !EVENTS.has(value.event) ||
      typeof value.provider !== 'string' ||
      !PROVIDERS.has(value.provider) ||
      typeof value.stage !== 'string' ||
      !STAGES.has(value.stage)
    )
      return;
    const out: WorkerEvent = {
      event: value.event,
      provider: value.provider,
      stage: value.stage,
    };
    if (
      typeof value.jobId === 'string' &&
      value.jobId.length === 36 &&
      UUID.test(value.jobId)
    )
      out.jobId = value.jobId;
    if (integer(value.durationMs, 86400000)) out.durationMs = value.durationMs;
    if (value.code !== undefined) out.code = diagnosticCode(value.code);
    if (integer(value.httpStatus, 599) && value.httpStatus >= 100)
      out.httpStatus = value.httpStatus;
    const response = object(value.response);
    if (response) {
      const shape: LogDetails = {};
      for (const key of Object.keys(SHAPE) as (keyof typeof SHAPE)[]) {
        const field = response[key];
        if (
          typeof field === 'string' &&
          (SHAPE[key] as readonly string[]).includes(field)
        )
          shape[key] = field;
      }
      for (const key of USAGE)
        if (integer(response[key], 1000000000)) shape[key] = response[key];
      out.response = shape;
    }
    writeAiWorkerEvent(out);
  } catch {
    /* Best-effort diagnostics never alter execution or expose errors. */
  }
}
function arrayShape(value: unknown) {
  return value === undefined
    ? 'missing'
    : Array.isArray(value)
      ? value.length
        ? 'nonempty_array'
        : 'empty_array'
      : 'invalid';
}
function toolShape(value: unknown) {
  return value === undefined
    ? 'absent'
    : value === null
      ? 'null'
      : arrayShape(value);
}
function textShape(value: unknown) {
  return value === undefined
    ? 'missing'
    : typeof value === 'string'
      ? value.trim()
        ? 'nonempty'
        : 'empty'
      : 'invalid';
}
// Read only shape and bounded counters; no body/key/name/message becomes a field.
export function responseShape(
  provider: Provider,
  bytes: Buffer,
): Record<string, unknown> {
  try {
    if (bytes.length > AI_LIMITS.maxResponseBytes) return { json: 'invalid' };
    const root = object(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    );
    if (!root) return { json: 'other' };
    const choice = Array.isArray(root.choices) ? object(root.choices[0]) : null;
    const cf =
      provider === 'cloudflare-workers-ai'
        ? cloudflareProjection(root.result)
        : null;
    const payload =
      provider === 'cloudflare-workers-ai'
        ? cf!.payload
        : provider === 'openai-compatible'
          ? object(choice?.message)
          : root;
    const rawPayload =
      provider === 'cloudflare-workers-ai'
        ? root.result
        : provider === 'openai-compatible'
          ? choice?.message
          : root;
    const usage = object(
      provider === 'cloudflare-workers-ai' ? cf!.usage : root.usage,
    );
    const finish =
      provider === 'cloudflare-workers-ai'
        ? cf!.finish
        : provider === 'openai-compatible'
          ? choice?.finish_reason
          : root.stop_reason;
    let text =
      provider === 'cloudflare-workers-ai' ? cf!.text : payload?.content;
    let tools = cf ? cf.tools : payload?.tool_calls;
    if (provider === 'anthropic' && Array.isArray(root.content)) {
      const blocks = root.content.map(object);
      text = blocks.every(
        (b) => b?.type === 'text' && typeof b.text === 'string',
      )
        ? blocks.some((b) => (b!.text as string).trim())
          ? 'present'
          : ''
        : {};
      tools = blocks.some((b) => b?.type === 'tool_use') ? [true] : undefined;
    }
    const out: Record<string, unknown> = {
      json: 'object',
      ...(cf ? { projectionReason: cf.reason } : {}),
      payload: payload
        ? 'object'
        : rawPayload === undefined
          ? 'missing'
          : 'other',
      success:
        root.success === undefined
          ? 'missing'
          : root.success === true
            ? 'true'
            : root.success === false
              ? 'false'
              : 'invalid',
      errors: arrayShape(root.errors),
      text: textShape(text),
      toolCalls: toolShape(tools),
      finishReason:
        finish === undefined
          ? 'missing'
          : finish === null
            ? 'null'
            : typeof finish === 'string' &&
                (SHAPE.finishReason as readonly string[]).includes(finish) &&
                !['missing', 'null', 'other'].includes(finish)
              ? finish
              : 'other',
    };
    for (const [key, value] of [
      ['promptTokens', usage?.prompt_tokens ?? usage?.input_tokens],
      ['completionTokens', usage?.completion_tokens ?? usage?.output_tokens],
      ['totalTokens', usage?.total_tokens],
    ] as const)
      if (integer(value, 1000000000)) out[key] = value;
    return out;
  } catch {
    return { json: 'invalid' };
  }
}
