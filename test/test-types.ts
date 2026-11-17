import type { AuthUser } from '../src/auth/auth.context';
import type { BoardsGateway } from '../src/boards/boards.gateway';
import type { BoardClient } from '../src/boards/boards.types';
import type { CardEditLocks } from '../src/boards/card-edit-locks';
import type { BoardCoordinator } from '../src/boards/board-coordinator';
import type { BoardCapacity } from '../src/boards/board-capacity';

export type FixtureActor = AuthUser;
export type FixtureBoard = { id: string; columns: string[] };
export type FixtureSocketData =
  import('../src/boards/boards.gateway').BoardSocketData;
export type FixtureSocket =
  import('../src/boards/boards.gateway').BoardSocket & {
    id: string;
    data: FixtureSocketData & {
      user: import('../src/auth/auth.context').AuthUserExtended;
    };
  };

// Unit fixtures intentionally provide only the collaborators used by a scenario.
// The assertion lives at the injection boundary; mocks retain their inferred types.
export function stub<T>(value: unknown): T {
  return value as T;
}

// These unit sockets install Jest functions instead of Socket.IO methods.
export function socketSpies(socket: FixtureSocket) {
  return stub<{
    emit: jest.Mock<unknown, unknown[]>;
    disconnect: jest.Mock<unknown, unknown[]>;
    join: jest.Mock<unknown, unknown[]>;
  }>(socket);
}

type GatewayDependencies = ConstructorParameters<typeof BoardsGateway>;
export type GatewayInternals = {
  capacity: BoardCapacity;
  socketToUser: Map<string, string>;
  sockets: Map<string, FixtureSocket>;
  boardClients: Map<string, BoardClient>;
  cardEdits: CardEditLocks;
  coordinator: BoardCoordinator;
  boardsService: GatewayDependencies[0];
  boardsRepo: GatewayDependencies[4];
  icebreakerService: GatewayDependencies[6];
  assertRequest: (data: unknown) => void;
  startMemos: Map<
    string,
    Map<string, { acceptedAt: number; retainUntil?: number }>
  >;
};
export function gatewayInternals(gateway: unknown): GatewayInternals {
  return stub<GatewayInternals>(gateway);
}

export function editInternals(edits: CardEditLocks) {
  return stub<{
    leases: Map<string, ReturnType<CardEditLocks['assertOwner']>>;
    queues: Map<string, Promise<void>>;
  }>(edits);
}
