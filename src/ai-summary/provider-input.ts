import { AiSummaryError } from './errors';
import { AI_LIMITS } from './types';

export const SUMMARY_PROVIDER_INPUT_VERSION = 'summary-provider-input-v1';

function invalid(): never {
  throw new AiSummaryError('AI_CONTEXT_INVALID');
}
function tuple(value: unknown, width: number): unknown[] {
  if (!Array.isArray(value) || value.length !== width) return invalid();
  return value;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > AI_LIMITS.maxInputBytes / 32)
    return invalid();
  return value;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || value.includes('\0')) return invalid();
  return value;
}
function id(value: unknown): string {
  const result = text(value);
  if (!result || Buffer.byteLength(result) > 256) return invalid();
  return result;
}
function integer(value: unknown, minimum = Number.MIN_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum)
    return invalid();
  return value as number;
}

// This projection is transport-only. Stored canonical bytes and their digest
// remain cards-counts-v2, including when an older saved result is read.
export function providerInput(input: string): string {
  if (!input || Buffer.byteLength(input) > AI_LIMITS.maxInputBytes)
    throw new AiSummaryError('AI_CONTEXT_TOO_LARGE');
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return invalid();
  }
  const source = tuple(parsed, 4);
  if (source[0] !== 'cards-counts-v2') return invalid();
  const columnIds = new Set<string>();
  const columns = list(source[1]).map((value) => {
    const row = tuple(value, 3);
    const column = {
      id: id(row[0]),
      name: text(row[1]),
      position: integer(row[2]),
      cardCount: 0,
    };
    if (columnIds.has(column.id)) return invalid();
    columnIds.add(column.id);
    return column;
  });
  const columnById = new Map(columns.map((column) => [column.id, column]));
  const cardIds = new Set<string>();
  const cards = list(source[2]).map((value) => {
    const row = tuple(value, 5);
    const card = {
      id: id(row[0]),
      createdAt: text(row[1]),
      text: text(row[2]),
      columnId: id(row[3]),
      parentId: row[4] === null ? null : id(row[4]),
    };
    // Preserve PostgreSQL's microseconds verbatim; never round via Date.
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(card.createdAt) ||
      cardIds.has(card.id) ||
      !columnIds.has(card.columnId)
    )
      return invalid();
    cardIds.add(card.id);
    columnById.get(card.columnId)!.cardCount++;
    return card;
  });
  const cardById = new Map(cards.map((card) => [card.id, card]));
  for (const card of cards) {
    if (card.parentId === null) continue;
    const parent = cardById.get(card.parentId);
    if (
      !parent ||
      parent.id === card.id ||
      parent.parentId !== null ||
      parent.columnId !== card.columnId
    )
      return invalid();
  }
  const engagementIds = new Set<string>();
  const engagement = list(source[3]).map((value) => {
    const row = tuple(value, 3);
    const entry = {
      cardId: id(row[0]),
      voteCount: integer(row[1], 0),
      commentCount: integer(row[2], 0),
    };
    const card = cardById.get(entry.cardId);
    if (!card || card.parentId !== null || engagementIds.has(entry.cardId))
      return invalid();
    engagementIds.add(entry.cardId);
    return entry;
  });
  if (
    cards.some((card) => card.parentId === null && !engagementIds.has(card.id))
  )
    return invalid();
  const result = JSON.stringify({
    schemaVersion: SUMMARY_PROVIDER_INPUT_VERSION,
    columns,
    cards,
    engagement,
  });
  if (Buffer.byteLength(result) > AI_LIMITS.maxInputBytes)
    throw new AiSummaryError('AI_CONTEXT_TOO_LARGE');
  return result;
}
