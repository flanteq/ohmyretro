import { parseLifecycleGeneration } from '../trash/board-lifecycle';
import { InputError, object } from '../../common/runtime-validation';
import type { SummaryPresentation } from '../../ai-summary/document';

export const EXPORT_LIMITS = Object.freeze({
  columns: 100,
  cards: 5000,
  comments: 10000,
  votes: 250000,
  actionItems: 200,
  participants: 10000,
  sourceBytes: 2 * 1024 * 1024,
  outputBytes: 10 * 1024 * 1024,
  pages: 200,
  workerHeapMb: 128,
  renderMs: 20000,
  requestMs: 30000,
});
export type ExportOptions = {
  expectedLifecycleGeneration?: string;
  format: 'pdf' | 'markdown';
  includeAuthors: boolean;
  includeAiSummary?: boolean;
  locale: 'ru' | 'en';
};
export function exportOptions(value: unknown): ExportOptions {
  object(value);
  if (
    Object.keys(value).some(
      (key) =>
        ![
          'format',
          'includeAuthors',
          'includeAiSummary',
          'locale',
          'expectedLifecycleGeneration',
        ].includes(key),
    ) ||
    !['pdf', 'markdown'].includes(value.format as string) ||
    (value.includeAuthors !== undefined &&
      typeof value.includeAuthors !== 'boolean') ||
    (value.includeAiSummary !== undefined &&
      typeof value.includeAiSummary !== 'boolean') ||
    (value.locale !== undefined &&
      !['ru', 'en'].includes(value.locale as string))
  )
    throw new InputError();
  const expectedLifecycleGeneration = parseLifecycleGeneration(
    value.expectedLifecycleGeneration,
  );
  return {
    ...(expectedLifecycleGeneration === undefined
      ? {}
      : { expectedLifecycleGeneration }),
    format: value.format as ExportOptions['format'],
    includeAuthors: value.includeAuthors !== false,
    includeAiSummary: value.includeAiSummary !== false,
    locale: (value.locale ?? 'ru') as ExportOptions['locale'],
  };
}
export type ReportComment = { text: string; created: string; author?: string };
export type ReportCard = {
  text: string;
  created: string;
  votes: number;
  author?: string;
  comments: ReportComment[];
  children: ReportCard[];
};
export type BoardReport = {
  aiSummary?: Pick<SummaryPresentation, 'text'> &
    Partial<Pick<SummaryPresentation, 'contentFormat' | 'document'>> & {
      generatedAt: string;
      edited?: boolean;
      sourceFormat?: string;
      editedAt?: string | null;
    };
  participants: string[];
  participantsMayBeIncomplete: boolean;
  actionItems?: ReportActionItem[];
  title: string;
  created: string;
  captured: string;
  phase: 'closed';
  columns: { name: string; cards: ReportCard[] }[];
};
export type ReportActionItem = {
  title: string;
  description: string;
  status: 'open' | 'in_progress' | 'done' | 'cancelled';
  assignee: string | null;
  dueDate: string | null;
};
export type FrozenReport = {
  lifecycleGeneration?: string;
  report: BoardReport;
  revision: string;
  timeZone?: string;
};
export function assertExportActive(signal: AbortSignal) {
  if (signal.aborted)
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error('EXPORT_UNAVAILABLE');
}
export function disposition(title: string, format: ExportOptions['format']) {
  const extension = format === 'pdf' ? 'pdf' : 'md';
  const safe =
    Array.from(
      title
        .replace(/[\p{Cc}/\\:"<>|?*\u202a-\u202e\u2066-\u2069]/gu, '')
        .trim(),
    )
      .slice(0, 80)
      .join('')
      .replace(/[. ]+$/g, '') || 'retro-report';
  const encoded = encodeURIComponent(
    Buffer.from(`${safe}.${extension}`, 'utf8').toString('utf8'),
  ).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="retro-report.${extension}"; filename*=UTF-8''${encoded}`;
}
