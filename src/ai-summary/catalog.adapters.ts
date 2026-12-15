import { TextDecoder } from 'node:util';
import { AiSummaryError } from './errors';
import { CATALOG_LIMITS, type CatalogModel } from './catalog.types';
import type { PersonalConnection } from './types';

const unavailable = () => new AiSummaryError('AI_CATALOG_UNAVAILABLE');
const controls = (value: string) =>
  [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
const openAiEmbeddingIds = new Set([
  'text-embedding-3-small',
  'text-embedding-3-large',
  'text-embedding-ada-002',
]);

function advertisesEmbedding(row: Record<string, unknown> | null) {
  const outputs = record(row?.architecture)?.output_modalities;
  return Array.isArray(outputs)
    ? outputs.includes('embeddings')
    : row?.type === 'embedding';
}

export function catalogEndpoint(connection: PersonalConnection): URL {
  if (connection.provider === 'cloudflare-workers-ai') {
    if (
      !connection.accountId ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(connection.accountId) ||
      connection.baseUrl !==
        `https://api.cloudflare.com/client/v4/accounts/${connection.accountId}/ai/run`
    )
      throw unavailable();
    return new URL(
      `https://api.cloudflare.com/client/v4/accounts/${connection.accountId}/ai/models/search`,
    );
  }
  return new URL(connection.baseUrl.replace(/\/$/, '') + '/models');
}
export function catalogQuery(
  provider: PersonalConnection['provider'],
  page: number,
  cursor?: string,
) {
  if (!Number.isInteger(page) || page < 1 || page > CATALOG_LIMITS.pages)
    throw unavailable();
  const query = new URLSearchParams();
  if (provider === 'anthropic') {
    query.set('limit', String(CATALOG_LIMITS.pageSize));
    if (cursor !== undefined) {
      if (
        !cursor ||
        Buffer.byteLength(cursor) > CATALOG_LIMITS.cursorBytes ||
        controls(cursor)
      )
        throw unavailable();
      query.set('after_id', cursor);
    }
  } else if (provider === 'cloudflare-workers-ai') {
    query.set('page', String(page));
    query.set('per_page', String(CATALOG_LIMITS.pageSize));
    query.set('task', 'Text Generation');
  }
  return query;
}
function validId(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    !!v.trim() &&
    Buffer.byteLength(v) <= 256 &&
    !controls(v)
  );
}
function runnable(v: unknown): v is string {
  return (
    validId(v) &&
    /^@[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(v) &&
    !v.split('/').some((x) => x === '.' || x === '..')
  );
}
function label(v: unknown) {
  return typeof v === 'string' &&
    !!v.trim() &&
    [...v].length <= 256 &&
    !/[\p{Cc}]/u.test(v)
    ? v
    : undefined;
}
function requiresPaid(properties: unknown): boolean | undefined {
  if (!Array.isArray(properties)) return undefined;
  const values = properties
    .map(record)
    .filter((p) => p?.property_id === 'require_workers_paid')
    .map((p) => p?.value);
  if (values.some((v) => v === true || v === 'true')) return true;
  if (values.some((v) => v === false || v === 'false')) return false;
  return undefined;
}
export type CatalogPage = {
  models: CatalogModel[];
  invalid: boolean;
  allInvalid: boolean;
  more: boolean;
  cursor?: string;
};
export function parseCatalogPage(
  provider: PersonalConnection['provider'],
  body: Buffer,
  page: number,
  embedding?: { officialOpenAi: boolean },
): CatalogPage {
  if (body.length > CATALOG_LIMITS.pageBytes) throw unavailable();
  let root: Record<string, unknown> | null;
  try {
    root = record(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)),
    );
  } catch {
    throw unavailable();
  }
  if (!root) throw unavailable();
  const cf = provider === 'cloudflare-workers-ai',
    items = cf ? root.result : root.data;
  if ((cf && root.success !== true) || !Array.isArray(items))
    throw unavailable();
  let invalid = false;
  let validIdFound = false;
  const models: CatalogModel[] = [];
  // Response bytes bound raw entries; normalized collection has a separate cap.
  for (const item of items) {
    const row = record(item);
    const id = cf
      ? runnable(row?.name)
        ? row.name
        : runnable(row?.id)
          ? row.id
          : undefined
      : row?.id;
    if (!validId(id)) {
      invalid = true;
      continue;
    }
    validIdFound = true;
    if (
      embedding &&
      !(embedding.officialOpenAi
        ? openAiEmbeddingIds.has(id)
        : advertisesEmbedding(row))
    )
      continue;
    const display = label(
      provider === 'anthropic' ? row?.display_name : cf ? undefined : row?.name,
    );
    const paid = cf ? requiresPaid(row?.properties) : undefined;
    models.push({
      id,
      ...(display ? { label: display } : {}),
      ...(paid !== undefined ? { requiresPaid: paid } : {}),
    });
    if (models.length > CATALOG_LIMITS.models) {
      invalid = true;
      break;
    }
  }
  let more = false,
    cursor: string | undefined;
  if (provider === 'anthropic') {
    if (typeof root.has_more !== 'boolean') throw unavailable();
    more = root.has_more;
    if (more) {
      if (
        typeof root.last_id !== 'string' ||
        !root.last_id ||
        Buffer.byteLength(root.last_id) > CATALOG_LIMITS.cursorBytes ||
        controls(root.last_id)
      )
        throw unavailable();
      cursor = root.last_id;
    }
  } else if (cf) {
    const info = record(root.result_info);
    if (info?.page !== undefined && info.page !== page) throw unavailable();
    if (info?.total_pages !== undefined) {
      if (
        !Number.isSafeInteger(info.total_pages) ||
        Number(info.total_pages) < 0
      )
        throw unavailable();
      more = page < Number(info.total_pages);
    } else if (info?.total_count !== undefined) {
      const perPage = info.per_page ?? CATALOG_LIMITS.pageSize;
      if (
        !Number.isSafeInteger(info.total_count) ||
        Number(info.total_count) < 0 ||
        !Number.isSafeInteger(perPage) ||
        Number(perPage) < 1 ||
        Number(perPage) > CATALOG_LIMITS.pageSize
      )
        throw unavailable();
      // Cloudflare can return a short page while later pages still exist.
      more = page < Math.ceil(Number(info.total_count) / Number(perPage));
    } else more = items.length >= CATALOG_LIMITS.pageSize;
  }
  return {
    models,
    invalid,
    allInvalid: items.length > 0 && !validIdFound,
    more,
    ...(cursor ? { cursor } : {}),
  };
}
