import { PoolClient } from 'pg';
import type { BoardRow } from './boards.types';

export type BoardTransaction = {
  client: PoolClient;
  board: BoardRow;
};
