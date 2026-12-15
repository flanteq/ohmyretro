import {
  assertActiveBoard,
  assertGuestBoardUnexpired,
  assertLifecycleGeneration,
  BoardExpiredError,
  hasGuestBoardExpiry,
} from './trash/board-lifecycle';
import { BoardTrashService } from './trash/board-trash.service';
import type { BoardLifecycleReply } from './trash/board-trash.service';
import { VISIBILITY_FIELDS } from './board-visibility';
import { continuationCapability } from './series/types';
import { BoardMessage } from './board-message';
import {
  boardShape,
  boardSemantic,
  rejectAnonymousUpdate,
} from '../common/runtime-validation';
import {
  projectSnapshot,
  projectRefs,
  projectEdit,
  projectBoard,
  projectEventForViewer,
  projectOwnEdit,
  pick,
} from './board-projections';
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
import {
  Injectable,
  Logger,
  UseInterceptors,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ActionItemsService } from '../action-items/service';
import { actionItemBoardCapabilities } from '../action-items/policy';
import {
  actionItemInput,
  revision as validateRevision,
} from '../action-items/validation';
import type {
  ActionItemOperation,
  ActionItemViewer,
  DeleteConfirmation,
} from '../action-items/types';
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
import { SessionService, type SessionHandle } from '../auth/session.service';
import { SecuritySettings } from '../auth/security.settings';
import { RateLimiter, RateLimitError } from '../auth/rate-limiter';
import { BoardSnapshotReadBudget } from './board-snapshot-read-budget';
import {
  BoardSnapshotCache,
  SnapshotCandidate,
  isSnapshotRevision,
} from './board-snapshot-cache';
import type { BoardSnapshotCore } from './board-snapshot-core';
import { BoardClient } from './boards.types';
import * as cookie from 'cookie';
import { BoardsRepository } from './boards.repository';
import { AuthUserExtended } from '../auth/auth.context';
import { PermissionService } from '../permissions/permissions.service';
import { IcebreakerService } from 'src/icebreaker/icebreaker.service';
import { RetroPhase, BoardRole } from './boards.policy';
import {
  CommandInput,
  CleanupRef,
  UUID,
  businessInput,
  commandError,
  validateCommand,
  validateUnseen,
} from './board-command.types';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { CardEditLocks } from './card-edit-locks';
import { BoardCoordinator } from './board-coordinator';
import {
  BOARD_PROTOCOL,
  type LostPresentationLeader,
  type PresentationPlan,
  type PresentationStart,
  type PresentationStop,
  type PresentationSwitch,
  type PresentationHandSet,
  type PresentationHandLower,
  type PresentationHandPlan,
  type PresentationReaction,
  type PresentationReactionPlan,
} from './board-presentation';
import { BoardTransaction } from './board-transaction';
import {
  BoardCapacity,
  CapacityToken,
  RECONNECT_GRACE_MS,
} from './board-capacity';

type SocketEvents = Record<string, (...args: unknown[]) => void>;
export type BoardBinding = {
  boardId: string;
  joinRequestId: string;
  generation?: number;
  admissionId?: string;
  boardProtocol?: typeof BOARD_PROTOCOL;
  lifecycleGeneration?: string;
  expectedLifecycleGeneration?: string;
};
export type BoardSocketData = {
  user?: AuthUserExtended & { exp?: number };
  boardBinding?: BoardBinding;
  closedBinding?: BoardBinding;
  explicitLogout?: boolean;
  authSession?: string;
  replacedBinding?: BoardBinding;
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
export type BoardJoinRequest = BoardRequest & {
  boardProtocol: typeof BOARD_PROTOCOL;
  admissionId: string;
  admissionMode: 'enter' | 'resume';
};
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
  edit?: CardEdit | { cardId: string; editId: string };
  commandId?: string;
  joinRequestId?: string;
  replayed?: boolean;
};
export type DurableSuccess = {
  lifecycleGeneration?: string;
  lifecycle?: BoardLifecycleReply['lifecycle'];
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
type EmptyStop = {
  boardId: string;
  version: number;
  revision?: string;
  timer?: BoardTimerSnapshot | null;
};
type QualificationCandidate = {
  socket: BoardSocket;
  user: Readonly<AuthUserExtended>;
  binding: BoardBinding;
  sessionGeneration: number;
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
  private readonly avatarHeads = new Map<string, Map<string, string | null>>();
  private readonly capacity: BoardCapacity;
  private readonly terminalLeaves = new WeakSet<BoardSocket>();
  private readonly emptyStopsQueued = new Set<string>();
  private readonly startupResumeUntil = Date.now() + RECONNECT_GRACE_MS;
  private startupRecoveryDone = false;
  private readonly logger = new Logger(BoardsGateway.name);
  private uncertainAdmissions = new Set<string>();
  private pendingReplacements = new Set<string>();
  private promotionReservations = new Map<
    string,
    { oldIds: Set<string>; session: SessionHandle }
  >();
  private replacementTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private receipts: CommandReceiptsRepository;
  private shuttingDown = false;
  private readonly snapshotReads: BoardSnapshotReadBudget;
  private readonly snapshotCache: BoardSnapshotCache;
  private readonly presentationChecks = new Set<string>();
  private readonly presentationLosses = new Map<
    string,
    { leaders: LostPresentationLeader[] }
  >();
  private readonly presentationPlans = new WeakMap<
    BoardRow,
    PresentationPlan
  >();
  private readonly guestExpiries = new Map<
    string,
    { deadline: number; timer?: ReturnType<typeof setTimeout> }
  >();
  private readonly admittedGuestWrites = new Map<string, symbol>();

  onModuleDestroy() {
    this.shuttingDown = true;
    this.snapshotReads.close();
    this.snapshotCache.close();
    this.cardEdits.destroy();
    this.coordinator.presentation.destroy();
    this.presentationLosses.clear();
    this.presentationChecks.clear();
    for (const { timer } of this.guestExpiries.values()) clearTimeout(timer);
    this.guestExpiries.clear();
    for (const present of this.boardClients.values())
      if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
    this.boardClients.clear();
    this.capacity.clear();
    this.promotionReservations.clear();
    for (const timer of this.replacementTimers.values()) clearTimeout(timer);
    this.replacementTimers.clear();
  }

  async validateInput(event: string, data: unknown, client: BoardSocket) {
    this.assertCurrentAuth(client);
    boardShape(event, data);
    const input = data as MutationInput & Record<string, unknown>;
    const durable = ![
      'board:join',
      'board:sync',
      'board:progress',
      'card:edit:heartbeat',
      'card:edit:cancel',
      'card:grab',
      'card:release',
      'icebreaker:renew',
    ].includes(event);
    if (durable) validateCommand(input as CommandInput);
    try {
      boardSemantic(event, input);
    } catch (invalid) {
      // Only previously accepted legacy inputs need this extra lookup. The
      // transaction repeats the authoritative lookup after the original barrier.
      if (
        !durable ||
        event === 'board:cue' ||
        event === 'card:edit:start' ||
        event.startsWith('presentation:')
      )
        throw invalid;
      const receipt = await this.sessions.read(client.data.user!, (db) =>
        this.receipts.lookup(
          db,
          client.data.user!.sub,
          input.boardId,
          event,
          input as CommandInput,
          this.sessions.fingerprint(event, businessInput(input)),
        ),
      );
      if (!receipt) throw invalid;
    }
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

  private async assertPlacementHintAllowed(
    user: AuthUserExtended,
    boardId: string,
    context: BoardTransaction,
    source: { author: string },
  ) {
    let denial: Error | undefined;
    for (const action of ['card:move', 'card:group', 'card:ungroup'] as const) {
      try {
        await this.permissionService.assertCan(
          user,
          boardId,
          action,
          source,
          context,
        );
        return;
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !['CARD_MOVE_FORBIDDEN', 'ACTION_NOT_ALLOWED_IN_PHASE'].includes(
            error.message,
          )
        )
          throw error;
        denial ??= error;
      }
    }
    throw denial ?? new Error('CARD_MOVE_FORBIDDEN');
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
    private readonly coordinator: BoardCoordinator = new BoardCoordinator(
      settings,
    ),
    receipts?: CommandReceiptsRepository,
    @Optional() private readonly actionItems?: ActionItemsService,
    @Optional() private readonly trash?: BoardTrashService,
  ) {
    this.capacity = new BoardCapacity(
      settings.limits.maxConcurrentBoards,
      settings.limits.maxUsersPerBoard,
    );
    this.snapshotReads = new BoardSnapshotReadBudget(rates);
    this.snapshotCache = new BoardSnapshotCache(coordinator.epoch);
    sessions.setTerminal((session, reason) =>
      this.disconnectSession(session.sub, session.id, reason),
    );
    this.receipts = receipts ?? new CommandReceiptsRepository(boardsRepo);
    coordinator.setDeletedHandler((boardId) => this.teardownBoard(boardId));
    coordinator.setReconciler((context) => this.reconcile(context));
    this.cardEdits = coordinator.edits;
    coordinator.setStreamPublisher((socketId, event, payload, volatile) => {
      const client = this.sockets.get(socketId);
      if (!client) throw new Error('AUTH_UNAUTHORIZED');
      this.assertCurrentAuth(client);
      const binding = client.data.boardBinding;
      if (!binding) throw new Error('BOARD_NOT_JOINED');
      if (
        (payload as { event?: string }).event !== 'event:board:expired' &&
        this.guestExpiryDue(binding.boardId)
      )
        return;
      const anonymous = coordinator.anonymous(binding.boardId);
      // Missing trusted mode must never fall back to an ordinary publication.
      if (anonymous === undefined) throw new Error('BOARD_NOT_JOINED');
      if (anonymous) {
        const envelope = payload as {
          changes?: { event: string; payload: unknown }[];
          event?: string;
          payload?: unknown;
        };
        const viewer = { anonymous, userId: client.data.user!.sub };
        payload = envelope.changes
          ? {
              ...envelope,
              changes: envelope.changes.map((change) => ({
                event: change.event,
                payload: projectEventForViewer(
                  change.event,
                  change.payload,
                  viewer,
                ),
              })),
            }
          : {
              ...envelope,
              payload: projectEventForViewer(
                envelope.event!,
                envelope.payload,
                viewer,
              ),
            };
      }
      if (volatile) {
        const binding = client.data.boardBinding;
        const cursor = coordinator.cursor(socketId);
        if (
          !binding ||
          !cursor ||
          binding.boardId !== cursor.boardId ||
          binding.joinRequestId !== cursor.joinRequestId
        )
          return;
        this.assertBinding(client, binding.boardId, binding);
        client.volatile.emit(event, payload);
      } else client.emit(event, payload);
    });
  }

  // R7's HTTP and WS adapters share this exact transactional command path.
  private async actionItemCommand(
    op: ActionItemOperation,
    raw: unknown,
    user: AuthUserExtended,
    socket?: BoardSocket,
  ) {
    let release: (() => void) | undefined;
    const commandId = (raw as { commandId?: string })?.commandId;
    try {
      const input = actionItemInput(op, raw);
      const boardId = input.boardId;
      const binding = socket?.data.boardBinding;
      const assertSocket = () => {
        if (socket) {
          this.assertBinding(socket, boardId, input);
          if (binding !== socket.data.boardBinding)
            throw new Error('BOARD_NOT_JOINED');
        }
      };
      assertSocket();
      this.rates.take('durable', `${user.sub}:${boardId}`);
      this.rates.take('actor', user.sub);
      this.rates.take('board', boardId);
      release = this.rates.admit(user.sub, boardId);
      const fingerprint = this.sessions.fingerprint(op, businessInput(input));
      const result = await this.coordinator.run(boardId, async () => {
        assertSocket();
        let value: ActionItemViewer | null = null;
        let replay: CommandReceipt | null = null;
        let changed = false,
          resourceGone = false,
          marker: string | undefined;
        let refs: CommandRefs = { boardId };
        let calendar:
          | { today: string; todayUtc: string; timeZone: string }
          | undefined;
        let common: unknown;
        let removed: { id: string; boardId: string } | undefined;
        await this.sessionTransaction(user, async (db) => {
          const board = (
            await db.query<BoardRow>(
              'SELECT * FROM boards WHERE id=$1 FOR UPDATE',
              [boardId],
            )
          ).rows[0];
          assertSocket();
          if (socket) await this.assertAdmission(socket, boardId, db);
          assertActiveBoard(board);
          await this.assertGuestAvailable(db, board);
          assertLifecycleGeneration(board, input.expectedLifecycleGeneration);
          const context = { board, client: db };
          calendar = await this.actionItems!.repo.calendar(db);
          const role = await this.actionItems!.role(context, user.sub);
          if (!role) throw new Error('ACCESS_DENIED');
          await this.reconcile(context);
          replay = await this.receipts.lookup(
            db,
            user.sub,
            boardId,
            op,
            input,
            fingerprint,
          );
          if (replay) {
            refs = replay.refs;
            changed = replay.changed;
            const item = refs.actionItemId
              ? await this.actionItems!.repo.get(boardId, refs.actionItemId, db)
              : null;
            resourceGone = !item;
            if (item)
              value = (
                await this.actionItems!.viewers([item], context, user, role)
              )[0];
          } else {
            const outcome = await this.actionItems!.execute(
              context,
              user,
              op,
              input,
              role,
            );
            refs = { boardId, actionItemId: outcome.item.id };
            changed = outcome.changed;
            if (outcome.deleted) {
              resourceGone = true;
              removed = { id: outcome.item.id, boardId };
            } else {
              value = (
                await this.actionItems!.viewers(
                  [outcome.item],
                  context,
                  user,
                  role,
                )
              )[0];
              if (changed)
                common = (
                  await this.actionItems!.common([outcome.item], db)
                )[0];
            }
            const marked = await db.query<{ commit_revision: string }>(
              `UPDATE boards SET commit_revision=commit_revision+1,last_activity_at=CASE WHEN $2 THEN clock_timestamp() ELSE last_activity_at END WHERE id=$1 RETURNING commit_revision`,
              [boardId, changed],
            );
            marker = String(marked.rows[0].commit_revision);
            await this.receipts.record(
              db,
              user.sub,
              boardId,
              op,
              input,
              fingerprint,
              boardId,
              changed,
              refs,
              [],
              marker,
            );
          }
          assertSocket();
        });
        if (marker) this.coordinator.remember(boardId, marker);
        if (common) {
          try {
            this.coordinator.emit(boardId, 'event:action-item:upsert', common);
          } catch {
            this.coordinator.dirty(boardId);
          }
        }
        if (removed) {
          try {
            this.coordinator.emit(boardId, 'event:action-item:delete', removed);
          } catch {
            this.coordinator.dirty(boardId);
          }
        }
        return {
          ok: true as const,
          status: changed ? ('applied' as const) : ('noop' as const),
          commandId: input.commandId,
          ...calendar,
          replayed: !!replay,
          result: {
            refs: projectRefs(refs),
            ...(resourceGone ? { resourceGone: true } : {}),
          },
          stream: socket ? this.coordinator.cursor(socket.id) : null,
          needsSync: !!replay,
          ...(!socket ? { value } : {}),
        };
      });
      return {
        ...result,
        lifecycleGeneration: input.expectedLifecycleGeneration ?? '0',
        stream:
          socket && socket.data.boardBinding === binding
            ? this.coordinator.cursor(socket.id)
            : null,
        needsSync:
          result.needsSync ||
          (socket
            ? this.coordinator.needsSync(socket.id)
            : this.coordinator.hasDirty(boardId)),
      };
    } catch (error) {
      return commandError(error, commandId);
    } finally {
      release?.();
    }
  }

  @SubscribeMessage('action-item:create')
  @BoardMessage('action-item:create')
  handleActionItemCreate(
    @MessageBody() data: unknown,
    @ConnectedSocket() socket: BoardSocket,
  ) {
    return this.actionItemCommand(
      'action-item:create',
      data,
      socket.data.user!,
      socket,
    );
  }
  @SubscribeMessage('action-item:delete')
  @BoardMessage('action-item:delete')
  handleActionItemDelete(
    @MessageBody() data: unknown,
    @ConnectedSocket() socket: BoardSocket,
  ) {
    return this.actionItemCommand(
      'action-item:delete',
      data,
      socket.data.user!,
      socket,
    );
  }
  httpActionItemDelete(
    boardId: string,
    actionItemId: string,
    user: AuthUserExtended,
    body: Record<string, unknown>,
  ) {
    return this.actionItemCommand(
      'action-item:delete',
      { ...body, boardId, actionItemId },
      user,
    );
  }
  @SubscribeMessage('action-item:update')
  @BoardMessage('action-item:update')
  handleActionItemUpdate(
    @MessageBody() data: unknown,
    @ConnectedSocket() socket: BoardSocket,
  ) {
    return this.actionItemCommand(
      'action-item:update',
      data,
      socket.data.user!,
      socket,
    );
  }
  @SubscribeMessage('action-item:status:set')
  @BoardMessage('action-item:status:set')
  handleActionItemStatus(
    @MessageBody() data: unknown,
    @ConnectedSocket() socket: BoardSocket,
  ) {
    return this.actionItemCommand(
      'action-item:status:set',
      data,
      socket.data.user!,
      socket,
    );
  }
  httpActionItemUpdate(
    boardId: string,
    actionItemId: string,
    user: AuthUserExtended,
    body: Record<string, unknown>,
  ) {
    return this.actionItemCommand(
      'action-item:update',
      { ...body, boardId, actionItemId },
      user,
    );
  }
  httpActionItemStatus(
    boardId: string,
    actionItemId: string,
    user: AuthUserExtended,
    body: Record<string, unknown>,
  ) {
    return this.actionItemCommand(
      'action-item:status:set',
      { ...body, boardId, actionItemId },
      user,
    );
  }

  private assertCurrentAuth(client: BoardSocket) {
    this.sessions.current(client.data.user?.session);
    if (
      !client.connected ||
      this.shuttingDown ||
      !client.data.user ||
      client.data.explicitLogout ||
      (client.data.user.exp && client.data.user.exp * 1000 <= Date.now())
    )
      throw new Error('AUTH_UNAUTHORIZED');
  }

  private assertReadPrincipal(
    client: BoardSocket,
    user: Readonly<AuthUserExtended>,
  ) {
    this.assertCurrentAuth(client);
    if (
      client.data.user!.sub !== user.sub ||
      client.data.user!.session !== user.session
    )
      throw new Error('AUTH_UNAUTHORIZED');
  }

  private assertBinding(
    client: BoardSocket,
    boardId: string,
    data?: { joinRequestId?: string; expectedLifecycleGeneration?: string },
  ) {
    this.assertCurrentAuth(client);
    if (
      client.data.replacedBinding?.boardId === boardId &&
      (!data?.joinRequestId ||
        data.joinRequestId === client.data.replacedBinding.joinRequestId)
    )
      throw new Error('BOARD_CONNECTION_REPLACED');
    const binding = client.data.boardBinding;
    if (binding && data && data !== binding)
      assertLifecycleGeneration(
        {
          lifecycle_generation: binding.lifecycleGeneration ?? '0',
        },
        data.expectedLifecycleGeneration,
      );
    if (binding && binding.boardProtocol !== BOARD_PROTOCOL)
      throw new Error('PROTOCOL_MISMATCH');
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

  private replaceBinding(client: BoardSocket, closeTransport = true) {
    const binding = client.data.boardBinding;
    if (!binding) return;
    const cursor = this.coordinator.cursor(client.id);
    client.data.replacedBinding = binding;
    this.joins.set(client.id, (this.joins.get(client.id) ?? 0) + 1);
    try {
      client.emit('board:signal', {
        ...cursor,
        boardId: binding.boardId,
        joinRequestId: binding.joinRequestId,
        event: 'event:board:connection:replaced',
        payload: {
          code: 'BOARD_CONNECTION_REPLACED',
          admissionId: binding.admissionId,
        },
      });
    } catch {
      /* Terminal command/resume fallback remains authoritative. */
    }
    this.detach(client, true);
    // Close only the replaced transport. Missed controls recover via stale resume.
    this.releaseSocketSlot(client.id);
    if (closeTransport) client.conn?.close();
  }

  messageResult(_result: unknown, client: BoardSocket) {
    if (client.data.replacedBinding && !client.data.boardBinding) {
      const timer = setTimeout(() => client.conn?.close(), 0);
      timer.unref?.();
    }
  }

  inputFailure(event: string, error: unknown, client: BoardSocket) {
    if (
      event === 'board:join' &&
      ((error instanceof Error && error.message === 'PROTOCOL_MISMATCH') ||
        this.pendingReplacements.has(client.id))
    ) {
      this.releaseSocketSlot(client.id);
      const timer = setTimeout(() => client.disconnect(true), 0);
      timer.unref?.();
    }
  }

  private promoteSocket(client: BoardSocket) {
    this.promotionReservations.delete(client.id);
    this.pendingReplacements.delete(client.id);
    clearTimeout(this.replacementTimers.get(client.id));
    this.replacementTimers.delete(client.id);
  }

  private effectiveWorking(session?: SessionHandle) {
    let working = session
      ? session.sockets -
        [...this.pendingReplacements].filter(
          (id) => this.socketSlots.get(id) === session,
        ).length
      : this.socketSlots.size - this.pendingReplacements.size;
    const credits = new Set<string>();
    for (const reservation of this.promotionReservations.values()) {
      if (session && reservation.session !== session) continue;
      working++;
      for (const id of reservation.oldIds)
        if (
          this.socketSlots.has(id) &&
          !this.pendingReplacements.has(id) &&
          (!session || this.socketSlots.get(id) === session)
        )
          credits.add(id);
    }
    return working - credits.size;
  }

  private reservePromotion(client: BoardSocket, key: string) {
    if (!this.pendingReplacements.has(client.id)) return;
    const session = client.data.user!.session!;
    const oldIds = new Set(
      [...(this.boardClients.get(key)?.sockets ?? [])].filter(
        (id) => id !== client.id,
      ),
    );
    this.promotionReservations.set(client.id, { oldIds, session });
    if (
      this.effectiveWorking() > this.settings.limits.sockets ||
      this.effectiveWorking(session) > this.settings.limits.socketsPerSession
    ) {
      this.promotionReservations.delete(client.id);
      throw new RateLimitError(1000);
    }
  }

  private async assertAdmission(
    client: BoardSocket,
    boardId: string,
    db: PoolClient,
    readUser?: Readonly<AuthUserExtended>,
  ) {
    if (readUser) this.assertReadPrincipal(client, readUser);
    const user = readUser ?? client.data.user!;
    const key = this.clientKey(boardId, user.sub);
    if (!this.uncertainAdmissions.has(key)) return;
    const latest = await db.query<{ admission_id: string }>(
      'SELECT admission_id FROM board_admissions WHERE board_id=$1 AND user_id=$2',
      [boardId, user.sub],
    );
    if (readUser) this.assertReadPrincipal(client, readUser);
    if (
      latest.rows[0]?.admission_id !== client.data.boardBinding?.admissionId
    ) {
      this.replaceBinding(client, false);
      this.uncertainAdmissions.delete(key);
      throw new Error('BOARD_CONNECTION_REPLACED');
    }
    this.uncertainAdmissions.delete(key);
  }

  private async reconcile(context: BoardTransaction, presentation = true) {
    assertActiveBoard(context.board);
    const boardId = context.board.id;
    this.coordinator.rememberBoard({
      id: boardId,
      anonymous: context.board.anonymous ?? false,
    });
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
    if (presentation) await this.reconcilePresentation(context);
  }

  private applyPresentation(plan: PresentationPlan) {
    if (plan.replayed) return;
    const state = this.coordinator.presentation.commit(plan);
    if (plan.changed)
      this.coordinator.emit(plan.boardId, 'state:presentation', state);
  }

  private stagePresentation(
    context: BoardTransaction,
    plan: PresentationPlan,
    guard?: () => boolean,
  ) {
    this.presentationPlans.set(context.board, plan);
    this.boardsRepo.afterCommit(
      context.client,
      `presentation:${context.board.id}`,
      () => {
        if (guard && !guard()) {
          this.queuePresentationCheck(context.board.id);
          return;
        }
        this.applyPresentation(plan);
      },
      () => {
        this.coordinator.dirty(context.board.id);
        this.queuePresentationCheck(context.board.id);
      },
    );
  }

  private presentationCandidates(boardId: string) {
    const candidates: QualificationCandidate[] = [];
    for (const socket of this.sockets.values()) {
      const binding = socket.data.boardBinding,
        user = socket.data.user;
      if (!binding || binding.boardId !== boardId || !user?.session) continue;
      const candidate = {
        socket,
        binding,
        user: Object.freeze({ ...user }),
        sessionGeneration: user.session.generation,
      };
      if (this.qualificationCandidateCurrent(candidate, boardId))
        candidates.push(candidate);
    }
    return candidates;
  }

  private async presentationEligible(
    context: BoardTransaction,
    principals: readonly LostPresentationLeader[],
  ) {
    if (!principals.length)
      return { roles: new Set<string>(), live: new Set<string>() };
    const { rows } = await context.client.query<{
      id: string;
      user_id: string;
      live: boolean;
    }>(
      `SELECT p.session_id AS id,p.user_id,COALESCE(s.revoked_at IS NULL AND s.expires_at>clock_timestamp(),false) AS live
       FROM unnest($2::uuid[],$3::text[]) p(user_id,session_id)
       JOIN board_members m ON m.user_id=p.user_id AND m.board_id=$1
       LEFT JOIN auth_sessions s ON s.id=p.session_id AND s.user_id=p.user_id
       WHERE m.role IN ('owner','moderator')`,
      [
        context.board.id,
        principals.map((principal) => principal.userId),
        principals.map((principal) => principal.authSessionId),
      ],
    );
    return {
      roles: new Set(rows.map((row) => `${row.user_id}:${row.id}`)),
      live: new Set(
        rows.filter((row) => row.live).map((row) => `${row.user_id}:${row.id}`),
      ),
    };
  }

  private async reconcilePresentation(context: BoardTransaction) {
    const boardId = context.board.id,
      presentation = this.coordinator.presentation;
    const state = presentation.read(boardId);
    if (!state.sessionId) return;
    const loss = this.presentationLosses.get(boardId);
    const candidates = this.presentationCandidates(boardId);
    const live = candidates.map((candidate) => ({
      userId: candidate.user.sub,
      authSessionId: candidate.user.session!.id,
      expiresAt: candidate.user.session!.expiresAt,
    }));
    const lost = [
      ...presentation.lostLeaders(boardId),
      ...(loss?.leaders ?? []),
    ];
    const eligible = await this.presentationEligible(context, [
      ...live,
      ...lost,
    ]);
    const leaders = candidates.filter(
      (candidate) =>
        eligible.live.has(
          `${candidate.user.sub}:${candidate.user.session!.id}`,
        ) && this.qualificationCandidateCurrent(candidate, boardId),
    );
    const currentLost = lost.filter(
      (leader) =>
        eligible.live.has(`${leader.userId}:${leader.authSessionId}`) &&
        leader.expiresAt > Date.now(),
    );
    const invalidLost = presentation
      .lostLeaders(boardId)
      .some(
        (leader) =>
          !eligible.live.has(`${leader.userId}:${leader.authSessionId}`) ||
          leader.expiresAt <= Date.now(),
      );
    const terminalLeader = (loss?.leaders ?? []).some(
      (leader) =>
        leader.terminal &&
        eligible.roles.has(`${leader.userId}:${leader.authSessionId}`),
    );
    const mustStop =
      context.board.phase !== 'discussion' ||
      (state.leaderLostDeadline !== null &&
        state.leaderLostDeadline <= Date.now());
    if (!mustStop && this.presentationLosses.get(boardId) !== loss) {
      // A disconnect during eligibility must be evaluated with a fresh cohort.
      this.queuePresentationCheck(boardId);
      return;
    }
    let plan: PresentationPlan | null = null;
    if (mustStop) plan = presentation.prepareSystemStop(boardId);
    else if (leaders.length) plan = presentation.prepareLeaderRestore(boardId);
    else if (terminalLeader || invalidLost || !currentLost.length)
      plan = presentation.prepareSystemStop(boardId);
    else if (state.leaderLostDeadline === null)
      plan = presentation.prepareLeaderLoss(boardId, currentLost);
    if (plan)
      this.stagePresentation(
        context,
        plan,
        leaders.length &&
          plan.state.sessionId !== null &&
          plan.state.leaderLostDeadline === null
          ? () =>
              leaders.some((candidate) =>
                this.qualificationCandidateCurrent(candidate, boardId),
              )
          : undefined,
      );
    this.boardsRepo.afterCommit(
      context.client,
      `presentation-loss:${boardId}`,
      () => {
        if (this.presentationLosses.get(boardId) === loss)
          this.presentationLosses.delete(boardId);
      },
      () => this.coordinator.dirty(boardId),
    );
  }

  private queuePresentationCheck(boardId: string) {
    if (
      this.shuttingDown ||
      !this.coordinator.presentation.read(boardId).sessionId ||
      this.presentationChecks.has(boardId)
    )
      return;
    this.presentationChecks.add(boardId);
    const loss = this.presentationLosses.get(boardId);
    void this.coordinator
      .run(boardId, async () => {
        if (!this.coordinator.presentation.read(boardId).sessionId) return;
        try {
          await this.boardsRepo.withBoardTransaction(boardId, (context) =>
            this.reconcilePresentation(context),
          );
        } catch (error) {
          if (error instanceof BoardExpiredError)
            this.expireGuestBoard(boardId);
          else if ((error as Error).message === 'BOARD_NOT_FOUND')
            this.coordinator.deleted(boardId);
          else this.coordinator.dirty(boardId);
        }
      })
      .finally(() => {
        this.presentationChecks.delete(boardId);
        if (
          this.presentationLosses.has(boardId) &&
          this.presentationLosses.get(boardId) !== loss
        )
          this.queuePresentationCheck(boardId);
      });
  }

  private recordPresentationLoss(
    boardId: string,
    user: AuthUserExtended | undefined,
    immediate: boolean,
  ) {
    if (!this.coordinator.presentation.read(boardId).sessionId) return;
    const previous = this.presentationLosses.get(boardId);
    const leaders = [...(previous?.leaders ?? [])];
    if (user?.session) {
      const index = leaders.findIndex(
        (leader) =>
          leader.userId === user.sub &&
          leader.authSessionId === user.session!.id,
      );
      if (index >= 0)
        leaders[index] = {
          ...leaders[index],
          terminal: immediate || leaders[index].terminal,
        };
      else
        leaders.push({
          userId: user.sub,
          authSessionId: user.session.id,
          expiresAt: user.session.expiresAt,
          lostAt: Date.now(),
          terminal: immediate,
        });
    }
    this.presentationLosses.set(boardId, { leaders });
    this.queuePresentationCheck(boardId);
  }

  private async assertPresentationUnlocked(
    context: BoardTransaction,
    ids: string[],
  ) {
    const state =
      this.presentationPlans.get(context.board)?.state ??
      this.coordinator.presentation.read(context.board.id);
    if (!state.targetCardId || context.board.phase !== 'discussion') return;
    const protectedIds = await this.cardsService.getCardFamilyIds(
      context.board.id,
      state.targetCardId,
      context.client,
    );
    if (ids.some((id) => protectedIds.includes(id.toLowerCase())))
      throw new Error('PRESENTATION_TARGET_LOCKED');
  }

  private qualificationCandidateCurrent(
    candidate: QualificationCandidate,
    boardId: string,
  ) {
    const { socket, user, binding } = candidate;
    try {
      this.assertReadPrincipal(socket, user);
      this.assertBinding(socket, boardId, binding);
      return (
        this.sockets.get(socket.id) === socket &&
        socket.data.boardBinding === binding &&
        socket.data.user!.session === user.session &&
        user.session!.generation === candidate.sessionGeneration &&
        this.socketToUser.get(socket.id) === this.clientKey(boardId, user.sub)
      );
    } catch (error) {
      if (
        error instanceof Error &&
        [
          'AUTH_UNAUTHORIZED',
          'AUTH_UNAVAILABLE',
          'BOARD_NOT_JOINED',
          'BOARD_CONNECTION_REPLACED',
          'BOARD_NOT_FOUND',
        ].includes(error.message)
      )
        return false;
      throw error;
    }
  }

  private captureQualificationCohort(boardId: string) {
    const candidates: QualificationCandidate[] = [];
    for (const socket of this.sockets.values()) {
      const binding = socket.data.boardBinding,
        user = socket.data.user;
      if (
        !binding ||
        binding.boardId !== boardId ||
        !binding.admissionId ||
        !user?.session
      )
        continue;
      const candidate = {
        socket,
        binding,
        user: Object.freeze({ ...user }),
        sessionGeneration: user.session.generation,
      };
      if (this.qualificationCandidateCurrent(candidate, boardId))
        candidates.push(candidate);
    }
    return candidates;
  }

  private async lockQualificationCohort(db: PoolClient, boardId: string) {
    const candidates = this.captureQualificationCohort(boardId);
    const locked = new Map<string, string>();
    // Reuse the full canonical auth guard, not a second session validity model.
    // Shared locks are stable-ordered; no board lock has been acquired yet.
    for (const candidate of [...candidates].sort((a, b) =>
      a.user.session!.id.localeCompare(b.user.session!.id),
    )) {
      const id = candidate.user.session!.id;
      if (locked.has(id)) continue;
      try {
        await this.sessions.lock(db, candidate.user);
        locked.set(id, candidate.user.sub);
      } catch (error) {
        if (!(error instanceof UnauthorizedException)) throw error;
      }
    }
    return candidates.filter(
      (c) => locked.get(c.user.session!.id) === c.user.sub,
    );
  }

  private async qualifyOnlineCohort(
    context: BoardTransaction,
    candidates: QualificationCandidate[],
  ) {
    const valid: QualificationCandidate[] = [];
    for (const candidate of candidates) {
      if (!this.qualificationCandidateCurrent(candidate, context.board.id))
        continue;
      try {
        await this.sessions.final(context.client, candidate.user);
        valid.push(candidate);
      } catch (error) {
        if (!(error instanceof UnauthorizedException)) throw error;
      }
    }
    // Final in-memory presence guard immediately precedes SQL qualification.
    // SQL rechecks admission, ACL and wall-clock expiry under the held locks.
    const byUser = new Map(
      valid
        .filter((c) => this.qualificationCandidateCurrent(c, context.board.id))
        .map((c) => [c.user.sub, c]),
    );
    const rows = [...byUser.values()];
    for (let offset = 0; offset < rows.length; offset += 50) {
      const chunk = rows
        .slice(offset, offset + 50)
        .filter((c) => this.qualificationCandidateCurrent(c, context.board.id))
        .map((c) => ({
          userId: c.user.sub,
          sessionId: c.user.session!.id,
          admissionId: c.binding.admissionId!,
        }));
      await this.boardsRepo.qualifyOnlineParticipants(
        context.board.id,
        chunk,
        context.client,
      );
    }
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
    const admission = Symbol();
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
          ? this.sessions.fingerprint(op, businessInput(data))
          : '';
        const postCommit: (() => void | Promise<void>)[] = [];
        const receiptState: { replay: CommandReceipt | null } = {
          replay: null,
        };
        let resourceGone = false;
        let boardMissing = false;
        let revision: string | undefined;
        let changed = false;
        let refs: CommandRefs = {};
        const cleanup: CleanupRef[] = [];
        let value: EphemeralSuccess | undefined;
        await this.sessionTransaction(user, async (db) => {
          const phaseCohort =
            op === 'phase:set' &&
            (data as MutationInput & { targetPhase?: string }).targetPhase ===
              'brainstorm'
              ? await this.lockQualificationCohort(db, boardId)
              : [];
          // A legacy-invalid preflight is only a hint. Recheck it after queue
          // wait and the current session barrier, before touching board data.
          if (op) {
            let invalid: Error | undefined;
            try {
              boardSemantic(op, data);
            } catch (error) {
              invalid =
                error instanceof Error ? error : new Error('SERVER_ERROR');
            }
            if (
              invalid &&
              !(await this.receipts.lookup(
                db,
                user.sub,
                boardId,
                op,
                data as CommandInput,
                fingerprint,
              ))
            )
              throw invalid;
          }
          const locked = await db.query<BoardRow>(
            'SELECT * FROM boards WHERE id=$1 FOR UPDATE',
            [boardId],
          );
          this.assertBinding(client, boardId, data);
          await this.assertAdmission(client, boardId, db);
          if (binding !== client.data.boardBinding)
            throw new Error('BOARD_NOT_JOINED');
          const board = locked.rows[0];
          if (board) {
            assertActiveBoard(board);
            await this.assertGuestAvailable(db, board);
            assertLifecycleGeneration(board, data.expectedLifecycleGeneration);
            if (durable && hasGuestBoardExpiry(board))
              this.admittedGuestWrites.set(boardId, admission);
          }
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
              boardMissing = true;
              return;
            }
            throw new Error('BOARD_NOT_FOUND');
          }
          if (!receiptState.replay && op) boardSemantic(op, data);
          if (board) await this.reconcile({ board, client: db });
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
          if (
            op === 'phase:set' &&
            board.phase === 'created' &&
            context.changed &&
            (data as MutationInput & { targetPhase?: string }).targetPhase ===
              'brainstorm'
          )
            await this.qualifyOnlineCohort(context, phaseCohort);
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
              refs: boardMissing ? {} : projectRefs(receiptState.replay.refs),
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
            client.data.boardBinding === binding &&
            !this.coordinator.isExpiring(boardId)
              ? this.coordinator.cursor(client.id)
              : null;
        if ('needsSync' in result && op)
          result.needsSync =
            !!result.needsSync || this.coordinator.needsSync(client.id);
        return result;
      })
      .catch((error) => commandError(error, data?.commandId))
      .finally(() => {
        if (this.admittedGuestWrites.get(boardId) === admission)
          this.admittedGuestWrites.delete(boardId);
        release();
      });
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
    const hand = this.coordinator.presentation.removeHand(
      present.boardId,
      present.id,
    );
    if (hand)
      this.coordinator.emit(present.boardId, 'state:presentation:hand', hand);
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
    for (const boardId of this.coordinator.presentation.activeBoards())
      if (
        this.coordinator.presentation
          .lostLeaders(boardId)
          .some((leader) => leader.authSessionId === session)
      ) {
        const previous = this.presentationLosses.get(boardId);
        const leaders = [
          ...(previous?.leaders ?? []),
          ...this.coordinator.presentation
            .lostLeaders(boardId)
            .filter((leader) => leader.authSessionId === session)
            .map((leader) => ({ ...leader, terminal: true })),
        ];
        this.presentationLosses.set(boardId, { leaders });
        this.queuePresentationCheck(boardId);
      }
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
    for (const boardId of this.capacity.releaseSession(session))
      this.queueEmptyStop(boardId);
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
              this.settings.limits.sockets + this.settings.limits.socketReserve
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
    if (
      this.socketSlots.size >=
      this.settings.limits.sockets + this.settings.limits.socketReserve
    )
      throw new RateLimitError(1000);
    this.socketSlots.set(client.id, undefined);
    if (this.effectiveWorking() > this.settings.limits.sockets)
      this.pendingReplacements.add(client.id);
    client.conn.once('close', () => this.releaseSocketSlot(client.id));
    try {
      const token = cookie.parse(client.handshake.headers.cookie || '').token;
      const identity = await this.sessions.authenticate(token);
      if (!identity) throw new Error('AUTH_UNAUTHORIZED');
      if (client.handshake.auth?.sessionId !== identity.session.id)
        throw new Error('SESSION_CHANGED');
      this.sessions.current(identity.session);
      if (!this.socketSlots.has(client.id))
        throw new Error('AUTH_UNAUTHORIZED');
      const pending =
        this.pendingReplacements.has(client.id) ||
        this.effectiveWorking(identity.session) + 1 >
          this.settings.limits.socketsPerSession;
      if (
        pending &&
        [...this.pendingReplacements].some(
          (id) =>
            id !== client.id && this.socketSlots.get(id) === identity.session,
        )
      )
        throw new RateLimitError(1000);
      this.sessions.attach(identity.session, pending);
      this.socketSlots.set(client.id, identity.session);
      client.data.user = identity.user;
      client.data.authSession = identity.session.id;
      if (pending) {
        this.pendingReplacements.add(client.id);
        const timer = setTimeout(() => {
          if (this.replacementTimers.get(client.id) !== timer) return;
          this.releaseSocketSlot(client.id);
          client.disconnect(true);
        }, this.settings.limits.replacementTimeoutMs);
        timer.unref?.();
        this.replacementTimers.set(client.id, timer);
      }
    } catch (error) {
      this.releaseSocketSlot(client.id);
      throw error;
    }
  }
  private releaseSocketSlot(id: string) {
    this.promotionReservations.delete(id);
    this.pendingReplacements.delete(id);
    clearTimeout(this.replacementTimers.get(id));
    this.replacementTimers.delete(id);
    const h = this.socketSlots.get(id);
    this.socketSlots.delete(id);
    if (h) this.sessions.detach(h);
  }
  handleConnection(client: BoardSocket) {
    client.once('disconnecting', (reason: string) => {
      if (reason === 'client namespace disconnect')
        this.terminalLeaves.add(client);
    });
    this.sockets.set(client.id, client);
    this.assertCurrentAuth(client);
  }

  @SubscribeMessage('board:cue')
  @BoardMessage('board:cue')
  async handleBoardCue(
    @MessageBody() data: BoardRequest & CommandInput & { epoch: string },
    @ConnectedSocket() socket: BoardSocket,
  ) {
    let release: (() => void) | undefined;
    const binding = socket.data.boardBinding;
    const user = socket.data.user
      ? Object.freeze({ ...socket.data.user })
      : undefined;
    try {
      const assertCaptured = () => {
        if (!user) throw new Error('AUTH_UNAUTHORIZED');
        this.assertReadPrincipal(socket, user);
        this.assertBinding(socket, data.boardId, data);
        if (socket.data.boardBinding !== binding)
          throw new Error('BOARD_NOT_JOINED');
        if (data.epoch !== this.coordinator.epoch)
          throw new Error('BOARD_CUE_STALE');
      };
      assertCaptured();
      validateCommand(data);
      validateUnseen(data);
      this.coordinator.cue.admit(socket.data.user!.sub, data.boardId);
      release = this.rates.admit(socket.data.user!.sub, data.boardId);
      return await this.coordinator.run(data.boardId, async () => {
        assertCaptured();
        let reply:
          | {
              ok: true;
              status: 'applied' | 'noop';
              requestId: string;
              commandId: string;
              alreadyCelebrated: boolean;
            }
          | undefined;
        let installError: unknown;
        await this.withUserBoardTransaction(
          data.boardId,
          user!,
          async (context) => {
            assertCaptured();
            assertLifecycleGeneration(
              context.board,
              data.expectedLifecycleGeneration,
            );
            const admission = (
              await context.client.query<{ admission_id: string }>(
                'SELECT admission_id FROM board_admissions WHERE board_id=$1 AND user_id=$2',
                [data.boardId, user!.sub],
              )
            ).rows[0];
            if (
              !binding?.admissionId ||
              !admission ||
              admission.admission_id !== binding.admissionId
            )
              throw new Error('BOARD_CONNECTION_REPLACED');
            const role = await this.boardsService.roleGet(
              data.boardId,
              user!.sub,
              context.client,
              context.board,
            );
            if (!role) throw new Error('ACCESS_DENIED');
            validateUnseen(data);
            this.boardsRepo.afterCommit(
              context.client,
              `board-cue:${data.boardId}`,
              () => {
                assertCaptured();
                const signal = this.coordinator.cue.claim(
                  data.boardId,
                  String(context.board.lifecycle_generation ?? '0'),
                );
                if (signal)
                  this.coordinator.signal(
                    data.boardId,
                    'event:board:cue',
                    signal,
                    true,
                  );
                reply = {
                  ok: true,
                  status: signal ? 'applied' : 'noop',
                  requestId: data.requestId,
                  commandId: data.commandId,
                  alreadyCelebrated: !signal,
                };
              },
              (error) => {
                installError = error;
              },
            );
          },
          socket,
        );
        if (!reply)
          throw installError instanceof Error
            ? installError
            : new Error('AUTH_UNAVAILABLE');
        return reply;
      });
    } catch (error) {
      return commandError(error, data?.commandId);
    } finally {
      release?.();
    }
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
    socket?: BoardSocket,
  ) {
    return this.sessionTransaction(user, async (db) => {
      const { rows } = await db.query<BoardRow>(
        'SELECT * FROM boards WHERE id=$1 FOR UPDATE',
        [boardId],
      );
      assertActiveBoard(rows[0]);
      await this.assertGuestAvailable(db, rows[0]);
      if (socket)
        assertLifecycleGeneration(
          rows[0],
          socket.data.boardBinding?.lifecycleGeneration,
        );
      if (socket) await this.assertAdmission(socket, boardId, db, user);
      return operation({ client: db, board: rows[0] });
    });
  }

  private guestExpiryDue(boardId: string) {
    const expiry = this.guestExpiries.get(boardId);
    return !!expiry && expiry.deadline <= performance.now();
  }

  private trackGuestExpiry(boardId: string, deadline: number) {
    const previous = this.guestExpiries.get(boardId);
    if (previous?.deadline === deadline) return;
    clearTimeout(previous?.timer);
    const expiry = {
      deadline,
      timer: undefined as ReturnType<typeof setTimeout> | undefined,
    };
    this.guestExpiries.set(boardId, expiry);
    const schedule = (delay: number) => {
      expiry.timer = setTimeout(
        () => void check(),
        Math.min(Math.ceil(delay), 2 ** 31 - 1),
      );
      expiry.timer.unref?.();
    };
    const check = async () => {
      if (this.guestExpiries.get(boardId) !== expiry) return;
      if (!this.guestExpiryDue(boardId)) {
        schedule(expiry.deadline - performance.now());
        return;
      }
      try {
        const started = performance.now();
        const remaining = await this.boardsRepo.guestBoardRemainingMs(boardId);
        if (this.guestExpiries.get(boardId) !== expiry) return;
        if (remaining === null || remaining <= 0)
          this.expireGuestBoard(boardId);
        else {
          expiry.deadline = started + remaining;
          schedule(Math.max(expiry.deadline - performance.now(), 0));
        }
      } catch {
        if (this.guestExpiries.get(boardId) === expiry) schedule(1000);
      }
    };
    schedule(Math.max(deadline - performance.now(), 0));
  }

  private async assertGuestAvailable(db: PoolClient, board: BoardRow) {
    try {
      const started = performance.now();
      const remaining = await assertGuestBoardUnexpired(db, board);
      if (remaining !== undefined && this.guestExpiries.has(board.id))
        this.trackGuestExpiry(board.id, started + remaining);
    } catch (error) {
      if (
        error instanceof BoardExpiredError &&
        this.guestExpiries.has(board.id)
      )
        this.expireGuestBoard(board.id);
      throw error;
    }
  }

  private expireGuestBoard(boardId: string) {
    this.capacity.delete(boardId);
    this.coordinator.expired(boardId, this.admittedGuestWrites.has(boardId));
  }

  private async assertGuestResponseAvailable(
    boardId: string,
    hasExpiry = this.guestExpiries.has(boardId),
  ) {
    if (!hasExpiry) return;
    const started = performance.now();
    const remaining = await this.boardsRepo.guestBoardRemainingMs(boardId);
    if (remaining === null || remaining <= 0) {
      this.expireGuestBoard(boardId);
      throw new BoardExpiredError();
    }
    this.trackGuestExpiry(boardId, started + remaining);
  }

  private teardownBoard(boardId: string) {
    this.clearGuestExpiry(boardId);
    this.coordinator.forgetBoard(boardId);
    this.presentationLosses.delete(boardId);
    this.snapshotCache.delete(boardId);
    for (const client of this.sockets.values())
      if (client.data.boardBinding?.boardId === boardId) {
        client.data.closedBinding = client.data.boardBinding;
        client.data.boardBinding = undefined;
        this.coordinator.unsubscribe(client.id);
        this.socketToUser.delete(client.id);
        this.startMemos.delete(client.id);
        void client.leave(boardId);
      }
    for (const [key, present] of this.boardClients)
      if (present.boardId === boardId) {
        if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
        this.boardClients.delete(key);
      }
    this.avatarHeads.delete(boardId);
    this.capacity.delete(boardId);
    for (const key of this.uncertainAdmissions)
      if (key.startsWith(`${boardId}:`)) this.uncertainAdmissions.delete(key);
    this.icebreakerService.clear(boardId);
  }

  private clearGuestExpiry(boardId: string) {
    clearTimeout(this.guestExpiries.get(boardId)?.timer);
    this.guestExpiries.delete(boardId);
  }

  private detach(client: BoardSocket, grace = false) {
    const binding = client.data.boardBinding;
    client.data.boardBinding = undefined;
    if (binding)
      this.recordPresentationLoss(binding.boardId, client.data.user, !grace);
    for (const boardId of this.capacity.detach(client.id, grace))
      this.queueEmptyStop(boardId);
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
        this.shuttingDown ||
        present.disconnectTimer !== timer ||
        present.sockets.size ||
        this.boardClients.get(key) !== present
      )
        return;
      void this.coordinator.run(present.boardId, () =>
        Promise.resolve(this.removeBoardClient(key)),
      );
    }, RECONNECT_GRACE_MS);
    timer.unref?.();
    present.disconnectTimer = timer;
  }

  handleDisconnect(client: BoardSocket) {
    this.joins.set(client.id, (this.joins.get(client.id) ?? 0) + 1);
    this.detach(
      client,
      !this.terminalLeaves.has(client) &&
        !client.data.explicitLogout &&
        !this.shuttingDown,
    );
    this.releaseSocketSlot(client.id);
    this.sockets.delete(client.id);
    this.startMemos.delete(client.id);
    this.joins.delete(client.id);
  }

  capacitySnapshot() {
    return this.capacity.snapshot();
  }

  private queueEmptyStop(boardId: string) {
    if (this.shuttingDown || this.emptyStopsQueued.has(boardId)) return;
    this.emptyStopsQueued.add(boardId);
    void this.coordinator
      .run(boardId, () => this.stopEmptyBoard(boardId))
      .catch(() => this.logger.warn('Empty board timer stop will be retried'))
      .finally(() => this.emptyStopsQueued.delete(boardId));
  }

  // Called only while owning this board's queue. A caller already holding a
  // board SQL lock must use prepareEmptyStop with that same client.
  private async stopEmptyBoard(boardId: string) {
    this.capacity.expireDue();
    if (this.capacity.occupied(boardId)) return;
    if (
      this.capacity.stopVersion(boardId) === undefined &&
      Date.now() < this.startupResumeUntil
    )
      return;
    this.capacity.requireStop(boardId);
    try {
      const stopped = await this.boardsRepo.withBoardTransaction(
        boardId,
        (context) => this.prepareEmptyStop(context),
      );
      if (stopped) this.finishEmptyStop(stopped);
    } catch (error) {
      if (error instanceof BoardExpiredError) {
        this.expireGuestBoard(boardId);
        return;
      }
      if ((error as Error).message === 'BOARD_NOT_FOUND') {
        this.capacity.delete(boardId);
        return;
      }
      throw error;
    }
  }

  private async prepareEmptyStop(
    context: BoardTransaction,
  ): Promise<EmptyStop | undefined> {
    const boardId = context.board.id;
    if (this.capacity.occupied(boardId)) return;
    const version = this.capacity.stopVersion(boardId);
    if (version === undefined) return;
    await this.reconcile(context);
    const timer = await this.timerRepo.get(boardId, context.client);
    // Disconnect can only remove occupancy during IO; admission is queued.
    if (
      this.capacity.occupied(boardId) ||
      this.capacity.stopVersion(boardId) !== version
    )
      return this.prepareEmptyStop(context);
    if (!timer?.is_running) return { boardId, version };
    await this.timerRepo.stop(boardId, context.client);
    const { rows } = await context.client.query<{ commit_revision: string }>(
      'UPDATE boards SET commit_revision=commit_revision+1 WHERE id=$1 RETURNING commit_revision',
      [boardId],
    );
    const revision = String(rows[0].commit_revision);
    context.board.commit_revision = revision;
    return {
      boardId,
      version,
      revision,
      timer: await this.timerRepo.get(boardId, context.client),
    };
  }

  private finishEmptyStop(stopped: EmptyStop) {
    this.capacity.finishStop(stopped.boardId, stopped.version);
    if (!this.capacity.occupied(stopped.boardId))
      this.clearGuestExpiry(stopped.boardId);
    if (stopped.revision !== undefined) {
      this.coordinator.remember(stopped.boardId, stopped.revision);
      this.coordinator.emit(
        stopped.boardId,
        'state:timer',
        stopped.timer ?? null,
      );
    }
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

  private async snapshot(
    boardId: string,
    client: BoardSocket,
    db: PoolClient,
    user: Readonly<AuthUserExtended>,
    core?:
      | BoardSnapshotCore
      | Awaited<ReturnType<BoardsService['getBoardState']>>,
  ) {
    const state = core ?? (await this.boardsService.getBoardState(boardId, db));
    this.coordinator.rememberBoard({
      id: boardId,
      anonymous: state.board.anonymous ?? false,
    });
    this.assertReadPrincipal(client, user);
    const roles = await this.boardsRepo.getBoardRoles(boardId, db);
    this.assertReadPrincipal(client, user);
    const users = await this.boardsService.getUsersByBoard(
      boardId,
      db,
      [...this.getBoardClients(boardId).map((present) => present.id), user.sub],
      state.board.anonymous ?? false,
    );
    this.assertReadPrincipal(client, user);
    const userLikes = await this.boardsService.getUserLikesCount(
      boardId,
      user,
      db,
    );
    this.assertReadPrincipal(client, user);
    const clients = this.getBoardClients(boardId);
    const rolesMap = new Map(roles.map((r) => [r.user_id, r.role]));
    const usersMap = new Map(users.map((u) => [u.id, u]));
    const clientsMap = new Map(clients.map((c) => [c.id, c]));
    const ids = new Set([...usersMap.keys(), ...clientsMap.keys(), user.sub]);
    const boardUsers = [...ids].map((id: string) => ({
      id,
      name: usersMap.get(id)?.name ?? clientsMap.get(id)?.name ?? user.name,
      avatarUrl: usersMap.get(id)?.avatarUrl ?? null,
      status:
        id === user.sub ? 'online' : (clientsMap.get(id)?.status ?? 'offline'),
      role: rolesMap.get(id) ?? 'participant',
    }));
    if (this.actionItems) {
      const board = (
        await db.query<BoardRow>('SELECT * FROM boards WHERE id=$1', [boardId])
      ).rows[0];
      const role = await this.actionItems.role({ board, client: db }, user.sub);
      return {
        ...state,
        ...(await this.actionItems.repo.calendar(db)),
        board: {
          ...state.board,
          isGuest: board.is_guest,
          continuation: continuationCapability(board, role),
          actionItemCapabilities: actionItemBoardCapabilities(board, role),
        },
        actionItems: await this.actionItems.viewers(
          state.actionItems ?? [],
          { board, client: db },
          user,
          role,
        ),
        userLikes,
        users: boardUsers,
      };
    }
    return { ...state, userLikes, users: boardUsers };
  }

  private async sendSnapshot(
    data: BoardRequest,
    client: BoardSocket,
    user: Readonly<AuthUserExtended>,
    state: Awaited<ReturnType<BoardsGateway['snapshot']>>,
    icebreakers: string[],
  ) {
    const snapshot = projectSnapshot(
      {
        ...state,
        boardProtocol: BOARD_PROTOCOL,
        presentation: this.coordinator.presentation.read(data.boardId),
        presentationHands: this.coordinator.presentation.readHands(
          data.boardId,
          user.sub,
        ),
        requestId: data.requestId,
        ownEdit: this.cardEdits.own(data.boardId, client.id),
        edits: this.cardEdits.snapshot(data.boardId),
        icebreakers,
      },
      { anonymous: state.board.anonymous ?? false, userId: user.sub },
    );
    await this.assertGuestResponseAvailable(data.boardId);
    this.assertReadPrincipal(client, user);
    this.assertBinding(client, data.boardId, data);
    this.reconcileAvatars(data.boardId, state.users);
    const cursor = this.coordinator.subscribe(
      client.id,
      data.boardId,
      data.joinRequestId,
    );
    client.emit('board:state', {
      ...snapshot,
      ...cursor,
      serverTime: Date.now(),
    });
    return cursor;
  }

  @SubscribeMessage('board:join')
  @BoardMessage('board:join')
  async handleJoinBoard(
    @MessageBody() data: BoardJoinRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    const generation = (this.joins.get(client.id) ?? 0) + 1;
    this.joins.set(client.id, generation);
    for (const boardId of this.capacity.cancelPending(client.id))
      this.queueEmptyStop(boardId);
    const previous = this.joinTails.get(client.id) ?? Promise.resolve();
    const task = previous
      .catch(() => {})
      .then(async () => {
        const assertGeneration = () => {
          this.assertCurrentAuth(client);
          if (
            client.data.replacedBinding?.boardId === data.boardId &&
            client.data.replacedBinding.admissionId === data.admissionId
          )
            throw new Error('BOARD_CONNECTION_REPLACED');
          if (this.joins.get(client.id) !== generation)
            throw new Error('BOARD_NOT_JOINED');
        };
        assertGeneration();
        this.assertRequest(data);
        if (data.boardProtocol !== BOARD_PROTOCOL)
          throw new Error('PROTOCOL_MISMATCH');
        // A socket has one board binding. Detach does not affect any other tab.
        this.detach(client);
        return this.coordinator.run(data.boardId, async () => {
          assertGeneration();
          // Keep identity fields stable; the shared session handle stays live so
          // revocation/final SQL validation remain authoritative after awaits.
          const user = Object.freeze({ ...client.data.user! });
          const key = this.clientKey(data.boardId, user.sub);
          let preparedRoom = false;
          let committed = false;
          let capacityToken: CapacityToken | undefined;
          let emptyStop: EmptyStop | undefined;
          let state: Awaited<ReturnType<BoardsGateway['snapshot']>> | undefined;
          let icebreakers: string[] = [];
          let participationIntended = false;
          let hasGuestExpiry = false;
          try {
            try {
              await this.withUserBoardTransaction(
                data.boardId,
                user,
                async (context) => {
                  assertGeneration();
                  hasGuestExpiry = hasGuestBoardExpiry(context.board);
                  assertLifecycleGeneration(
                    context.board,
                    data.expectedLifecycleGeneration,
                  );
                  if (
                    !(await this.boardsService.roleGet(
                      data.boardId,
                      user.sub,
                      context.client,
                    ))
                  )
                    throw new Error('BOARD_JOIN_FORBIDDEN');
                  const latest = (
                    await context.client.query<{ admission_id: string }>(
                      'SELECT admission_id FROM board_admissions WHERE board_id=$1 AND user_id=$2',
                      [data.boardId, user.sub],
                    )
                  ).rows[0];
                  if (data.admissionMode === 'resume') {
                    if (!latest) throw new Error('BOARD_CONNECTION_EXPIRED');
                    if (latest.admission_id !== data.admissionId)
                      throw new Error('BOARD_CONNECTION_REPLACED');
                  }
                  // Expire again after ACL IO. Stop the previous empty epoch in
                  // this transaction before authorizing a new occupancy epoch.
                  this.capacity.expireDue();
                  if (
                    !this.capacity.occupied(data.boardId) &&
                    (this.capacity.stopVersion(data.boardId) !== undefined ||
                      Date.now() >= this.startupResumeUntil)
                  ) {
                    this.capacity.requireStop(data.boardId);
                    emptyStop = await this.prepareEmptyStop(context);
                  }
                  assertGeneration();
                  capacityToken = this.capacity.reserve({
                    boardId: data.boardId,
                    userId: user.sub,
                    sessionId: user.session!.id,
                    sessionExpiresAt: user.session!.expiresAt,
                    socketId: client.id,
                    admissionId: data.admissionId,
                    generation,
                  });
                  this.reservePromotion(client, key);
                  await this.reconcile(context, false);
                  state = await this.snapshot(
                    data.boardId,
                    client,
                    context.client,
                    user,
                  );
                  icebreakers =
                    state.board.phase === 'created'
                      ? await this.icebreakerService.getOrCreate(data.boardId)
                      : [];
                  assertGeneration();
                  await client.join(data.boardId);
                  preparedRoom = true;
                  assertGeneration();
                  await this.assertGuestAvailable(
                    context.client,
                    context.board,
                  );
                  if (
                    data.admissionMode === 'enter' &&
                    latest?.admission_id !== data.admissionId
                  )
                    await context.client.query(
                      `INSERT INTO board_admissions(board_id,user_id,admission_id) VALUES($1,$2,$3)
                   ON CONFLICT(board_id,user_id) DO UPDATE SET admission_id=EXCLUDED.admission_id`,
                      [data.boardId, user.sub, data.admissionId],
                    );
                  assertGeneration();
                  if (
                    ['brainstorm', 'voting', 'discussion'].includes(
                      context.board.phase,
                    )
                  ) {
                    participationIntended = true;
                    await this.boardsRepo.recordParticipation(
                      data.boardId,
                      user.sub,
                      'active_phase',
                      context.client,
                    );
                  }
                  assertGeneration();
                },
              );
              committed = true;
            } catch (error) {
              if (
                !(
                  error &&
                  typeof error === 'object' &&
                  'commitUnknown' in error
                )
              )
                throw error;
              this.uncertainAdmissions.add(key);
              // Do not publish or evict on an ambiguous COMMIT. If resolution is
              // unavailable, every old binding action must resolve SQL truth first.
              let latest: string | undefined;
              try {
                latest = await this.boardsRepo.withBoardTransaction(
                  data.boardId,
                  async ({ client: db, board: resolvedBoard }) => {
                    if (
                      participationIntended &&
                      !(
                        await db.query(
                          'SELECT 1 FROM board_members WHERE board_id=$1 AND user_id=$2 AND qualified_at IS NOT NULL',
                          [data.boardId, user.sub],
                        )
                      ).rowCount
                    )
                      throw error;
                    // A pre-existing same admission alone cannot prove a timer
                    // stop committed. Its revision must be confirmed as well.
                    if (
                      emptyStop?.revision !== undefined &&
                      String(resolvedBoard.commit_revision) !==
                        emptyStop.revision
                    )
                      throw error;
                    return (
                      await db.query<{ admission_id: string }>(
                        'SELECT admission_id FROM board_admissions WHERE board_id=$1 AND user_id=$2',
                        [data.boardId, user.sub],
                      )
                    ).rows[0]?.admission_id;
                  },
                );
              } catch {
                throw error;
              }
              if (latest !== data.admissionId) {
                this.uncertainAdmissions.delete(key);
                throw error;
              }
              committed = true;
            }
            // An ended/cancelled attempt cannot be promoted by a late COMMIT.
            assertGeneration();
            this.assertReadPrincipal(client, user);
            await this.assertGuestResponseAvailable(
              data.boardId,
              hasGuestExpiry,
            );
            assertGeneration();
            if (!capacityToken) throw new Error('BOARD_NOT_JOINED');
            this.capacity.promote(capacityToken);
            if (emptyStop) this.finishEmptyStop(emptyStop);
            // COMMIT is the server admission point. A transport lost after it is
            // a successful entry followed by loss, and may resume this durable id.
            this.uncertainAdmissions.delete(key);
            for (const socketId of [
              ...(this.boardClients.get(key)?.sockets ?? []),
            ]) {
              const old = this.sockets.get(socketId);
              if (old && old !== client) this.replaceBinding(old);
            }
            if (!state) throw new Error('SERVER_ERROR');
            this.assertReadPrincipal(client, user);
            if (this.joins.get(client.id) !== generation)
              throw new Error('BOARD_NOT_JOINED');
            const role =
              state.users.find((entry) => entry.id === user.sub)?.role ??
              'participant';
            let present = this.boardClients.get(key);
            const isNew = !present;
            if (!present) {
              present = {
                id: user.sub,
                name: user.name,
                avatarUrl:
                  state.users.find((entry) => entry.id === user.sub)
                    ?.avatarUrl ?? null,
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
            client.data.replacedBinding = undefined;
            client.data.boardBinding = {
              boardId: data.boardId,
              joinRequestId: data.joinRequestId,
              generation,
              admissionId: data.admissionId,
              boardProtocol: BOARD_PROTOCOL,
              lifecycleGeneration: state.board.lifecycleGeneration ?? '0',
            };
            this.promoteSocket(client);
            await this.withUserBoardTransaction(
              data.boardId,
              user,
              (context) => this.reconcilePresentation(context),
              client,
            );
            // These ephemeral fields are captured after exact old lease release.
            const cursor = await this.sendSnapshot(
              data,
              client,
              user,
              state,
              icebreakers,
            );
            if (isNew)
              this.coordinator.emit(
                data.boardId,
                'event:client:join',
                this.serializeClient(present),
              );
            return {
              ok: true as const,
              ...cursor,
              admissionId: data.admissionId,
              lifecycleGeneration: state.board.lifecycleGeneration ?? '0',
              boardProtocol: BOARD_PROTOCOL,
              requestId: data.requestId,
              serverTime: Date.now(),
            };
          } catch (error) {
            if (
              preparedRoom &&
              client.data.boardBinding?.joinRequestId !== data.joinRequestId
            )
              await Promise.resolve(client.leave(data.boardId)).catch(() => {});
            // Never roll back a durable claim using a second compensating write:
            // after confirmed COMMIT, a lost connection resumes the admitted id.
            if (
              committed &&
              client.data.boardBinding?.joinRequestId === data.joinRequestId
            )
              this.detach(client, true);
            if (
              capacityToken &&
              capacityToken.state === 'binding' &&
              client.data.boardBinding?.joinRequestId !== data.joinRequestId
            )
              this.capacity.abort(capacityToken);
            if (
              committed &&
              client.data.boardBinding?.joinRequestId !== data.joinRequestId
            )
              this.uncertainAdmissions.add(key);
            throw error;
          } finally {
            if (capacityToken?.state === 'pending')
              this.capacity.abort(capacityToken);
            if (this.capacity.stopVersion(data.boardId) !== undefined)
              this.queueEmptyStop(data.boardId);
          }
        });
      })
      .catch((error) => {
        this.promotionReservations.delete(client.id);
        if (this.pendingReplacements.has(client.id)) {
          this.releaseSocketSlot(client.id);
          const timer = setTimeout(() => client.disconnect(true), 0);
          timer.unref?.();
        }
        return {
          ...commandError(error),
          requestId: data?.requestId,
          boardId: data?.boardId,
          joinRequestId: data?.joinRequestId,
        };
      });
    this.joinTails.set(client.id, task);
    void task.finally(() => {
      if (this.joinTails.get(client.id) === task)
        this.joinTails.delete(client.id);
    });
    return task.then((result) =>
      result.ok ? { ...result, ...this.coordinator.cursor(client.id) } : result,
    );
  }

  // Every caller has observed the current roster in a confirmed transaction
  // and still owns the board queue. One known user can be repaired in the stream.
  private reconcileAvatars(
    boardId: string,
    users: readonly { id: string; name: string; avatarUrl: string | null }[],
  ) {
    const next = new Map(users.map(({ id, avatarUrl }) => [id, avatarUrl]));
    const previous = this.avatarHeads.get(boardId);
    this.avatarHeads.set(boardId, next);
    if (!previous || previous.size !== next.size) {
      this.coordinator.dirty(boardId);
      return;
    }
    let updated: (typeof users)[number] | undefined;
    for (const user of users) {
      if (!previous.has(user.id)) {
        this.coordinator.dirty(boardId);
        return;
      }
      if (previous.get(user.id) === user.avatarUrl) continue;
      if (updated) {
        this.coordinator.dirty(boardId);
        return;
      }
      updated = user;
    }
    if (!updated) return;
    const present = this.boardClients.get(this.clientKey(boardId, updated.id));
    if (present) present.avatarUrl = updated.avatarUrl;
    this.coordinator.emit(boardId, 'event:client:update', {
      id: updated.id,
      name: updated.name,
      avatarUrl: updated.avatarUrl,
    });
  }

  private progressNeedsSync(data: BoardProgressRequest, client: BoardSocket) {
    const cursor = this.coordinator.cursor(client.id);
    const known = data.known;
    return (
      this.coordinator.needsSync(client.id) ||
      !cursor ||
      data.subscriptionId !== cursor.subscriptionId ||
      !known ||
      known.epoch !== cursor.epoch ||
      !Number.isSafeInteger(known.revision) ||
      known.revision < 0 ||
      known.revision > cursor.revision
    );
  }

  @SubscribeMessage('board:sync')
  @BoardMessage('board:sync')
  async handleSync(
    @MessageBody() data: BoardRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    const binding = client.data.boardBinding;
    let releaseRead: (() => void) | undefined;
    try {
      this.assertRequest(data);
      this.assertBinding(client, data.boardId, data);
      const user = Object.freeze({ ...client.data.user! });
      releaseRead = this.snapshotReads.acquire(
        user.sub,
        data.boardId,
        client.id,
      );
      return await this.coordinator
        .run(data.boardId, async () => {
          this.assertReadPrincipal(client, user);
          this.assertBinding(client, data.boardId, data);
          if (binding !== client.data.boardBinding)
            throw new Error('BOARD_NOT_JOINED');
          let producer: ReturnType<BoardSnapshotCache['tryProducer']>;
          let candidate: SnapshotCandidate | undefined;
          try {
            const state = await this.withUserBoardTransaction(
              data.boardId,
              user,
              async (context) => {
                this.assertReadPrincipal(client, user);
                this.assertBinding(client, data.boardId, data);
                await this.reconcile(context);
                this.assertReadPrincipal(client, user);
                if (
                  !(await this.boardsService.roleGet(
                    data.boardId,
                    user.sub,
                    context.client,
                    context.board,
                  ))
                )
                  throw new Error('ACCESS_DENIED');
                const revision = context.board.commit_revision;
                const cached = this.snapshotCache.get(data.boardId, revision);
                if (cached) {
                  // Names can be edited without changing the content revision.
                  const series = await this.boardsRepo.getSeries(
                    context.client,
                    context.board.series_id,
                  );
                  return this.snapshot(
                    data.boardId,
                    client,
                    context.client,
                    user,
                    {
                      ...cached,
                      board: {
                        ...cached.board,
                        name: context.board.name,
                        series,
                      },
                    },
                  );
                }
                if (isSnapshotRevision(revision))
                  producer = this.snapshotCache.tryProducer(
                    data.boardId,
                    revision,
                  );
                const core = await this.boardsService
                  .getBoardState(data.boardId, context.client)
                  .catch(async (error: unknown) => {
                    // A fresh read may cross expiry before the timer's SQL
                    // probe. Preserve the expiry signal for all subscribers.
                    if (
                      error instanceof Error &&
                      error.message === 'BOARD_NOT_FOUND'
                    )
                      await this.assertGuestAvailable(
                        context.client,
                        context.board,
                      );
                    throw error;
                  });
                if (producer)
                  candidate = this.snapshotCache.prepare(producer, core);
                return this.snapshot(
                  data.boardId,
                  client,
                  context.client,
                  user,
                  candidate?.core ?? core,
                );
              },
              client,
            );
            // The SQL callback has completed AND its outer COMMIT was confirmed.
            // A rollback/unknown COMMIT never reaches this installation point.
            if (candidate) this.snapshotCache.install(candidate);
            this.assertReadPrincipal(client, user);
            this.assertBinding(client, data.boardId, data);
            if (binding !== client.data.boardBinding)
              throw new Error('BOARD_NOT_JOINED');
            const icebreakers =
              state.board.phase === 'created'
                ? await this.icebreakerService.getOrCreate(data.boardId)
                : [];
            const cursor = await this.sendSnapshot(
              data,
              client,
              user,
              state,
              icebreakers,
            );
            return {
              ok: true,
              ...cursor,
              requestId: data.requestId,
              serverTime: Date.now(),
            };
          } finally {
            this.snapshotCache.release(producer);
          }
        })
        .then((result) => ({
          ...result,
          ...this.coordinator.cursor(client.id),
        }));
    } catch (error: unknown) {
      if (
        !(error instanceof BoardExpiredError) &&
        (error as { message?: unknown }).message === 'BOARD_NOT_FOUND' &&
        this.sockets.get(client.id)?.data.boardBinding?.boardId === data.boardId
      )
        await this.coordinator.run(data.boardId, () =>
          Promise.resolve(this.coordinator.deleted(data.boardId)),
        );
      return {
        ...commandError(error),
        requestId: data?.requestId,
        boardId: data?.boardId,
        joinRequestId: data?.joinRequestId,
      };
    } finally {
      releaseRead?.();
    }
  }

  @SubscribeMessage('board:progress')
  @BoardMessage('board:progress')
  async handleProgress(
    @MessageBody() data: BoardProgressRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    const binding = client.data.boardBinding;
    let releaseRead: (() => void) | undefined;
    try {
      this.assertRequest(data);
      this.assertBinding(client, data.boardId, data);
      const user = Object.freeze({ ...client.data.user! });
      releaseRead = this.snapshotReads.acquire(
        user.sub,
        data.boardId,
        client.id,
      );
      return await this.coordinator
        .run(data.boardId, async () => {
          this.assertReadPrincipal(client, user);
          this.assertBinding(client, data.boardId, data);
          const users = await this.withUserBoardTransaction(
            data.boardId,
            user,
            async (context) => {
              this.assertReadPrincipal(client, user);
              this.assertBinding(client, data.boardId, data);
              if (
                !(await this.boardsService.roleGet(
                  data.boardId,
                  user.sub,
                  context.client,
                  context.board,
                ))
              )
                throw new Error('ACCESS_DENIED');
              await this.reconcile(context);
              this.assertReadPrincipal(client, user);
              const users = await this.boardsService.getUsersByBoard(
                data.boardId,
                context.client,
                this.getBoardClients(data.boardId).map((present) => present.id),
                context.board.anonymous ?? false,
              );
              this.assertReadPrincipal(client, user);
              return users;
            },
            client,
          );
          await this.assertGuestResponseAvailable(data.boardId);
          this.assertReadPrincipal(client, user);
          this.assertBinding(client, data.boardId, data);
          if (binding !== client.data.boardBinding)
            throw new Error('BOARD_NOT_JOINED');
          this.reconcileAvatars(data.boardId, users);
          const cursor = this.coordinator.cursor(client.id);
          return {
            ok: true,
            ...cursor,
            requestId: data.requestId,
            serverTime: Date.now(),
            needsSync: this.progressNeedsSync(data, client),
          };
        })
        .then((result) => {
          this.assertReadPrincipal(client, user);
          this.assertBinding(client, data.boardId, data);
          if (binding !== client.data.boardBinding)
            throw new Error('BOARD_NOT_JOINED');
          const cursor = this.coordinator.cursor(client.id);
          return {
            ...result,
            ...cursor,
            needsSync: this.progressNeedsSync(data, client),
          };
        });
    } catch (error: unknown) {
      if (
        !(error instanceof BoardExpiredError) &&
        (error as { message?: unknown }).message === 'BOARD_NOT_FOUND' &&
        this.sockets.get(client.id)?.data.boardBinding?.boardId === data.boardId
      )
        await this.coordinator.run(data.boardId, () =>
          Promise.resolve(this.coordinator.deleted(data.boardId)),
        );
      return {
        ...commandError(error),
        requestId: data?.requestId,
        boardId: data?.boardId,
        joinRequestId: data?.joinRequestId,
      };
    } finally {
      releaseRead?.();
    }
  }

  @SubscribeMessage('presentation:start')
  @BoardMessage('presentation:start')
  handlePresentationStart(
    @MessageBody() data: BoardBinding & PresentationStart,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.presentationCommand('presentation:start', data, client);
  }

  @SubscribeMessage('presentation:stop')
  @BoardMessage('presentation:stop')
  handlePresentationStop(
    @MessageBody() data: BoardBinding & PresentationStop,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.presentationCommand('presentation:stop', data, client);
  }

  @SubscribeMessage('presentation:switch')
  @BoardMessage('presentation:switch')
  handlePresentationSwitch(
    @MessageBody() data: BoardBinding & PresentationSwitch,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.presentationCommand('presentation:switch', data, client);
  }

  @SubscribeMessage('presentation:hand:set')
  @BoardMessage('presentation:hand:set')
  handlePresentationHandSet(
    @MessageBody() data: BoardBinding & PresentationHandSet,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.presentationSocialCommand(
      'presentation:hand:set',
      data,
      client,
    );
  }

  @SubscribeMessage('presentation:hand:lower')
  @BoardMessage('presentation:hand:lower')
  handlePresentationHandLower(
    @MessageBody() data: BoardBinding & PresentationHandLower,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.presentationSocialCommand(
      'presentation:hand:lower',
      data,
      client,
    );
  }

  @SubscribeMessage('presentation:reaction')
  @BoardMessage('presentation:reaction')
  handlePresentationReaction(
    @MessageBody() data: BoardBinding & PresentationReaction,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.presentationSocialCommand(
      'presentation:reaction',
      data,
      client,
    );
  }

  private async presentationSocialCommand(
    operation:
      | 'presentation:hand:set'
      | 'presentation:hand:lower'
      | 'presentation:reaction',
    data: BoardBinding &
      (PresentationHandSet | PresentationHandLower | PresentationReaction),
    client: BoardSocket,
  ): Promise<CommandAck> {
    const binding = client.data.boardBinding;
    const presentation = this.coordinator.presentation;
    const reaction = operation === 'presentation:reaction';
    let release: (() => void) | undefined,
      releaseReaction: (() => void) | undefined;
    try {
      this.assertBinding(client, data.boardId, data);
      // Memo/fingerprint before new-intent budgets. Replays still run fresh SQL guards.
      if (reaction)
        releaseReaction = presentation.admitReaction(
          data.boardId,
          client.data.user!.sub,
          data as PresentationReaction,
        );
      else
        presentation.admitHand(
          data.boardId,
          client.data.user!.sub,
          data as PresentationHandSet | PresentationHandLower,
          operation,
        );
      this.rates.take('actor', client.data.user!.sub);
      this.rates.take('board', data.boardId);
      release = this.rates.admit(client.data.user!.sub, data.boardId);
      const result = await this.coordinator.run(data.boardId, async () => {
        const assertCaptured = () => {
          this.assertBinding(client, data.boardId, data);
          if (client.data.boardBinding !== binding)
            throw new Error('BOARD_NOT_JOINED');
        };
        assertCaptured();
        const user = client.data.user!;
        // Repair confirmed SQL truth separately, even if this intent is rejected.
        if (presentation.read(data.boardId).sessionId)
          await this.withUserBoardTransaction(
            data.boardId,
            user,
            (context) => this.reconcilePresentation(context),
            client,
          );
        let handPlan: PresentationHandPlan | undefined,
          reactionPlan: PresentationReactionPlan | undefined;
        let installed = false,
          applyError: unknown;
        await this.withUserBoardTransaction(
          data.boardId,
          user,
          async (context) => {
            assertCaptured();
            await this.reconcile(context);
            const role = await this.boardsService.roleGet(
              data.boardId,
              user.sub,
              context.client,
              context.board,
            );
            if (!role) throw new Error('ACCESS_DENIED');
            if (
              operation === 'presentation:hand:lower' &&
              role !== 'owner' &&
              role !== 'moderator'
            )
              throw new Error('PRESENTATION_HAND_FORBIDDEN');
            if (reaction)
              reactionPlan = presentation.prepareReaction(
                data.boardId,
                user.sub,
                data as PresentationReaction,
              );
            else
              handPlan = presentation.prepareHand(
                data.boardId,
                user.sub,
                data as PresentationHandSet | PresentationHandLower,
                operation,
              );
            if (
              !(reactionPlan?.replayed ?? handPlan!.replayed) &&
              context.board.phase !== 'discussion'
            )
              throw new Error('ACTION_NOT_ALLOWED_IN_PHASE');
            this.boardsRepo.afterCommit(
              context.client,
              `presentation-social:${data.boardId}`,
              () => {
                assertCaptured();
                if (reactionPlan) {
                  const signal = presentation.commitReaction(reactionPlan);
                  if (signal)
                    this.coordinator.signal(
                      data.boardId,
                      'event:presentation:reaction',
                      signal,
                      true,
                    );
                } else {
                  const change = presentation.commitHand(handPlan!);
                  if (change)
                    this.coordinator.emit(
                      data.boardId,
                      'state:presentation:hand',
                      change,
                    );
                }
                installed = true;
              },
              (error) => {
                applyError = error;
                this.coordinator.dirty(data.boardId);
                this.queuePresentationCheck(data.boardId);
              },
            );
          },
          client,
        );
        if (!installed)
          throw applyError instanceof Error
            ? applyError
            : new Error('AUTH_UNAUTHORIZED');
        const replayed = reactionPlan?.replayed ?? handPlan!.replayed;
        const changed = reactionPlan ? true : handPlan!.changed;
        return {
          ok: true as const,
          status: changed ? ('applied' as const) : ('noop' as const),
          commandId: data.commandId,
          replayed,
          result: { refs: { boardId: data.boardId } },
          stream: this.coordinator.cursor(client.id),
          needsSync: replayed || this.coordinator.hasDirty(data.boardId),
        };
      });
      return {
        ...result,
        stream:
          client.data.boardBinding === binding
            ? this.coordinator.cursor(client.id)
            : null,
        needsSync: result.needsSync || this.coordinator.hasDirty(data.boardId),
      };
    } catch (error) {
      return commandError(error, data?.commandId);
    } finally {
      release?.();
      releaseReaction?.();
    }
  }

  private async presentationCommand(
    operation:
      | 'presentation:start'
      | 'presentation:stop'
      | 'presentation:switch',
    data: BoardBinding &
      (PresentationStart | PresentationStop | PresentationSwitch),
    client: BoardSocket,
  ): Promise<CommandAck> {
    const binding = client.data.boardBinding;
    let release: (() => void) | undefined;
    try {
      this.assertBinding(client, data.boardId, data);
      this.rates.take('durable', `${client.data.user!.sub}:${data.boardId}`);
      this.rates.take('actor', client.data.user!.sub);
      this.rates.take('board', data.boardId);
      release = this.rates.admit(client.data.user!.sub, data.boardId);
      const result = await this.coordinator.run(data.boardId, async () => {
        this.assertBinding(client, data.boardId, data);
        if (client.data.boardBinding !== binding)
          throw new Error('BOARD_NOT_JOINED');
        const user = client.data.user!;
        // Repair an earlier ambiguous phase/role commit independently of whether
        // this new intent is accepted. This read does not mutate persisted data.
        if (this.coordinator.presentation.read(data.boardId).sessionId)
          await this.withUserBoardTransaction(
            data.boardId,
            user,
            (context) => this.reconcilePresentation(context),
            client,
          );
        let prepared: PresentationPlan | undefined,
          installed = false,
          applyError: unknown;
        await this.withUserBoardTransaction(
          data.boardId,
          user,
          async (context) => {
            this.assertBinding(client, data.boardId, data);
            if (client.data.boardBinding !== binding)
              throw new Error('BOARD_NOT_JOINED');
            await this.reconcile(context);
            const role = await this.boardsService.roleGet(
              data.boardId,
              user.sub,
              context.client,
              context.board,
            );
            if (!role) throw new Error('ACCESS_DENIED');
            if (role !== 'owner' && role !== 'moderator')
              throw new Error('PRESENTATION_FORBIDDEN');
            if (
              operation === 'presentation:start' ||
              operation === 'presentation:switch'
            ) {
              const input = data as BoardBinding &
                PresentationStart &
                PresentationSwitch;
              prepared =
                operation === 'presentation:start'
                  ? this.coordinator.presentation.prepareStart(
                      data.boardId,
                      user.sub,
                      input,
                    )
                  : this.coordinator.presentation.prepareSwitch(
                      data.boardId,
                      user.sub,
                      input,
                    );
              if (!prepared.replayed) {
                if (context.board.phase !== 'discussion')
                  throw new Error('ACTION_NOT_ALLOWED_IN_PHASE');
                const card = await this.cardsService.getCardById(
                  data.boardId,
                  input.targetCardId,
                  context.client,
                );
                if (card.parent) throw new Error('PRESENTATION_TARGET_INVALID');
                await this.assertFamilyUnlocked(
                  data.boardId,
                  [card.id],
                  context,
                );
              }
            } else
              prepared = this.coordinator.presentation.prepareStop(
                data.boardId,
                user.sub,
                data as BoardBinding & PresentationStop,
              );
            const plan = prepared;
            this.boardsRepo.afterCommit(
              context.client,
              `presentation:${data.boardId}`,
              () => {
                this.assertBinding(client, data.boardId, data);
                if (client.data.boardBinding !== binding)
                  throw new Error('BOARD_NOT_JOINED');
                this.applyPresentation(plan);
                installed = true;
              },
              (error) => {
                applyError = error;
                this.coordinator.dirty(data.boardId);
                this.queuePresentationCheck(data.boardId);
              },
            );
          },
          client,
        );
        if (!prepared || !installed)
          throw applyError instanceof Error
            ? applyError
            : new Error('AUTH_UNAUTHORIZED');
        return {
          ok: true as const,
          status: prepared.changed ? ('applied' as const) : ('noop' as const),
          commandId: data.commandId,
          replayed: prepared.replayed,
          result: {
            refs: {
              boardId: data.boardId,
              ...(prepared.targetCardId
                ? { cardId: prepared.targetCardId }
                : {}),
            },
          },
          stream: this.coordinator.cursor(client.id),
          needsSync:
            prepared.replayed || this.coordinator.hasDirty(data.boardId),
        };
      });
      return {
        ...result,
        stream:
          client.data.boardBinding === binding
            ? this.coordinator.cursor(client.id)
            : null,
        needsSync: result.needsSync || this.coordinator.hasDirty(data.boardId),
      };
    } catch (error) {
      return commandError(error, data?.commandId);
    } finally {
      release?.();
    }
  }

  @SubscribeMessage('card:edit:start')
  @BoardMessage('card:edit:start')
  async handleEditStart(
    @MessageBody() data: EditStartRequest,
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        validateCommand(data);
        const fingerprint = this.sessions.fingerprint(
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
            edit: context.board.anonymous
              ? projectOwnEdit(old.edit)!
              : projectEdit(old.edit),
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
        await this.assertPresentationUnlocked(context, [data.cardId]);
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
          const acquired = this.cardEdits.acquire(
            data.boardId,
            data.cardId,
            client.id,
            client.data.user!.sub,
            client.data.user!.name,
          );
          result.edit = context.board.anonymous
            ? projectOwnEdit(acquired)!
            : acquired;
          memos.set(data.commandId, {
            fingerprint,
            joinRequestId: data.joinRequestId,
            edit: acquired,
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
  @BoardMessage('card:edit:save')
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
  @BoardMessage('card:edit:heartbeat')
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
  @BoardMessage('card:edit:cancel')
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
  @BoardMessage('card:create')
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
  @BoardMessage('card:delete')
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
        await this.assertPresentationUnlocked(context, [
          data.cardId,
          ...(cardCheck.parent ? [cardCheck.parent] : []),
        ]);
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
        if (this.actionItems) {
          const detached = await this.actionItems.repo.detach(
            data.boardId,
            data.cardId,
            context.client,
          );
          for (const item of await this.actionItems.common(
            detached,
            context.client,
          ))
            context.emit('event:action-item:upsert', item);
        }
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
  @BoardMessage('card:like')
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
  @BoardMessage('card:move')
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

        const source = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        await this.permissionService.assertCan(
          user,
          data.boardId,
          source.parent && source.column === data.toColumn
            ? 'card:ungroup'
            : 'card:move',
          source,
          context,
        );
        if (source.column !== data.fromColumn) throw new Error('ACCESS_DENIED');
        await this.assertPresentationUnlocked(context, [
          source.id,
          ...(source.parent ? [source.parent] : []),
        ]);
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
  @BoardMessage('card:group')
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
          'card:group',
          sourceCard,
          context,
        );
        const target = await this.cardsService.getCardById(
          data.boardId,
          data.toCard,
          context.client,
        );
        await this.assertPresentationUnlocked(context, [
          sourceCard.id,
          target.id,
          ...(sourceCard.parent ? [sourceCard.parent] : []),
          ...(target.parent ? [target.parent] : []),
        ]);
        if (sourceCard.parent === target.id) {
          context.changed = false;
          context.emit('event:card:release', data.cardId);
          return { ok: true };
        }

        await this.permissionService.assertCan(
          user,
          data.boardId,
          'card:group',
          sourceCard,
          context,
        );
        if (sourceCard.id === target.id || target.parent)
          throw new Error('ACCESS_DENIED');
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
        await this.cardsService.regroupChildren(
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
        const finalFamily = await this.cardsService.consolidateFamilyLikes(
          data.boardId,
          target.id,
          context.client,
        );
        const card = finalFamily.find((item) => item.id === sourceCard.id)!;
        const toParent = finalFamily.find((item) => item.id === target.id)!;
        const affectedChildren = finalFamily.filter(
          (item) => item.parent === target.id && item.id !== sourceCard.id,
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
  @BoardMessage('card:grab')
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

        const source = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        await this.assertPlacementHintAllowed(
          user,
          data.boardId,
          context,
          source,
        );
        await this.assertFamilyUnlocked(data.boardId, [data.cardId], context);
        context.emit('event:card:grab', data.cardId);
        return { ok: true };
      },
      data,
    );
  }

  @SubscribeMessage('card:release')
  @BoardMessage('card:release')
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

        const source = await this.cardsService.getCardById(
          data.boardId,
          data.cardId,
          context.client,
        );
        // A late drag-release only clears an ephemeral hint after close.
        // mutation() still checks the current binding, session and board access.
        if (context.board.phase !== 'closed')
          await this.assertPlacementHintAllowed(
            user,
            data.boardId,
            context,
            source,
          );
        context.emit('event:card:release', data.cardId);
        return { ok: true };
      },
      data,
    );
  }

  @SubscribeMessage('comment:create')
  @BoardMessage('comment:create')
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
  @BoardMessage('comment:delete')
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

  @SubscribeMessage('timer:auto-transition:set')
  @BoardMessage('timer:auto-transition:set')
  async handleTimerAutoTransitionSet(
    @MessageBody() data: BoardBinding & CommandInput & { enabled: boolean },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        await this.permissionService.assertCan(
          client.data.user!,
          data.boardId,
          'board:manage',
          undefined,
          context,
        );
        if (context.board.phase === 'closed')
          throw new Error('ACTION_NOT_ALLOWED_IN_PHASE');
        context.changed = context.board.timer_auto_transition !== data.enabled;
        if (!context.changed) return { ok: true };
        // Once due, the scheduler must finish under the previous setting.
        const { rows: overdue } = await context.client.query<{ due: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM board_timer WHERE board_id=$1 AND is_running
               AND started_at IS NOT NULL
               AND started_at + duration_minutes * INTERVAL '1 minute' <= clock_timestamp()
           ) AS due`,
          [data.boardId],
        );
        if (overdue[0].due) throw new Error('TIMER_ALREADY_EXPIRED');
        const { rows } = await context.client.query<BoardRow>(
          'UPDATE boards SET timer_auto_transition=$2 WHERE id=$1 RETURNING *',
          [data.boardId, data.enabled],
        );
        context.emit(
          'state:board:timer-settings',
          pick(rows[0], ['id', 'timer_auto_transition']),
        );
        return { ok: true };
      },
      data,
      'timer:auto-transition:set',
    );
  }

  @SubscribeMessage('timer:start')
  @BoardMessage('timer:start')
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
  @BoardMessage('timer:stop')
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
  @BoardMessage('likes:limit')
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
  @BoardMessage('role:set')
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
        await this.reconcilePresentation(context);
        return { ok: true };
      },
      data,
      'role:set',
    );
  }

  @SubscribeMessage('visibility:set')
  @BoardMessage('visibility:set')
  async handleVisibilitySet(
    @MessageBody()
    data: BoardBinding &
      CommandInput & { mode: 'ideas' | 'votes'; hidden: boolean },
    @ConnectedSocket() client: BoardSocket,
  ) {
    return this.mutation(
      data.boardId,
      client,
      async (context) => {
        await this.permissionService.assertCan(
          client.data.user!,
          data.boardId,
          'board:manage',
          undefined,
          context,
        );
        const field = data.mode === 'ideas' ? 'hide_ideas' : 'hide_votes';
        context.changed = !!context.board[field] !== data.hidden;
        if (!context.changed) return { ok: true };
        if (
          data.hidden &&
          (await this.boardsRepo.hasVisibilityEntities(
            data.boardId,
            data.mode,
            context.client,
          ))
        )
          throw new Error('BOARD_VISIBILITY_LOCKED');
        const changed = await context.client.query<BoardRow>(
          `UPDATE boards SET ${field}=$2 WHERE id=$1 RETURNING *`,
          [data.boardId, data.hidden],
        );
        context.emit(
          'state:board:visibility',
          pick(changed.rows[0], ['id', ...VISIBILITY_FIELDS]),
        );
        return { ok: true };
      },
      data,
      'visibility:set',
    );
  }

  @SubscribeMessage('phase:set')
  @BoardMessage('phase:set')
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
  @BoardMessage('icebreaker:renew')
  async handleIceBreakerRenew(
    @MessageBody() data: BoardBinding & Partial<CommandInput>,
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
        return {
          ok: true,
          commandId: data.commandId,
          joinRequestId: data.joinRequestId,
        };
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
      rejectAnonymousUpdate(input);
      validateCommand(input);
      const fingerprint = this.sessions.fingerprint(op, {
        ...(business as Record<string, unknown>),
        ...(input.expectedLifecycleGeneration === undefined
          ? {}
          : { expectedLifecycleGeneration: input.expectedLifecycleGeneration }),
      });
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
            if (board) {
              assertActiveBoard(board);
              await this.assertGuestAvailable(db, board);
              assertLifecycleGeneration(
                board,
                input.expectedLifecycleGeneration,
              );
            }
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
            await this.reconcile({ board, client: db });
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
                refs: missing ? {} : projectRefs(receiptState.replay.refs),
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
            value: outcome!.value
              ? 'client' in outcome!.value
                ? pick(outcome!.value, ['client', 'role'])
                : projectBoard(outcome!.value)
              : outcome!.value,
          };
        },
      ).then((result) => ({
        ...result,
        ...(!result.result.resourceGone
          ? { lifecycleGeneration: input.expectedLifecycleGeneration ?? '0' }
          : {}),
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
    const rawBoardId = boardId;
    boardId = boardId.toLowerCase();
    return this.httpCommand(
      boardId,
      user,
      `http:board:${target === 'closed' ? 'close' : 'reopen'}`,
      input,
      { boardId: rawBoardId },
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
    const rawBoardId = boardId;
    boardId = boardId.toLowerCase();
    return this.httpCommand(
      boardId,
      user,
      'http:board:auth',
      input,
      { boardId: rawBoardId },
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
        // Confirming admission must preserve an explicitly assigned read-only role.
        if (old === 'readonly')
          return {
            changed: false,
            value: { client: user.sub, role: old },
          };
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
    input: DeleteConfirmation,
  ) {
    if (this.trash) return this.trash.trash(user, boardId, input);
    const rawBoardId = boardId;
    boardId = boardId.toLowerCase();
    return this.httpCommand(
      boardId,
      user,
      'http:board:delete',
      input,
      {
        boardId: rawBoardId,
        ...(input.expectedRevision !== undefined
          ? { expectedRevision: input.expectedRevision }
          : {}),
        ...(input.confirmedActionItemsTotal !== undefined
          ? { confirmedActionItemsTotal: input.confirmedActionItemsTotal }
          : {}),
      },
      async (context, cleanup) => {
        await this.permissionService.assertCan(
          user,
          boardId,
          'board:delete',
          undefined,
          context,
        );
        const presentation =
          this.presentationPlans.get(context.board)?.state ??
          this.coordinator.presentation.read(boardId);
        if (presentation.sessionId)
          throw new Error('PRESENTATION_TARGET_LOCKED');
        cleanup.push(...this.cardEdits.refs(boardId));
        if (this.actionItems) {
          const counts = await this.actionItems.repo.counts(
            boardId,
            context.client,
          );
          if (input.expectedRevision !== undefined)
            validateRevision(input.expectedRevision, 'expectedRevision', true);
          if (
            input.confirmedActionItemsTotal !== undefined &&
            (!Number.isSafeInteger(input.confirmedActionItemsTotal) ||
              input.confirmedActionItemsTotal < 0)
          )
            throw new Error('VALIDATION_ERROR');
          if (
            counts.total > 0 &&
            (input.expectedRevision === undefined ||
              input.confirmedActionItemsTotal === undefined)
          )
            throw new Error('BOARD_DELETE_CONFIRMATION_REQUIRED');
          if (
            (input.expectedRevision !== undefined &&
              input.expectedRevision !==
                String(context.board.commit_revision)) ||
            (input.confirmedActionItemsTotal !== undefined &&
              input.confirmedActionItemsTotal !== counts.total)
          )
            throw new Error('BOARD_DELETE_CONFIRMATION_CHANGED');
        }
        return {
          changed: true,
          deleted: true,
          value: await this.boardsRepo.deleteBoard(boardId, context.client),
        };
      },
    );
  }

  async advanceTimers() {
    for (const boardId of this.coordinator.presentation.activeBoards()) {
      await this.coordinator.run(boardId, async () => {
        try {
          await this.boardsRepo.withBoardTransaction(boardId, (context) =>
            this.reconcilePresentation(context),
          );
        } catch (error) {
          if (error instanceof BoardExpiredError)
            this.expireGuestBoard(boardId);
          else if ((error as Error).message === 'BOARD_NOT_FOUND')
            this.coordinator.deleted(boardId);
          else this.coordinator.dirty(boardId);
        }
      });
    }
    this.capacity.expireDue();
    const candidates = new Set(this.capacity.stopCandidates());
    if (!this.startupRecoveryDone && Date.now() >= this.startupResumeUntil) {
      for (const id of await this.boardsRepo.getRunningTimerIds()) {
        candidates.add(id);
        if (!this.capacity.occupied(id)) this.capacity.requireStop(id);
      }
      this.startupRecoveryDone = true;
    }
    for (const id of await this.boardsRepo.getExpiredTimerIds())
      candidates.add(id);
    let failure: Error | undefined;
    for (const id of candidates) {
      try {
        await this.coordinator.run(id, async () => {
          if (!this.capacity.occupied(id)) {
            await this.stopEmptyBoard(id);
            return;
          }
          try {
            await this.boardsRepo.withBoardTransaction(id, (context) =>
              this.reconcile(context),
            );
          } catch (error: unknown) {
            if (error instanceof BoardExpiredError) {
              this.expireGuestBoard(id);
              return;
            }
            if ((error as { message?: unknown }).message === 'BOARD_NOT_FOUND')
              return;
            throw error;
          }
          for (const board of await this.boardsRepo.advanceExpiredTimers(
            id,
            () => this.capacity.occupied(id),
          )) {
            if (board.timer_auto_transition) this.coordinator.phase(board);
            else {
              this.coordinator.remember(id, String(board.commit_revision));
              this.coordinator.emit(id, 'state:timer', board.timers ?? null);
            }
          }
          if (!this.capacity.occupied(id)) await this.stopEmptyBoard(id);
        });
      } catch (error) {
        failure ??=
          error instanceof Error
            ? error
            : new Error('Could not advance board timers');
      }
    }
    // Report a failure to the scheduler after unrelated boards made progress.
    if (failure) throw failure;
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
    for (const boardId of boardIds) {
      await this.coordinator.run(boardId, async () => {
        let users: Awaited<ReturnType<BoardsService['getUsersByBoard']>>;
        try {
          // Only confirmed SQL truth may advance the fallback baseline or
          // enqueue a profile delta. A captured HTTP DTO may already be stale.
          users = await this.boardsRepo.withBoardTransaction(
            boardId,
            ({ client: db, board }) => {
              this.coordinator.rememberBoard({
                id: boardId,
                anonymous: board.anonymous ?? false,
              });
              return this.boardsService.getUsersByBoard(
                boardId,
                db,
                this.getBoardClients(boardId).map((entry) => entry.id),
                board.anonymous ?? false,
              );
            },
          );
        } catch (error) {
          this.coordinator.dirty(boardId);
          if ((error as { message?: unknown }).message === 'BOARD_NOT_FOUND')
            return;
          throw error;
        }
        this.reconcileAvatars(boardId, users);
      });
    }
  }
}
