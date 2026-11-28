export type SourceFormat =
  | 'plain_text'
  | 'limited_markdown_v1'
  | 'limited_markdown_edit_v2';
export type SummaryRun = { type: 'text' | 'strong'; text: string };
export type SummaryParagraph = { type: 'paragraph'; runs: SummaryRun[] };
export type SummaryHeading = {
  type: 'heading';
  level: 1 | 2 | 3;
  runs: SummaryRun[];
};
export type SummaryList = {
  type: 'list';
  ordered: boolean;
  start: number;
  items: { blocks: (SummaryParagraph | SummaryList)[] }[];
};
export type SummaryDocument = {
  version: 'summary-document-v1';
  blocks: (SummaryHeading | SummaryParagraph | SummaryList)[];
};
export type SummaryPresentation = {
  text: string;
  contentFormat: 'plain_text' | 'markdown';
  document: SummaryDocument | null;
};

export const SUMMARY_MARKDOWN_PROMPT_VERSION: string;
export const SUMMARY_MARKDOWN_SCHEMA_VERSION: string;
export const SUMMARY_EDIT_SCHEMA_VERSION: 'limited-markdown-edit-v2';
export const SUMMARY_PLAIN_SCHEMA_VERSION: string;
export const SUMMARY_DOCUMENT_LIMITS: Readonly<{
  nodes: number;
  listDepth: number;
  parserNesting: number;
  orderedStart: number;
}>;
export function withinTextLimit(source: string): boolean;
export function sourceFormat(schema?: string): SourceFormat;
export function sourceSchema(format: SourceFormat): string;
export function parseSummaryMarkdown(source: string): SummaryDocument | null;
export function parseSummaryEditV2(source: string): SummaryDocument | null;
export function parseSummarySource(
  source: string,
  format: SourceFormat,
): SummaryDocument | null;
export function normalizeSummaryDocument(
  document: unknown,
): SummaryDocument | null;
export function serializeSummaryEditV2(document: unknown): string | null;
export function renderSummaryPlainText(document: SummaryDocument): string;
export function renderSummaryMarkdown(
  document: SummaryDocument,
  headingOffset?: number,
): string;
export function presentSummary(
  source: string,
  schema?: string,
): SummaryPresentation;
export function normalizeSummaryResult(
  source: string,
  promptVersion: string,
): { text: string; resultSchemaVersion: string };
export function renderSummaryEditMarkdown(
  document: SummaryDocument,
  headingOffset?: number,
): string;
