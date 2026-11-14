import type { IncomingMessage, ServerResponse } from 'node:http';
import { WsRateInterceptor } from '../auth/ws-rate.interceptor';
import { BoardsService } from './boards.service';
import { CardsService } from '../cards/cards.service';
import { CommentsService } from '../comments/comments.service';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import { Injectable, UseInterceptors } from '@nestjs/common';
import { Socket, Server } from 'socket.io';
import type { PoolClient } from 'pg';
import type { CardEdit } from './card-edit-locks';
import type {
  BoardRow,
  BoardTimerSnapshot,
  BoardPhaseState,
  CommandReceipt,
  CommandRefs,
} from './boards.types';
import { TimerRepository } from '../timer/timer.repository';
import { SessionService } from '../auth/session.service';
import { SecuritySettings } from '../auth/security.settings';
import { RateLimiter, RateLimitError } from '../auth/rate-limiter';
import { BoardClient } from './boards.types';
import * as cookie from 'cookie';
import { BoardsRepository } from './boards.repository';
import { AuthUserExtended } from '../auth/auth.context';
import { getAvatarUrl } from 'src/auth/avatar.util';
import { PermissionService } from '../permissions/permissions.service';
import { IcebreakerService } from 'src/icebreaker/icebreaker.service';
import { RetroPhase, BoardRole } from './boards.policy';
import {
  CommandInput,
  CleanupRef,
  UUID,
  businessInput,
  commandFingerprint,
  commandError,
  validateCommand,
  validateUnseen,
} from './board-command.types';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { CardEditLocks } from './card-edit-locks';
import { BoardCoordinator } from './board-coordinator';
import { BoardTransaction } from './board-transaction';

type SocketEvents = Record<string, (...args: unknown[]) => void>;
export type BoardBinding = {
  boardId: string;
  joinRequestId: string;
  generation?: number;
};
export type BoardSocketData = {
  user?: AuthUserExtended & { exp?: number };
  boardBinding?: BoardBinding;
  closedBinding?: BoardBinding;
  explicitLogout?: boolean;
  authSession?: string;
};
export type BoardSocket = Socket<
  SocketEvents,
  SocketEvents,
  SocketEvents,
  BoardSocketData
>;
type MutationInput = {
  boardId: string;
  joinRequestId?: string;
  cardId?: string;
  commentId?: string;
} & Partial<CommandInput>;
export type BoardRequest = BoardBinding & { requestId: string };
export type BoardProgressRequest = BoardRequest & {
  subscriptionId: string;
  known?: { epoch: string; revision: number };
};
export type EditStartRequest = BoardBinding & CommandInput & { cardId: string };
export type EditLeaseRequest = BoardBinding & {
  cardId: string;
  editId: string;
};
export type CardCommandRequest = BoardBinding &
  CommandInput & { cardId: string };
export type EditSaveRequest = CardCommandRequest & {
  editId: string;
  text: string;
};
export type EphemeralSuccess = {
  ok: true;
  edit?: CardEdit;
  commandId?: string;
  joinRequestId?: string;
  replayed?: boolean;
};
export type DurableSuccess = {
  ok: true;
  status: 'applied' | 'noop';
  commandId?: string;
  replayed: boolean;
  result: { refs: CommandRefs; resourceGone?: boolean };
  stream: ReturnType<BoardCoordinator['cursor']>;
  needsSync?: boolean;
};
export type CommandAck = DurableSuccess | ReturnType<typeof commandError>;
export type GatewayStartResult =
  | EphemeralSuccess
  | ReturnType<typeof commandError>;

type HttpValue =
  | (Partial<Omit<BoardPhaseState, 'timers'>> & {
      id: string;
      timers?: BoardTimerSnapshot | [] | null;
    })
  | { client: string; role: BoardRole }
  | null;
export type HttpCommandResult =
  | (DurableSuccess & { value?: HttpValue })
  | ReturnType<typeof commandError>;
type HttpOutcome = { changed: boolean; value?: HttpValue; deleted?: boolean };
type StartMemo = {
  fingerprint: string;
  joinRequestId: string;
  edit: CardEdit;
  acceptedAt: number;
  retainUntil?: number;
};

type MutationContext = BoardTransaction & {
  emit: (event: string, payload: unknown) => void;
  toClient: (event: string, payload: unknown) => void;
  afterCommit: (action: () => void | Promise<void>) => void;
  changed: boolean;
  refs: Record<string, string>;
  cleanup: (refs: CleanupRef[]) => void;
  phase: (board: Pick<BoardPhaseState, 'id' | 'phase' | 'timers'>) => void;
};

@WebSocketGateway({
  cors: {
    origin: false,
    credentials: true,
  },
})
@Injectable()
@UseInterceptors(WsRateInterceptor)
export class BoardsGateway {
  @WebSocketServer()
  server: Server;
  private boardClients = new Map<string, BoardClient>();
  private socketToUser = new Map<string, string>();
  private cardEdits: CardEditLocks;
  private joins = new Map<string, number>();
  private joinTails = new Map<string, Promise<unknown>>();
  private sockets = new Map<string, BoardSocket>();
  private socketSlots = new Map<
    string,
    import('../auth/session.service').SessionHandle | undefined
  >();
  private startMemos = new Map<string, Map<string, StartMemo>>();
  private avatarHeads = new Map<string, string>();
  private receipts: CommandReceiptsRepository;

  onModuleDestroy() {
    this.cardEdits.destroy();
  }

  private assertEditClient(client: BoardSocket, boardId: string) {
    this.assertCurrentAuth(client);
    if (
      !client.data.boardBinding ||
      client.data.boardBinding.boardId !== boardId ||
      this.socketToUser.get(client.id) !==
        this.clientKey(boardId, client.data.user!.sub)
    )
      throw new Error('AUTH_UNAUTHORIZED');
  }

  private async assertFamilyUnlocked(
    boardId: string,
    ids: string[],
    context?: BoardTransaction,
  ) {
    const families = await Promise.all(
      ids.map((id) =>
        this.cardsService.getCardFamilyIds(boardId, id, context?.client),
      ),
    );
    if (context?.client)
      await context.client.query(
        'SELECT id FROM column_cards WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
        [families.flat()],
      );
    this.cardEdits.assertUnlocked(boardId, families.flat());
  }

  constructor(
    private readonly boardsService: BoardsService,
    private readonly cardsService: CardsService,
    private readonly commentsService: CommentsService,
    private readonly timerRepo: TimerRepository,
    private readonly boardsRepo: BoardsRepository,
    private readonly permissionService: PermissionService,
    private readonly icebreakerService: IcebreakerService,
    private readonly sessions: SessionService,
    private readonly settings: SecuritySettings,
    private readonly rates: RateLimiter,
    private readonly coordinator: BoardCoordinator = new BoardCoordinator(),
    receipts?: CommandReceiptsRepository,
  ) {
    sessions.setTerminal((session, reason) =>
      this.disconnectSession(session.sub, session.id, reason),
    );
    this.receipts = receipts ?? new CommandReceiptsRepository(boardsRepo);
    coordinator.setDeletedHandler((boardId) => this.teardownBoard(boardId));
    coordinator.setReconciler((context) => this.reconcile(context));
    this.cardEdits = coordinator.edits;
    coordinator.setStreamPublisher((socketId, event, payload) => {
      const client = this.sockets.get(socketId);
      if (!client) throw new Error('AUTH_UNAUTHORIZED');
      this.assertCurrentAuth(client);
      client.emit(event, payload);
    });
  }

  private assertCurrentAuth(client: BoardSocket) {
    this.sessions.current(client.data.user?.session);
    if (
      !client.connected ||
      !client.data.user ||
      client.data.explicitLogout ||
      (client.data.user.exp && client.data.user.exp * 1000 <= Date.now())
    )
      throw new Error('AUTH_UNAUTHORIZED');
  }

  private assertBinding(
    client: BoardSocket,
    boardId: string,
    data?: { joinRequestId?: string },
  ) {
    this.assertCurrentAuth(client);
    const binding = client.data.boardBinding;
    if (
      !binding &&
      client.data.closedBinding?.boardId === boardId &&
      (!data?.joinRequestId ||
        client.data.closedBinding.joinRequestId === data.joinRequestId)
    )
      throw new Error('BOARD_NOT_FOUND');
    if (
      !binding ||
      binding.boardId !== boardId ||
      (data && binding.joinRequestId !== data.joinRequestId) ||
      (binding.generation !== undefined &&
        binding.generation !== this.joins.get(client.id))
    )
      throw new Error('BOARD_NOT_JOINED');
  }

  private async reconcile(context: BoardTransaction) {
    const boardId = context.board.id;
    const latest = String(context.board.commit_revision);
    const previous = this.coordinator.marker(boardId);
    if (previous !== undefined && previous !== latest) {
      this.coordinator.dirty(boardId);
      for (const ref of await this.receipts.cleanupSince(
        context.client,
        boardId,
        previous,
      ))
        this.cardEdits.cancel(boardId, ref.cardId, ref.editId, ref.socketId);
      // Current policy also covers automatic phase changes without a command receipt.
      for (const edit of this.cardEdits.snapshot(boardId)) {
        const role = await this.boardsService.roleGet(
          boardId,
          edit.userId,
          context.client,
        );
        const keep = await this.allowedEdits(
          boardId,
          edit.userId,
          role,
          context,
        );
        if (!keep.has(edit.cardId))
          for (const ref of this.cardEdits
            .refs(boardId)
            .filter((ref) => ref.editId === edit.editId))
            this.cardEdits.cancel(
              boardId,
              ref.cardId,
              ref.editId,
              ref.socketId,
            );
      }
    }
    this.coordinator.remember(boardId, latest);
  }

  private mutation(
    boardId: string,
    client: BoardSocket,
    operation: (context: MutationContext) => Promise<EphemeralSuccess>,
    data: MutationInput,
    op: string,
  ): Promise<CommandAck>;
  private mutation(
    boardId: string,
    client: BoardSocket,
    operation: (context: MutationContext) => Promise<EphemeralSuccess>,
    data: MutationInput,
  ): Promise<GatewayStartResult>;
  private mutation(
    boardId: string,
    client: BoardSocket,
    operation: (context: MutationContext) => Promise<EphemeralSuccess>,
    data: MutationInput,
    op?: string,
  ) {
    const binding = client.data.boardBinding;
    let release: () => void;
    try {
      this.assertBinding(client, boardId, data);
      if (op) {
        this.rates.take('durable', `${client.data.user!.sub}:${boardId}`);
        this.rates.take('actor', client.data.user!.sub);
        this.rates.take('board', boardId);
      }
      release = this.rates.admit(client.data.user!.sub, boardId);
    } catch (error) {
      return Promise.resolve(commandError(error, data?.commandId));
    }
    return this.coordinator
      .run<EphemeralSuccess | DurableSuccess>(boardId, async () => {
        this.assertBinding(client, boardId, data);
        if (binding !== client.data.boardBinding)
          throw new Error('BOARD_NOT_JOINED');
        const user = client.data.user!;
        const durable = !!op;
        if (durable) validateCommand(data as CommandInput);
        const fingerprint = durable
          ? commandFingerprint(op, businessInput(data))
          : '';
        const postCommit: (() => void | Promise<void>)[] = [];
        const receiptState: { replay: CommandReceipt | null } = {
          replay: null,
        };
        let resourceGone = false;
        let revision: string | undefined;
        let changed = false;
        let refs: CommandRefs = {};
        const cleanup: CleanupRef[] = [];
        let value: EphemeralSuccess | undefined;
        await this.sessionTransaction(user, async (db) => {
          const locked = await db.query<BoardRow>(
            'SELECT * FROM boards WHERE id=$1 FOR UPDATE',
            [boardId],
          );
          this.assertBinding(client, boardId, data);
          if (binding !== client.data.boardBinding)
            throw new Error('BOARD_NOT_JOINED');
          const board = locked.rows[0];
          if (board) await this.reconcile({ board, client: db });
          if (durable)
            receiptState.replay = await this.receipts.lookup(
              db,
              user.sub,
              boardId,
              op,
              data as CommandInput,
              fingerprint,
            );
          if (!board) {
            if (receiptState.replay) {
              resourceGone = true;
              return;
            }
            throw new Error('BOARD_NOT_FOUND');
          }
          if (!(await this.boardsService.roleGet(boardId, user.sub, db)))
            throw new Error('ACCESS_DENIED');
          if (receiptState.replay) {
            if (receiptState.replay.refs.cardId) {
              const found = await db.query(
                'SELECT id FROM column_cards WHERE id=$1',
                [receiptState.replay.refs.cardId],
              );
              resourceGone = !found.rowCount;
            }
            if (receiptState.replay.refs.commentId) {
              const found = await db.query(
                'SELECT id FROM card_comments WHERE id=$1',
                [receiptState.replay.refs.commentId],
              );
              resourceGone = resourceGone || !found.rowCount;
            }
            return;
          }
          const context: MutationContext = {
            client: db,
            board,
            changed: durable,
            refs: {},
            emit: (event, payload) => {
              if (event === 'event:card:create')
                context.refs.cardId = (payload as { id: string }).id;
              if (event === 'event:comment:create') {
                context.refs.commentId = (
                  payload as { comment: { id: string } }
                ).comment.id;
                context.refs.cardId = (
                  payload as { card: { id: string } }
                ).card.id;
              }
              postCommit.push(() => {
                if (
                  event === 'event:card:grab' ||
                  event === 'event:card:release'
                )
                  this.coordinator.signal(boardId, event, payload);
                else if (!durable || context.changed)
                  this.coordinator.emit(boardId, event, payload);
              });
            },
            toClient: (event, payload) =>
              postCommit.push(() => {
                if (!durable || context.changed)
                  this.coordinator.emit(boardId, event, payload, client.id);
              }),
            afterCommit: (action) => postCommit.push(action),
            cleanup: (items) => {
              cleanup.push(...items);
              postCommit.push(() => {
                for (const ref of items)
                  this.cardEdits.cancel(
                    boardId,
                    ref.cardId,
                    ref.editId,
                    ref.socketId,
                  );
              });
            },
            phase: (next) => {
              context.cleanup(this.cardEdits.refs(boardId));
              postCommit.push(() => this.coordinator.phase(next, false));
            },
          };
          value = await operation(context);
          this.assertBinding(client, boardId, data);
          if (binding !== client.data.boardBinding)
            throw new Error('BOARD_NOT_JOINED');
          changed = context.changed;
          refs = { boardId, ...context.refs };
          if (data?.cardId) refs.cardId = data.cardId;
          if (data?.commentId) refs.commentId = data.commentId;
          if (durable) {
            const marker = await db.query<{ commit_revision: string }>(
              `UPDATE boards SET commit_revision=commit_revision+1,
            last_activity_at=CASE WHEN $2 THEN clock_timestamp() ELSE last_activity_at END WHERE id=$1 RETURNING commit_revision`,
              [boardId, changed],
            );
            revision = String(marker.rows[0].commit_revision);
            await this.receipts.record(
              db,
              user.sub,
              boardId,
              op,
              data as CommandInput,
              fingerprint,
              boardId,
              changed,
              refs,
              cleanup,
              revision,
            );
          }
        });
        if (receiptState.replay) {
          for (const ref of receiptState.replay.cleanup)
            this.cardEdits.cancel(
              boardId,
              ref.cardId,
              ref.editId,
              ref.socketId,
            );
          return {
            ok: true,
            status: receiptState.replay.changed ? 'applied' : 'noop',
            commandId: data.commandId,
            replayed: true,
            result: {
              refs: receiptState.replay.refs,
              ...(resourceGone ? { resourceGone: true } : {}),
            },
            stream: this.coordinator.cursor(client.id),
            needsSync: true,
          };
        }
        if (revision) this.coordinator.remember(boardId, revision);
        // Cleanup/actions run in operation order; a failed action never aborts later cleanup.
        let postError: unknown;
        for (const action of postCommit)
          try {
            await action();
          } catch (error: unknown) {
            postError = error;
            this.coordinator.dirty(boardId);
          }
        if (postError && !durable) throw postError as Error;
        if (!durable) return value!;
        return {
          ok: true,
          status: changed ? 'applied' : 'noop',
          commandId: data.commandId,
          replayed: false,
          result: { refs },
          stream: this.coordinator.cursor(client.id),
          needsSync: this.coordinator.needsSync(client.id),
        };
      })
      .then((result) => {
        // run() has now published the whole batch, so the ACK advertises the current cursor.
        if ('stream' in result && result.stream)
          result.stream =
            client.data.boardBinding === binding
              ? this.coordinator.cursor(client.id)
              : null;
        if ('needsSync' in result && op)
          result.needsSync =
            !!result.needsSync || this.coordinator.needsSync(client.id);
        return result;
      })
      .catch((error) => commandError(error, data?.commandId))
      .finally(release);
  }

  private clientKey(boardId: string, userId: string) {
    return `${boardId}:${userId}`;
  }

  private async allowedEdits(
    boardId: string,
    userId: string,
    role: BoardRole | null,
    context: BoardTransaction,
  ) {
    const keep = new Set<string>();
    for (const edit of this.cardEdits
      .snapshot(boardId)
      .filter((edit) => edit.userId === userId)) {
      const card = await this.cardsService.getCardById(
        boardId,
        edit.cardId,
        context.client,
      );
      try {
        this.permissionService.assertContext(
          { sub: userId },
          context.board,
          role,
          'card:edit',
          card,
        );
        keep.add(edit.cardId);
      } catch {
        /* Only leases forbidden by the new role are released. */
      }
    }
    return keep;
  }

  private removeBoardClient(key: string) {
    const present = this.boardClients.get(key);
    if (!present || present.sockets.size) return;
    if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
    this.boardClients.delete(key);
    this.coordinator.emit(present.boardId, 'event:client:left', {
      id: present.id,
    });
    if (
      ![...this.boardClients.values()].some(
        (other) => other.boardId === present.boardId,
      )
    )
      this.icebreakerService.clear(present.boardId);
  }

  disconnectSession(
    userId: string,
    session: string,
    reason: 'logout' | 'expired' | 'revoked' = 'logout',
  ) {
    const sockets = [...this.sockets.values()].filter(
      (socket) =>
        socket.data.user?.sub === userId && socket.data.authSession === session,
    );
    for (const socket of sockets) socket.data.explicitLogout = true;
    for (const socket of sockets) {
      socket.emit('auth:logout', { sessionId: session, reason });
      this.detach(socket);
      socket.disconnect(true);
      socket.data.user = undefined;
    }
    for (const [key, present] of this.boardClients)
      if (
        present.id === userId &&
        present.disconnectSession === session &&
        !present.sockets.size
      )
        this.removeBoardClient(key);
  }

  private serializeClient(client: BoardClient) {
    return {
      id: client.id,
      name: client.name,
      avatarUrl: client.avatarUrl,
      status: client.status,
      role: client.role,
    };
  }

  private getBoardClients(boardId: string) {
    return [...this.boardClients.values()]
      .filter((c) => c.boardId === boardId)
      .map((c) => this.serializeClient(c));
  }

  getOnlineBoardsForUser(userId: string): string[] {
    const boards = new Set<string>();

    for (const client of this.boardClients.values()) {
      if (client.id === userId) {
        boards.add(client.boardId);
      }
    }

    return [...boards];
  }

  afterInit(server: Server) {
    const pendingTransports = new Set<IncomingMessage>();
    server.engine.on('connection', (transport: { request: IncomingMessage }) =>
      pendingTransports.delete(transport.request),
    );
    server.engine.use(
      (
        req: IncomingMessage,
        res: ServerResponse,
        next: (error?: Error) => void,
      ) => {
        if (!this.settings.engineAllowed(req)) {
          res.writeHead(403);
          res.end();
          return;
        }
        if (typeof req.headers.origin === 'string') {
          res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
          res.setHeader('Access-Control-Allow-Credentials', 'true');
          res.setHeader('Vary', 'Origin');
          if (req.method === 'OPTIONS') {
            res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
            res.writeHead(204);
            res.end();
            return;
          }
        }
        const query = new URL(req.url || '/', 'http://engine.invalid')
          .searchParams;
        if (req.method === 'GET' && !query.has('sid')) {
          try {
            this.rates.take('handshake', this.settings.ip(req));
            if (
              server.engine.clientsCount + pendingTransports.size >=
              this.settings.limits.sockets
            )
              throw new RateLimitError(1000);
            pendingTransports.add(req);
            if (typeof res.once === 'function')
              res.once('close', () => pendingTransports.delete(req));
            else req.socket.once('close', () => pendingTransports.delete(req));
          } catch (error) {
            const retryAfterMs =
              error instanceof RateLimitError ? error.retryAfterMs : 1000;
            res.writeHead(429, {
              'Content-Type': 'application/json',
              'Retry-After': String(Math.ceil(retryAfterMs / 1000)),
            });
            res.end(
              JSON.stringify({
                code: 'RATE_LIMITED',
                message: 'RATE_LIMITED',
                retryAfterMs,
              }),
            );
            return;
          }
        }
        next();
      },
    );
    server.use((client, next) => {
      void this.authenticateSocket(client as BoardSocket).then(
        () => next(),
        (error: unknown) => {
          const code =
            error instanceof Error &&
            [
              'AUTH_UNAUTHORIZED',
              'SESSION_CHANGED',
              'RATE_LIMITED',
              'AUTH_UNAVAILABLE',
            ].includes(error.message)
              ? error.message
              : 'AUTH_UNAVAILABLE';
          const failure = new Error(code) as Error & {
            data: { code: string; retryAfterMs?: number };
          };
          failure.data = {
            code,
            ...(error instanceof RateLimitError
              ? { retryAfterMs: error.retryAfterMs }
              : {}),
          };
          next(failure);
        },
      );
    });
  }
  private async authenticateSocket(client: BoardSocket) {
    if (this.socketSlots.size >= this.settings.limits.sockets)
      throw new RateLimitError(1000);
    this.socketSlots.set(client.id, undefined);
    client.conn.once('close', () => this.releaseSocketSlot(client.id));
    try {
      const token = cookie.parse(client.handshake.headers.cookie || '').token;
      const identity = await this.sessions.authenticate(token);
      if (!identity) throw new Error('AUTH_UNAUTHORIZED');
      if (client.handshake.auth?.sessionId !== identity.session.id)
        throw new Error('SESSION_CHANGED');
      identity.user.avatarUrl = await getAvatarUrl(identity.user.sub);
      this.sessions.current(identity.session);
      if (!this.socketSlots.has(client.id))
        throw new Error('AUTH_UNAUTHORIZED');
      this.sessions.attach(identity.session);
      this.socketSlots.set(client.id, identity.session);
      client.data.user = identity.user;
      client.data.authSession = identity.session.id;
    } catch (error) {
      this.releaseSocketSlot(client.id);
      throw error;
    }
  }
  private releaseSocketSlot(id: string) {
    const h = this.socketSlots.get(id);
    this.socketSlots.delete(id);
    if (h) this.sessions.detach(h);
  }
  handleConnection(client: BoardSocket) {
    this.sockets.set(client.id, client);
    this.assertCurrentAuth(client);
  }

  private sessionTransaction<T>(
    user: AuthUserExtended,
    operation: (db: PoolClient) => Promise<T>,
  ) {
    return this.boardsRepo.transaction(async (db) => {
      await this.sessions.lock(db, user);
      const value = await operation(db);
      await this.sessions.final(db, user);
      return value;
    });
  }
  private withUserBoardTransaction<T>(
    boardId: string,
    user: AuthUserExtended,
    operation: (context: BoardTransaction) => Promise<T>,
  ) {
    return this.sessionTransaction(user, async (db) => {
      const { rows } = await db.query<BoardRow>(
        'SELECT * FROM boards WHERE id=$1 FOR UPDATE',
        [boardId],
      );
      if (!rows[0]) throw new Error('BOARD_NOT_FOUND');
      return operation({ client: db, board: rows[0] });
    });
  }

  private teardownBoard(boardId: string) {
    for (const client of this.sockets.values())
      if (client.data.boardBinding?.boardId === boardId) {
        client.data.closedBinding = client.data.boardBinding;
        client.data.boardBinding = undefined;
        this.coordinator.unsubscribe(client.id);
        this.socketToUser.delete(client.id);
        void client.leave(boardId);
      }
    for (const [key, present] of this.boardClients)
      if (present.boardId === boardId) {
        if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
        this.boardClients.delete(key);
      }
    this.avatarHeads.delete(boardId);
    this.icebreakerService.clear(boardId);
  }

  private detach(client: BoardSocket, grace = false) {
    const binding = client.data.boardBinding;
    client.data.boardBinding = undefined;
    this.coordinator.unsubscribe(client.id);
    this.cardEdits.releaseSocket(client.id);
    if (binding) void client.leave(binding.boardId);
    const key = this.socketToUser.get(client.id);
    this.socketToUser.delete(client.id);
    if (!key) return;
    const present = this.boardClients.get(key);
    if (!present) return;
    present.sockets.delete(client.id);
    if (present.sockets.size) return;
    if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
    present.disconnectSession = client.data.authSession;
    if (!grace) {
      this.removeBoardClient(key);
      return;
    }
    const timer = setTimeout(() => {
      if (
        present.disconnectTimer !== timer ||
        present.sockets.size ||
        this.boardClients.get(key) !== present
      )
        return;
      void this.coordinator.run(present.boardId, () =>
        Promise.resolve(this.removeBoardClient(key)),
      );
    }, 8000);
    timer.unref?.();
    present.disconnectTimer = timer;
  }

  handleDisconnect(client: BoardSocket) {
    this.joins.set(client.id, (this.joins.get(client.id) ?? 0) + 1);
    this.detach(client, !client.data.explicitLogout);
    this.releaseSocketSlot(client.id);
    this.sockets.delete(client.id);
    this.startMemos.delete(client.id);
    this.joins.delete(client.id);
  }

  private assertRequest(data: BoardRequest) {
    if (
      !data ||
      !UUID.test(data.boardId) ||
      !UUID.test(data.joinRequestId) ||
      !UUID.test(data.requestId)
    )
      throw new Error('PROTOCOL_MISMATCH');
  }

  private async snapshot(boardId: string, client: BoardSocket, db: PoolClient) {
    const state = await this.boardsService.getBoardState(boardId, db);
    const roles = await this.boardsRepo.getBoardRoles(boardId, db);
    const users = await this.boardsService.getUsersByBoard(boardId, db);
    const userLikes = await this.boardsService.getUserLikesCount(
      boardId,
      client.data.user!,
      db,
    );
    const clients = this.getBoardClients(boardId);
    const rolesMap = new Map(roles.map((r) => [r.user_id, r.role]));
    const usersMap = new Map(users.map((u) => [u.id, u]));
    const clientsMap = new Map(clients.map((c) => [c.id, c]));
    const ids = new Set([
      ...usersMap.keys(),
      ...clientsMap.keys(),
      client.data.user!.sub,
    ]);
    const boardUsers = await Promise.all(
      [...ids].map(async (id: string) => ({
        id,
        name:
          usersMap.get(id)?.name ??
          clientsMap.get(id)?.name ??
          client.data.user!.name,
        avatarUrl: await getAvatarUrl(id),
        status:
          id === client.data.user!.sub
            ? 'online'
            : (clientsMap.get(id)?.status ?? 'offline'),
        role: rolesMap.get(id) ?? 'participant',
      })),
    );
    return { ...state, userLikes, users: boardUsers };
  }

  @SubscribeMessage('board:join')
  async handleJoinBoard(
    @MessageBody() data: BoardRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    const generation = (this.joins.get(client.id) ?? 0) + 1;
    this.joins.set(client.id, generation);
    const previous = this.joinTails.get(client.id) ?? Promise.resolve();
    const task = previous
      .catch(() => {})
      .then(async () => {
        const assertGeneration = () => {
          this.assertCurrentAuth(client);
          if (this.joins.get(client.id) !== generation)
            throw new Error('BOARD_NOT_JOINED');
        };
        assertGeneration();
        this.detach(client);
        this.assertRequest(data);
        return this.coordinator.run(data.boardId, async () => {
          assertGeneration();
          const state = await this.withUserBoardTransaction(
            data.boardId,
            client.data.user!,
            async (context) => {
              await this.reconcile(context);
              assertGeneration();
              if (
                !(await this.boardsService.roleGet(
                  data.boardId,
                  client.data.user!.sub,
                  context.client,
                ))
              )
                throw new Error('BOARD_JOIN_FORBIDDEN');
              const state = await this.snapshot(
                data.boardId,
                client,
                context.client,
              );
              assertGeneration();
              return state;
            },
          );
          assertGeneration();
          const icebreakers =
            state.board.phase === 'created'
              ? await this.icebreakerService.getOrCreate(data.boardId)
              : [];
          assertGeneration();
          await client.join(data.boardId);
          if (this.joins.get(client.id) !== generation || !client.connected) {
            void client.leave(data.boardId);
            throw new Error('BOARD_NOT_JOINED');
          }
          assertGeneration();
          const role =
            state.users.find((user) => user.id === client.data.user!.sub)
              ?.role ?? 'participant';
          const key = this.clientKey(data.boardId, client.data.user!.sub);
          let present = this.boardClients.get(key);
          const isNew = !present;
          if (!present) {
            present = {
              id: client.data.user!.sub,
              name: client.data.user!.name,
              avatarUrl: await getAvatarUrl(client.data.user!.sub),
              role,
              boardId: data.boardId,
              sockets: new Set(),
              status: 'online',
            };
            this.boardClients.set(key, present);
          }
          if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
          present.disconnectTimer = undefined;
          present.disconnectSession = undefined;
          present.status = 'online';
          present.role = role;
          present.sockets.add(client.id);
          this.socketToUser.set(client.id, key);
          this.sockets.set(client.id, client);
          client.data.closedBinding = undefined;
          client.data.boardBinding = {
            boardId: data.boardId,
            joinRequestId: data.joinRequestId,
            generation,
          };
          const cursor = this.coordinator.subscribe(
            client.id,
            data.boardId,
            data.joinRequestId,
          );
          this.avatarHeads.set(
            data.boardId,
            await this.avatarFingerprint(state.users),
          );
          client.emit('board:state', {
            ...state,
            ...cursor,
            requestId: data.requestId,
            serverTime: Date.now(),
            ownEdit: this.cardEdits.own(data.boardId, client.id),
            edits: this.cardEdits.snapshot(data.boardId),
            icebreakers,
          });
          if (isNew)
            this.coordinator.emit(
              data.boardId,
              'event:client:join',
              this.serializeClient(present),
            );
          return {
            ok: true,
            ...cursor,
            requestId: data.requestId,
            serverTime: Date.now(),
          };
        });
      })
      .catch((error) => ({
        ...commandError(error),
        requestId: data?.requestId,
        boardId: data?.boardId,
        joinRequestId: data?.joinRequestId,
      }));
    this.joinTails.set(client.id, task);
    void task.finally(() => {
      if (this.joinTails.get(client.id) === task)
        this.joinTails.delete(client.id);
    });
    return task.then((result) =>
      result.ok ? { ...result, ...this.coordinator.cursor(client.id) } : result,
    );
  }

  private async avatarFingerprint(users: { id: string }[]) {
    return (
      await Promise.all(
        [...new Set(users.map((user) => user.id))]
          .sort()
          .map(async (id) => `${id}:${await getAvatarUrl(id)}`),
      )
    ).join('|');
  }

  @SubscribeMessage('board:sync')
  async handleSync(
    @MessageBody() data: BoardRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    const binding = client.data.boardBinding;
    try {
      this.assertRequest(data);
      this.assertBinding(client, data.boardId, data);
      return await this.coordinator
        .run(data.boardId, async () => {
          const state = await this.withUserBoardTransaction(
            data.boardId,
            client.data.user!,
            async (context) => {
              this.assertBinding(client, data.boardId, data);
              await this.reconcile(context);
              if (
                !(await this.boardsService.roleGet(
                  data.boardId,
                  client.data.user!.sub,
                  context.client,
                ))
              )
                throw new Error('ACCESS_DENIED');
              return this.snapshot(data.boardId, client, context.client);
            },
          );
          this.assertBinding(client, data.boardId, data);
          if (binding !== client.data.boardBinding)
            throw new Error('BOARD_NOT_JOINED');
          const icebreakers =
            state.board.phase === 'created'
              ? await this.icebreakerService.getOrCreate(data.boardId)
              : [];
          this.assertBinding(client, data.boardId, data);
          const cursor = this.coordinator.subscribe(
            client.id,
            data.boardId,
            data.joinRequestId,
          );
          this.avatarHeads.set(
            data.boardId,
            await this.avatarFingerprint(state.users),
          );
          client.emit('board:state', {
            ...state,
            ...cursor,
            requestId: data.requestId,
            serverTime: Date.now(),
            ownEdit: this.cardEdits.own(data.boardId, client.id),
            edits: this.cardEdits.snapshot(data.boardId),
            icebreakers,
          });
          return {
            ok: true,
            ...cursor,
            requestId: data.requestId,
            serverTime: Date.now(),
          };
        })
        .then((result) => ({
          ...result,
          ...this.coordinator.cursor(client.id),
        }));
    } catch (error: unknown) {
      if ((error as { message?: unknown }).message === 'BOARD_NOT_FOUND')
        await this.coordinator.run(data.boardId, () =>
          Promise.resolve(this.coordinator.deleted(data.boardId)),
        );
      return {
        ...commandError(error),
        requestId: data?.requestId,
        boardId: data?.boardId,
        joinRequestId: data?.joinRequestId,
      };
    }
  }

  @SubscribeMessage('board:progress')
  async handleProgress(
    @MessageBody() data: BoardProgressRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    try {
      this.assertRequest(data);
      this.assertBinding(client, data.boardId, data);
      return await this.coordinator
        .run(data.boardId, async () => {
          await this.withUserBoardTransaction(
            data.boardId,
            client.data.user!,
            async (context) => {
              this.assertBinding(client, data.boardId, data);
              if (
                !(await this.boardsService.roleGet(
                  data.boardId,
                  client.data.user!.sub,
                  context.client,
                ))
              )
                throw new Error('ACCESS_DENIED');
              await this.reconcile(context);
              const users = await this.boardsService.getUsersByBoard(
                data.boardId,
                context.client,
              );
              const fingerprint = await this.avatarFingerprint([
                ...users,
                ...this.getBoardClients(data.boardId),
              ]);
              const old = this.avatarHeads.get(data.boardId);
              if (old !== undefined && old !== fingerprint)
                this.coordinator.dirty(data.boardId);
              this.avatarHeads.set(data.boardId, fingerprint);
            },
          );
          this.assertBinding(client, data.boardId, data);
          const cursor = this.coordinator.cursor(client.id);
          return {
            ok: true,
            ...cursor,
            requestId: data.requestId,
            serverTime: Date.now(),
            needsSync:
              this.coordinator.needsSync(client.id) ||
              data.subscriptionId !== cursor?.subscriptionId ||
              data.known?.epoch !== cursor?.epoch ||
              data.known?.revision !== cursor?.revision,
          };
        })
        .then((result) => {
          const cursor = this.coordinator.cursor(client.id);
          return {
            ...result,
            ...cursor,
            needsSync:
              this.coordinator.needsSync(client.id) ||
              data.subscriptionId !== cursor?.subscriptionId ||
              data.known?.epoch !== cursor?.epoch ||
              data.known?.revision !== cursor?.revision,
          };
        });
    } catch (error: unknown) {
      if ((error as { message?: unknown }).message === 'BOARD_NOT_FOUND')
        await this.coordinator.run(data.boardId, () =>
          Promise.resolve(this.coordinator.deleted(data.boardId)),
        );
      return {
        ...commandError(error),
        requestId: data?.requestId,
        boardId: data?.boardId,
        joinRequestId: data?.joinRequestId,
      };
    }
  }

  @SubscribeMessage('card:edit:start')
  async handleEditStart(
    @MessageBody() data: EditStartRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        validateCommand(data);
        const fingerprint = commandFingerprint(
          'card:edit:start',
          businessInput(data),
        );
        const memos =
          this.startMemos.get(client.id) ?? new Map<string, StartMemo>();
        this.startMemos.set(client.id, memos);
        const old = memos.get(data.commandId);
        if (old) {
          if (old.acceptedAt <= Date.now() - 600000)
            throw new Error('CARD_EDIT_EXPIRED');
          if (
            old.joinRequestId !== data.joinRequestId ||
            old.fingerprint !== fingerprint
          )
            throw new Error('COMMAND_ID_REUSED');
          const card = await this.cardsService.getCardById(
            data.boardId,
            data.cardId,
            context.client,
          );
          await this.permissionService.assertCan(
            client.data.user!,
            data.boardId,
            'card:edit',
            card,
            context,
          );
          this.cardEdits.assertOwner(
            data.boardId,
            data.cardId,
            old.edit.editId,
            client.id,
          );
          return {
            ok: true,
            edit: old.edit,
            commandId: data.commandId,
            joinRequestId: data.joinRequestId,
            replayed: true,
          };
        }
        validateUnseen(data);
        for (const [id, memo] of memos)
          if ((memo.retainUntil ?? memo.acceptedAt + 600001) <= Date.now())
            memos.delete(id);
        if (memos.size >= 128) throw new Error('COMMAND_CAPACITY');
        this.assertEditClient(client, data.boardId);
        const epoch = this.cardEdits.epoch(data.boardId);
        const card = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        await this.permissionService.assertCan(
          client.data.user!,
          data.boardId,
          'card:edit',
          card,
          context,
        );
        await this.assertFamilyUnlocked(data.boardId, [data.cardId], context);
        this.assertEditClient(client, data.boardId);
        if (epoch !== this.cardEdits.epoch(data.boardId))
          throw new Error('CARD_EDIT_EXPIRED');
        const result: EphemeralSuccess = {
          ok: true,
          commandId: data.commandId,
          joinRequestId: data.joinRequestId,
          replayed: false,
        };
        context.afterCommit(() => {
          this.assertEditClient(client, data.boardId);
          result.edit = this.cardEdits.acquire(
            data.boardId,
            data.cardId,
            client.id,
            client.data.user!.sub,
            client.data.user!.name,
          );
          memos.set(data.commandId, {
            fingerprint,
            joinRequestId: data.joinRequestId,
            edit: result.edit,
            acceptedAt: Date.now(),
            retainUntil:
              Math.max(Date.now() + 600000, data.issuedAt + 600000) + 1,
          });
        });
        context.emit('event:card:release', data.cardId);
        return result;
      },
      data,
    );
  }

  @SubscribeMessage('card:edit:save')
  async handleEditSave(
    @MessageBody() data: EditSaveRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        this.assertEditClient(client, data.boardId);
        const text = typeof data.text === 'string' ? data.text.trim() : '';
        if (!text) throw new Error('CARD_EMPTY_TEXT');
        if (text.length > 8000) throw new Error('CARD_TEXT_TOO_LONG');
        if (context.client)
          await context.client.query(
            'SELECT c.id FROM column_cards c JOIN board_columns col ON col.id=c.column_id WHERE col.board_id=$1 AND c.id=$2 FOR UPDATE OF c',
            [data.boardId, data.cardId],
          );
        const card = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        await this.permissionService.assertCan(
          client.data.user!,
          data.boardId,
          'card:edit',
          card,
          context,
        );
        this.assertEditClient(client, data.boardId);
        this.cardEdits.renew(data.boardId, data.cardId, data.editId, client.id);
        const updated = await this.cardsService.editCard(
          data.boardId,
          data.cardId,
          text,
          context.client,
        );
        context.changed = card.text !== text;
        if (context.changed) context.emit('event:card:update', updated);
        this.cardEdits.assertOwner(
          data.boardId,
          data.cardId,
          data.editId,
          client.id,
        );
        context.cleanup([
          { cardId: data.cardId, editId: data.editId, socketId: client.id },
        ]);
        return { ok: true };
      },
      data,
      'card:edit:save',
    );
  }

  @SubscribeMessage('card:edit:heartbeat')
  async handleEditHeartbeat(
    @MessageBody() data: EditLeaseRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        this.assertEditClient(client, data.boardId);
        const card = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        await this.permissionService.assertCan(
          client.data.user!,
          data.boardId,
          'card:edit',
          card,
          context,
        );
        this.cardEdits.assertOwner(
          data.boardId,
          data.cardId,
          data.editId,
          client.id,
        );
        context.afterCommit(() =>
          this.cardEdits.renew(
            data.boardId,
            data.cardId,
            data.editId,
            client.id,
          ),
        );
        return { ok: true };
      },
      data,
    );
  }

  @SubscribeMessage('card:edit:cancel')
  async handleEditCancel(
    @MessageBody() data: EditLeaseRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      (context) => {
        context.afterCommit(() =>
          this.cardEdits.cancel(
            data.boardId,
            data.cardId,
            data.editId,
            client.id,
          ),
        );
        return Promise.resolve({ ok: true as const });
      },
      data,
    );
  }

  @SubscribeMessage('card:create')
  async handleNewCard(
    @MessageBody()
    data: BoardBinding & CommandInput & { columnId: string; text: string },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');
        const text = typeof data.text === 'string' ? data.text.trim() : '';
        if (!text) throw new WsException('CARD_EMPTY_TEXT');

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'card:create',
          undefined,
          context,
        );
        await this.cardsService.assertColumnsOnBoard(
          data.boardId,
          [data.columnId],
          context.client,
        );
        const card = await this.cardsService.createCard(
          user,
          data.columnId,
          text,
          context.client,
        );
        context.emit('event:card:create', card);
        return { ok: true };
      },
      data,
      'card:create',
    );
  }

  @SubscribeMessage('card:delete')
  async handleDeleteCard(
    @MessageBody() data: CardCommandRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        let cardCheck = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        await this.permissionService.assertCan(
          user,
          data.boardId,
          'card:delete',
          cardCheck,
          context,
        );
        await this.assertFamilyUnlocked(data.boardId, [data.cardId], context);
        cardCheck = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        await this.permissionService.assertCan(
          user,
          data.boardId,
          'card:delete',
          cardCheck,
          context,
        );
        if (client.connected === false || !client.data.user)
          throw new Error('AUTH_UNAUTHORIZED');
        const affectedChildren = await this.cardsService.ungroupChildren(
          data.boardId,
          data.cardId,
          context.client,
        );
        const card = await this.cardsService.deleteCard(
          data.boardId,
          data.cardId,
          context.client,
        );
        const affectedParent = card.parent
          ? await this.cardsService.getCardById(
              data.boardId,
              cardCheck.parent!,
              context.client,
            )
          : null;
        context.emit('event:card:delete', {
          card,
          affectedChildren,
          affectedParent,
        });
        return { ok: true };
      },
      data,
      'card:delete',
    );
  }

  @SubscribeMessage('card:like')
  async handleToggleLike(
    @MessageBody() data: CardCommandRequest & { liked: boolean },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');
        const card = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        if (typeof data.liked !== 'boolean')
          throw new Error('PROTOCOL_MISMATCH');
        if (card.parent && data.liked && !card.likes.includes(user.sub))
          throw new WsException('LIKE_CHILD_CARD');

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'card:like',
          undefined,
          context,
        );
        context.changed = card.likes.includes(user.sub) !== data.liked;
        const likedCard = await this.cardsService.setLike(
          user,
          data.cardId,
          data.liked,
          context.client,
        );
        const userLikes = await this.boardsService.getUserLikesCount(
          data.boardId,
          user,
          context.client,
        );
        if (context.changed) context.emit('event:card:like', likedCard);
        context.toClient('state:likes:count', userLikes);
        return { ok: true };
      },
      data,
      'card:like',
    );
  }

  @SubscribeMessage('card:move')
  async handleMoveCard(
    @MessageBody()
    data: CardCommandRequest & {
      fromColumn: string;
      toColumn: string;
      beforeCard?: string;
    },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'card:move',
          undefined,
          context,
        );
        const source = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        if (source.column !== data.fromColumn) throw new Error('ACCESS_DENIED');
        await this.cardsService.assertColumnsOnBoard(
          data.boardId,
          [data.fromColumn, data.toColumn],
          context.client,
        );
        await this.assertFamilyUnlocked(data.boardId, [data.cardId], context);
        if (client.connected === false || !client.data.user)
          throw new Error('AUTH_UNAUTHORIZED');
        context.changed = source.column !== data.toColumn || !!source.parent;
        const card = await this.cardsService.moveCard(
          data.fromColumn,
          data.toColumn,
          data.cardId,
          context.client,
        );
        const affectedChildren = await this.cardsService.moveChildren(
          data.cardId,
          data.toColumn,
          context.client,
        );
        const parent = card.from_parent
          ? await this.cardsService.getCardById(
              data.boardId,
              card.from_parent,
              context.client,
            )
          : null;
        const extraData = {
          fromColumn: data.fromColumn,
          fromParent: parent,
        };
        context.emit('event:card:move', {
          card,
          affectedChildren,
          extraData,
        });
        return { ok: true };
      },
      data,
      'card:move',
    );
  }

  @SubscribeMessage('card:group')
  async handleGroupCard(
    @MessageBody()
    data: CardCommandRequest & {
      fromColumn: string;
      toColumn: string;
      toCard: string;
    },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');
        const sourceCard = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        await this.permissionService.assertCan(
          user,
          data.boardId,
          'card:move',
          undefined,
          context,
        );
        if (sourceCard.parent === data.toCard) {
          context.changed = false;
          context.emit('event:card:release', data.cardId);
          return { ok: true };
        }

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'card:move',
          undefined,
          context,
        );
        if (data.cardId === data.toCard) throw new Error('ACCESS_DENIED');
        const target = await this.cardsService.getCardById(
          data.boardId,
          data.toCard,
          context.client,
        );
        if (target.parent) throw new Error('ACCESS_DENIED');
        await this.cardsService.assertColumnsOnBoard(
          data.boardId,
          [data.fromColumn, data.toColumn],
          context.client,
        );
        if (
          target.column !== data.toColumn ||
          sourceCard.column !== data.fromColumn
        )
          throw new Error('ACCESS_DENIED');
        await this.assertFamilyUnlocked(
          data.boardId,
          [data.cardId, data.toCard],
          context,
        );
        if (client.connected === false || !client.data.user)
          throw new Error('AUTH_UNAUTHORIZED');
        const affectedChildren = await this.cardsService.regroupChildren(
          data.cardId,
          data.fromColumn,
          data.toColumn,
          data.toCard,
          context.client,
        );
        const cardCheck = await this.cardsService.groupCard(
          data.cardId,
          data.fromColumn,
          data.toColumn,
          data.toCard,
          context.client,
        );
        const fromParent = cardCheck.old_parent
          ? await this.cardsService.getCardById(
              data.boardId,
              cardCheck.old_parent,
              context.client,
            )
          : null;
        const toParent = cardCheck.parent
          ? await this.cardsService.getCardById(
              data.boardId,
              data.toCard,
              context.client,
            )
          : null;
        const card = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        const extraData = {
          fromParent: fromParent,
          toParent: toParent,
        };
        context.emit('event:card:group', {
          card,
          affectedChildren,
          extraData,
        });
        return { ok: true };
      },
      data,
      'card:group',
    );
  }

  @SubscribeMessage('card:grab')
  async handleGrabCard(
    @MessageBody() data: BoardBinding & { cardId: string },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'card:move',
          undefined,
          context,
        );
        await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        await this.assertFamilyUnlocked(data.boardId, [data.cardId], context);
        context.emit('event:card:grab', data.cardId);
        return { ok: true };
      },
      data,
    );
  }

  @SubscribeMessage('card:release')
  async handleReleaseCard(
    @MessageBody() data: BoardBinding & { cardId: string },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'card:move',
          undefined,
          context,
        );
        context.emit('event:card:release', data.cardId);
        return { ok: true };
      },
      data,
    );
  }

  @SubscribeMessage('comment:create')
  async addComment(
    @MessageBody() data: CardCommandRequest & { text: string },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');
        const text = typeof data.text === 'string' ? data.text.trim() : '';
        if (!text) throw new WsException('COMMENT_EMPTY_TEXT');
        const card = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        if (card.parent) throw new WsException('COMMENT_CHILD_CARD');

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'comment:create',
          undefined,
          context,
        );
        const comment = await this.commentsService.createComment(
          user,
          data.cardId,
          text,
          context.client,
        );
        const updatedCard = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        context.emit('event:comment:create', {
          card: updatedCard,
          comment: comment,
        });
        return { ok: true };
      },
      data,
      'comment:create',
    );
  }

  @SubscribeMessage('comment:delete')
  async handleDeleteCardComment(
    @MessageBody() data: CardCommandRequest & { commentId: string },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        if (context.client)
          await context.client.query(
            `SELECT com.id FROM card_comments com
         JOIN column_cards c ON c.id=com.card_id JOIN board_columns col ON col.id=c.column_id
         WHERE col.board_id=$1 AND c.id=$2 AND com.id=$3 FOR UPDATE OF com`,
            [data.boardId, data.cardId, data.commentId],
          );
        const commentCheck = await this.commentsService.getCommentById(
          data.cardId,
          data.commentId,
          context.client,
        );
        await this.permissionService.assertCan(
          user,
          data.boardId,
          'comment:delete',
          commentCheck,
          context,
        );
        const comment = await this.commentsService.deleteComment(
          data.cardId,
          data.commentId,
          context.client,
        );
        const card = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        context.emit('event:comment:delete', {
          card: card,
          comment: comment,
        });
        return { ok: true };
      },
      data,
      'comment:delete',
    );
  }

  @SubscribeMessage('timer:start')
  async startTimer(
    @MessageBody() data: BoardBinding & CommandInput & { minutes: number },
    @ConnectedSocket() client: BoardSocket,
  ) {
    const { boardId, minutes } = data;
    return this.mutation(
      boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        await this.permissionService.assertCan(
          user,
          boardId,
          'board:manage:timer',
          undefined,
          context,
        );
        await this.timerRepo.start(boardId, minutes, context.client);
        const timer = await this.timerRepo.get(boardId, context.client);
        context.emit('state:timer', timer);
        return { ok: true };
      },
      data,
      'timer:start',
    );
  }

  @SubscribeMessage('timer:stop')
  async stopTimer(
    @MessageBody() data: BoardBinding & CommandInput,
    @ConnectedSocket() client: BoardSocket,
  ) {
    const { boardId } = data;
    return this.mutation(
      boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        await this.permissionService.assertCan(
          user,
          boardId,
          'board:manage:timer',
          undefined,
          context,
        );
        const previous = await this.timerRepo.get(boardId, context.client);
        context.changed = !!previous?.is_running || !!previous?.started_at;
        await this.timerRepo.stop(boardId, context.client);
        const timer = await this.timerRepo.get(boardId, context.client);
        context.emit('state:timer', timer);
        return { ok: true };
      },
      data,
      'timer:stop',
    );
  }

  @SubscribeMessage('likes:limit')
  async handleLikesLimit(
    @MessageBody() data: BoardBinding & CommandInput & { limit: number },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'board:manage:likes',
          undefined,
          context,
        );
        context.changed =
          context.board.max_likes !== (data.limit > 0 ? data.limit : null);
        const limit = await this.boardsRepo.setLikesLimit(
          data.boardId,
          data.limit,
          context.client,
        );
        context.emit('state:likes:limit', limit);
        return { ok: true };
      },
      data,
      'likes:limit',
    );
  }

  @SubscribeMessage('role:set')
  async handleUserToggleModerator(
    @MessageBody()
    data: BoardBinding & CommandInput & { userId: string; role: BoardRole },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'board:manage:role',
          undefined,
          context,
        );
        const actorRole = await this.boardsService.roleGet(
          data.boardId,
          user.sub,
          context.client,
        );
        const userRole = await this.boardsService.roleGet(
          data.boardId,
          data.userId,
          context.client,
        );
        const rank = { owner: 3, moderator: 2, participant: 1, readonly: 0 };
        if (
          !['moderator', 'participant', 'readonly'].includes(data.role) ||
          user.sub === data.userId ||
          !userRole ||
          rank[userRole] >= rank[actorRole] ||
          rank[data.role] >= rank[actorRole]
        )
          throw new WsException('ROLE_SET_MODERATOR_DENIED');
        const board = await this.boardsService.getBoardById(
          data.boardId,
          context.client,
        );
        const role = await this.boardsService.roleSet(
          data.boardId,
          data.userId,
          data.role,
          board!.board_type,
          context.client,
        );
        const keep = await this.allowedEdits(
          data.boardId,
          data.userId,
          data.role,
          context,
        );
        context.changed = userRole !== data.role;
        context.cleanup(
          this.cardEdits
            .refs(data.boardId)
            .filter(
              (ref) =>
                !keep.has(ref.cardId) &&
                this.cardEdits
                  .snapshot(data.boardId)
                  .some(
                    (edit) =>
                      edit.editId === ref.editId && edit.userId === data.userId,
                  ),
            ),
        );
        context.emit('event:role:set', role);
        return { ok: true };
      },
      data,
      'role:set',
    );
  }

  @SubscribeMessage('phase:set')
  async handlePhaseSet(
    @MessageBody()
    data: BoardBinding & CommandInput & { targetPhase: RetroPhase },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'board:manage:phase',
          undefined,
          context,
        );
        const board = await this.boardsService.changePhase(
          data.boardId,
          data.targetPhase,
          context.client,
        );
        context.changed = board !== null;
        if (board !== null) context.phase({ ...board, id: data.boardId });
        return { ok: true };
      },
      data,
      'phase:set',
    );
  }

  @SubscribeMessage('icebreaker:renew')
  async handleIceBreakerRenew(
    @MessageBody() data: BoardBinding,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        const user = client.data.user;
        if (!user) throw new WsException('AUTH_UNAUTHORIZED');

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'board:manage:icebreaker',
          undefined,
          context,
        );
        context.afterCommit(async () => {
          const icebreakers = await this.icebreakerService.regenerate(
            data.boardId,
          );
          context.emit('event:icebreakers:renew', icebreakers);
        });
        return { ok: true };
      },
      data,
    );
  }

  async notifyBoardDeleted(boardId: string) {
    return Promise.resolve(this.coordinator.deleted(boardId));
  }

  private runHttp<T>(
    boardId: string,
    user: AuthUserExtended,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.rates.take('actor', user.sub);
    this.rates.take('board', boardId);
    const release = this.rates.admit(user.sub, boardId);
    return this.coordinator.run(boardId, operation).finally(release);
  }

  private async httpCommand(
    boardId: string,
    user: AuthUserExtended,
    op: string,
    input: CommandInput,
    business: unknown,
    operation: (
      context: BoardTransaction,
      cleanup: CleanupRef[],
    ) => Promise<HttpOutcome>,
  ): Promise<HttpCommandResult> {
    try {
      validateCommand(input);
      const fingerprint = commandFingerprint(op, business);
      return await this.runHttp<DurableSuccess & { value?: HttpValue }>(
        boardId,
        user,
        async () => {
          const receiptState: { replay: CommandReceipt | null } = {
            replay: null,
          };
          let revision: string | undefined,
            missing = false;
          let outcome: HttpOutcome | undefined;
          const cleanup: CleanupRef[] = [];
          await this.sessionTransaction(user, async (db) => {
            const { rows } = await db.query<BoardRow>(
              'SELECT * FROM boards WHERE id=$1 FOR UPDATE',
              [boardId],
            );
            const board = rows[0];
            if (board) await this.reconcile({ board, client: db });
            receiptState.replay = await this.receipts.lookup(
              db,
              user.sub,
              boardId,
              op,
              input,
              fingerprint,
            );
            if (!board) {
              if (receiptState.replay) {
                missing = true;
                return;
              }
              throw new Error('BOARD_NOT_FOUND');
            }
            if (receiptState.replay) {
              if (!(await this.boardsService.roleGet(boardId, user.sub, db)))
                throw new Error('ACCESS_DENIED');
              return;
            }
            outcome = await operation({ board, client: db }, cleanup);
            if (!outcome.deleted) {
              const marked = await db.query<{ commit_revision: string }>(
                `UPDATE boards SET commit_revision=commit_revision+1,
              last_activity_at=CASE WHEN $2 THEN clock_timestamp() ELSE last_activity_at END WHERE id=$1 RETURNING commit_revision`,
                [boardId, outcome.changed],
              );
              revision = String(marked.rows[0].commit_revision);
            }
            await this.receipts.record(
              db,
              user.sub,
              boardId,
              op,
              input,
              fingerprint,
              boardId,
              outcome.changed,
              { boardId },
              cleanup,
              revision ?? null,
            );
          });
          if (receiptState.replay) {
            for (const ref of receiptState.replay.cleanup)
              this.cardEdits.cancel(
                boardId,
                ref.cardId,
                ref.editId,
                ref.socketId,
              );
            if (missing) this.coordinator.deleted(boardId);
            return {
              ok: true,
              status: receiptState.replay.changed ? 'applied' : 'noop',
              commandId: input.commandId,
              replayed: true,
              result: {
                refs: receiptState.replay.refs,
                ...(missing ? { resourceGone: true } : {}),
              },
              stream: null,
              needsSync: !missing,
            };
          }
          if (revision) this.coordinator.remember(boardId, revision);
          for (const ref of cleanup)
            this.cardEdits.cancel(
              boardId,
              ref.cardId,
              ref.editId,
              ref.socketId,
            );
          if (outcome!.deleted) this.coordinator.deleted(boardId);
          else if (
            outcome!.changed &&
            outcome!.value &&
            'phase' in outcome!.value &&
            outcome!.value.phase
          )
            this.coordinator.phase(outcome!.value as BoardPhaseState, false);
          else if (outcome!.changed && op === 'http:board:auth')
            this.coordinator.emit(boardId, 'event:role:set', outcome!.value);
          return {
            ok: true,
            status: outcome!.changed ? 'applied' : 'noop',
            commandId: input.commandId,
            replayed: false,
            result: { refs: { boardId } },
            stream: null,
            value: outcome!.value,
          };
        },
      ).then((result) => ({
        ...result,
        needsSync: !!result.needsSync || this.coordinator.hasDirty(boardId),
      }));
    } catch (error: unknown) {
      return commandError(error, input?.commandId);
    }
  }

  async httpPhase(
    boardId: string,
    user: AuthUserExtended,
    target: RetroPhase,
    action: 'board:state:close' | 'board:state:reopen',
    input: CommandInput,
  ) {
    return this.httpCommand(
      boardId,
      user,
      `http:board:${target === 'closed' ? 'close' : 'reopen'}`,
      input,
      { boardId },
      async (context, cleanup) => {
        await this.permissionService.assertCan(
          user,
          boardId,
          action,
          undefined,
          context,
        );
        const changed = context.board.phase !== target;
        if (!changed)
          return {
            changed: false,
            value: await this.boardsService.getBoardById(
              boardId,
              context.client,
            ),
          };
        cleanup.push(...this.cardEdits.refs(boardId));
        return {
          changed: true,
          value: await this.boardsRepo.changePhase(
            boardId,
            target,
            undefined,
            context.client,
          ),
        };
      },
    );
  }

  async httpPasswordJoin(
    boardId: string,
    user: AuthUserExtended,
    input: CommandInput,
    verifiedHash: string,
  ) {
    return this.httpCommand(
      boardId,
      user,
      'http:board:auth',
      input,
      { boardId },
      async (context, cleanup) => {
        if (
          !context.board.password_hash ||
          context.board.password_hash !== verifiedHash
        )
          throw new Error('BOARD_INVALID_PASSWORD');
        const old = await this.boardsService.roleGet(
          boardId,
          user.sub,
          context.client,
        );
        const role = await this.boardsService.roleSet(
          boardId,
          user.sub,
          'participant',
          'protected',
          context.client,
        );
        const keep = await this.allowedEdits(
          boardId,
          user.sub,
          'participant',
          context,
        );
        cleanup.push(
          ...this.cardEdits
            .refs(boardId)
            .filter(
              (ref) =>
                !keep.has(ref.cardId) &&
                this.cardEdits
                  .snapshot(boardId)
                  .some(
                    (edit) =>
                      edit.editId === ref.editId && edit.userId === user.sub,
                  ),
            ),
        );
        return { changed: old !== 'participant', value: role };
      },
    );
  }

  async httpDelete(
    boardId: string,
    user: AuthUserExtended,
    input: CommandInput,
  ) {
    return this.httpCommand(
      boardId,
      user,
      'http:board:delete',
      input,
      { boardId },
      async (context, cleanup) => {
        await this.permissionService.assertCan(
          user,
          boardId,
          'board:delete',
          undefined,
          context,
        );
        cleanup.push(...this.cardEdits.refs(boardId));
        return {
          changed: true,
          deleted: true,
          value: await this.boardsRepo.deleteBoard(boardId, context.client),
        };
      },
    );
  }

  async advanceTimers() {
    for (const id of await this.boardsRepo.getExpiredTimerIds()) {
      await this.coordinator.run(id, async () => {
        try {
          await this.boardsRepo.withBoardTransaction(id, (context) =>
            this.reconcile(context),
          );
        } catch (error: unknown) {
          if ((error as { message?: unknown }).message === 'BOARD_NOT_FOUND')
            return;
          throw error;
        }
        for (const board of await this.boardsRepo.advanceExpiredTimers(id))
          this.coordinator.phase(board);
      });
    }
  }

  async notifyBoardPhase(board: BoardPhaseState) {
    return Promise.resolve(this.coordinator.phase(board));
  }

  async notifyUserUpdated(user: AuthUserExtended) {
    const boards = await this.boardsRepo.getAllUserBoards(user);
    const boardIds = new Set<string>([
      ...boards,
      ...this.getOnlineBoardsForUser(user.sub),
    ]);
    const client = {
      id: user.sub,
      name: user.name,
      avatarUrl: user.avatarUrl,
    };
    for (const boardId of boardIds) {
      await this.coordinator.run(boardId, () => {
        const present = this.boardClients.get(
          this.clientKey(boardId, user.sub),
        );
        if (present) present.avatarUrl = user.avatarUrl;
        this.coordinator.emit(boardId, 'event:client:update', client);
        return Promise.resolve();
      });
    }
  }
}
