import type { CardEdit } from '../src/boards/card-edit-locks';

export type TestCommandAck = {
  ok: boolean;
  status?: string;
  message?: string;
  code?: string;
  replayed?: boolean;
  needsSync?: boolean;
  result?: { refs: { cardId?: string; commentId?: string } };
  edit?: CardEdit;
};
export type TestSnapshot = {
  subscriptionId: string;
  joinRequestId: string;
  epoch: string;
  revision: number;
  board: { phase: string };
  cards: unknown[];
  ownEdit: Pick<CardEdit, 'cardId' | 'editId'> | null;
};
export type TestFrame = {
  changes: { event: string; payload: unknown }[];
};
export type TestEvents = {
  connect: undefined;
  'board:state': TestSnapshot;
  'event:card:group': { extraData: { toParent: { children: string } } };
  'event:card:move': { extraData: { fromParent: { children: string } } };
  'event:card:delete': { card: { id: string } };
  'event:comment:create': { comment: { text: string } };
  'event:role:set': unknown;
  'event:card:editing': unknown;
  'state:board:phase': { phase: string };
  'event:board:delete': { boardId: string };
};
