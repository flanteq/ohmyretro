import type { CommandInput } from '../boards/board-command.types';
import type { BoardRole, RetroPhase } from '../boards/boards.policy';
import type { COLUMN_COLORS } from '../columns/column-colors';
export const ACTION_ITEM_STATUSES = [
  'open',
  'in_progress',
  'done',
  'cancelled',
] as const;
export type ActionItemStatus = (typeof ACTION_ITEM_STATUSES)[number];
export const ACTION_ITEM_LIMITS = {
  count: 200,
  textBytes: 512 * 1024,
  title: 200,
  description: 8000,
} as const;
export type ActionItemCore = {
  id: string;
  boardId: string;
  sourceCardId: string | null;
  title: string;
  description: string;
  assigneeId: string | null;
  dueDate: string | null;
  status: ActionItemStatus;
  version: string;
  createdAt: string;
  updatedAt: string;
};
export type AssigneeLabel = { id: string; name: string; discriminator: string };
export type ActionItemCommon = ActionItemCore & {
  assignee: AssigneeLabel | null;
};
export type ActionItemCapabilities = {
  canEditMetadata: boolean;
  canDelete: boolean;
  allowedStatuses: ActionItemStatus[];
};
export type ActionItemViewer = ActionItemCommon & {
  capabilities: ActionItemCapabilities;
};
export type ActionItemSourceCard = {
  id: string;
  text: string;
  columnName: string;
  columnColor: (typeof COLUMN_COLORS)[number] | null;
};
export type PersonalActionItemQuery = {
  page: number;
  filter: 'all' | 'overdue' | 'unfinished';
  sort: 'retro_date' | 'deadline';
};
export type PersonalActionItemDashboardQuery = Omit<
  PersonalActionItemQuery,
  'filter'
> & {
  view: 'dashboard';
  filter: 'all' | 'overdue' | ActionItemStatus;
};
export type PersonalActionItemCounts = Record<
  PersonalActionItemDashboardQuery['filter'],
  number
>;
export type PersonalActionItemSectionsQuery = {
  view: 'sections';
  tasksFilter: 'unfinished' | 'all' | ActionItemStatus;
  sort: PersonalActionItemQuery['sort'];
  overduePage: number;
  tasksPage: number;
};
export type Metadata = Pick<
  ActionItemCore,
  'title' | 'description' | 'assigneeId' | 'dueDate'
>;
export type ActionItemCommand = CommandInput & {
  boardId: string;
  actionItemId?: string;
  sourceCardId?: string | null;
  title?: string;
  description?: string;
  assigneeId?: string | null;
  dueDate?: string | null;
  expectedVersion?: string;
  status?: ActionItemStatus;
  patch?: Partial<Metadata>;
  confirmed?: true;
};
export type ActionItemOperation =
  | 'action-item:create'
  | 'action-item:update'
  | 'action-item:delete'
  | 'action-item:status:set';
export type DeleteConfirmation = CommandInput & {
  expectedRevision?: string;
  confirmedActionItemsTotal?: number;
};
export type PersonalActionItemRow = {
  id: string;
  source_board_id: string;
  source_card_id: string | null;
  title: string;
  description: string;
  assignee_id: string;
  due_date: string | null;
  status: ActionItemStatus;
  wire_version: string;
  created_at: string;
  updated_at: string;
  assignee_name: string;
  viewer_role: BoardRole;
  board_name: string;
  board_phase: RetroPhase;
  board_lifecycle_generation?: string;
  board_anonymous: boolean;
  board_created_at: string;
  is_guest: boolean;
};
export type PersonalActionItemSectionRow = {
  section: 'overdue' | 'tasks';
  total: number;
  active_total: number;
  page: number;
  pages: number;
  items: PersonalActionItemRow[];
  today_utc: string;
  today: string;
};
