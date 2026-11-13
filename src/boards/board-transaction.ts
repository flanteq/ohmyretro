import { PoolClient } from 'pg';

export type BoardTransaction = {
  client: PoolClient;
  board: any;
};
