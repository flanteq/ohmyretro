export type BoardClient = {
  id: string;
  name: string;
  avatarUrl: string | null;
  boardId: string;
  role: string;
  sockets: Set<string>;
  status: 'online' | 'idle';
  disconnectTimer?: NodeJS.Timeout;
  disconnectSession?: string;
};

import type { BoardRole, RetroPhase } from './boards.policy';
import type { CleanupRef } from './board-command.types';

export type BoardTimer = {
  duration_minutes: number;
  started_at: Date | string | null;
  is_running: boolean;
};
// LEFT JOIN + json_build_object yields an object of nulls when no timer exists.
export type BoardTimerSnapshot =
  | BoardTimer
  | {
      duration_minutes: null;
      started_at: null;
      is_running: null;
    };
export type BoardTimerRow = BoardTimer & { board_id: string };
export type BoardRow = import('./board-visibility').BoardVisibility & {
  anonymous: boolean;
  timer_auto_transition: boolean;
  id: string;
  series_id?: string | null;
  series?: import('./series/types').SeriesSummary | null;
  name: string;
  created_at: Date;
  phase: RetroPhase;
  max_likes: number | null;
  password_hash: string | null;
  is_guest: boolean;
  expires_at: Date | null;
  last_activity_at: Date;
  commit_revision: string;
  trashed_at?: Date | string | null;
  trash_purge_at?: Date | string | null;
  trashed_by?: string | null;
  lifecycle_generation?: string;
};
export type BoardPhaseState = Pick<
  BoardRow,
  | 'id'
  | 'name'
  | 'phase'
  | 'max_likes'
  | 'created_at'
  | 'is_guest'
  | 'expires_at'
  | 'hide_ideas'
  | 'hide_votes'
  | 'anonymous'
  | 'timer_auto_transition'
> & {
  commit_revision?: string;
  last_activity_at?: Date;
  timers?: BoardTimer | null;
};
export type BoardWithTimer = BoardRow & { timers: BoardTimerSnapshot | [] };
export type BoardListRow = BoardRow & {
  actionItemsTotal?: number;
  actionItemsOpen?: number;
  actionItemsDone?: number;
  owner_id: string | null;
  owner_name: string | null;
  columns_count: string;
  cards_count: string;
  members_count: string;
  role: BoardRole;
};
export type CommandRefs = {
  previousBoardId?: string;
  seriesId?: string;
  actionItemId?: string;
  boardId?: string;
  cardId?: string;
  commentId?: string;
};
export type CommandReceipt = {
  lifecycle_generation?: string | null;
  result_lifecycle_generation?: string | null;
  actor_id: string;
  scope: string;
  operation: string;
  command_id: string;
  issued_at: string;
  fingerprint: string;
  accepted_at: Date;
  expires_at: Date;
  board_id: string | null;
  commit_revision: string | null;
  changed: boolean;
  refs: CommandRefs;
  cleanup: CleanupRef[];
};
