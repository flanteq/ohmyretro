import type { BoardRole, RetroPhase } from '../boards.policy';
import type { CommandInput } from '../board-command.types';
export type SeriesSummary = { id: string; name: string };
export type MySeriesEntry = SeriesSummary & {
  boardId: string;
  accessibleMeetingCount: number;
  isOwner: boolean;
  analyticsReportAvailable?: boolean;
  analyticsJobStatus?: 'queued' | 'running' | 'failed' | null;
};
export type ContinuationCapability = {
  canContinue: boolean;
  unavailableReason: null | 'guest' | 'role' | 'phase';
};
export function continuationCapability(
  board: { is_guest: boolean; phase: RetroPhase },
  role: BoardRole | null,
): ContinuationCapability {
  const unavailableReason = board.is_guest
    ? 'guest'
    : role !== 'owner' && role !== 'moderator'
      ? 'role'
      : board.phase !== 'closed'
        ? 'phase'
        : null;
  return { canContinue: unavailableReason === null, unavailableReason };
}
export type ContinueInput = CommandInput & {
  expectedContinuationVersion: string;
  board: {
    name: string;
    hide_ideas?: boolean;
    hide_votes?: boolean;
    anonymous?: boolean;
    columns: { name: string; color: string }[];
    access: { mode: 'public' } | { mode: 'protected'; password: string };
  };
  seriesName?: string;
};
