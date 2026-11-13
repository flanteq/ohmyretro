import { BoardsService } from './boards.service';
import { CardsService } from '../cards/cards.service';
import { CommentsService } from '../comments/comments.service';
import { ConnectedSocket, MessageBody, SubscribeMessage, WebSocketGateway, WebSocketServer, WsException } from '@nestjs/websockets';
import { Injectable } from '@nestjs/common';
import { Socket, Server } from 'socket.io';
import { TimerRepository } from '../timer/timer.repository';
import * as jwt from 'jsonwebtoken';
import { BoardClient } from './boards.types';
import * as cookie from 'cookie';
import { BoardsRepository } from './boards.repository';
import { AuthUserExtended } from '../auth/auth.context';
import { getAvatarUrl } from 'src/auth/avatar.util';
import { PermissionService } from '../permissions/permissions.service';
import { IcebreakerService } from 'src/icebreaker/icebreaker.service';
import { RetroPhase, BoardRole } from './boards.policy';
import { createHash } from 'node:crypto';
import { CardEditLocks } from './card-edit-locks';
import { BoardCoordinator } from './board-coordinator';
import { BoardTransaction } from './board-transaction';

type MutationContext = BoardTransaction & {
  emit: (event: string, payload: any) => void;
  toClient: (event: string, payload: any) => void;
  afterCommit: (action: () => void | Promise<void>) => void;
};

@WebSocketGateway({
  cors: {
    origin: '*',
  },
})
@Injectable()
export class BoardsGateway {
  @WebSocketServer()
  server: Server;
  private boardClients = new Map<string, BoardClient>();
  private socketToUser = new Map<string, string>();
  private cardEdits: CardEditLocks;

  onModuleDestroy() { this.cardEdits.destroy(); }

  private assertEditClient(client: Socket, boardId: string) {
    if (!client.connected || !client.data.user || client.data.explicitLogout || this.socketToUser.get(client.id) !== this.clientKey(boardId, client.data.user.sub))
      throw new Error('AUTH_UNAUTHORIZED');
  }

  private async assertFamilyUnlocked(boardId: string, ids: string[], context?: BoardTransaction) {
    const families = await Promise.all(ids.map(id => this.cardsService.getCardFamilyIds(boardId, id, context?.client)));
    if (context?.client) await context.client.query(
      'SELECT id FROM column_cards WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [families.flat()],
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
    private readonly coordinator: BoardCoordinator = new BoardCoordinator(),
  ) {
    this.cardEdits = coordinator.edits;
    coordinator.setPublisher((boardId, event, payload) => this.server.to(boardId).emit(event, payload));
  }

  private mutation<T>(boardId: string, client: Socket, operation: (context: MutationContext) => Promise<T>) {
    return this.coordinator.run(boardId, async () => {
      const user = client.data.user;
      const assertClient = () => {
        if (!user || client.connected === false || !client.data.user || client.data.explicitLogout || client.data.user.sub !== user.sub)
          throw new Error('AUTH_UNAUTHORIZED');
      };
      assertClient();
      const postCommit: (() => void | Promise<void>)[] = [];
      const result = await this.boardsRepo.withBoardTransaction(boardId, async (locked) => {
        assertClient();
        const context: MutationContext = {
          ...locked,
          emit: (event, payload) => postCommit.push(() => { this.coordinator.emit(boardId, event, payload); }),
          toClient: (event, payload) => postCommit.push(() => { client.emit(event, payload); }),
          afterCommit: (action) => postCommit.push(action),
        };
        const value = await operation(context);
        assertClient();
        return value;
      });
      for (const action of postCommit) await action();
      return result;
    }).catch(error => { throw error instanceof WsException ? error : new WsException(error.message); });
  }

  private clientKey(boardId: string, userId: string) {
    return `${boardId}:${userId}`;
  }

  private async allowedEdits(boardId: string, userId: string, role: BoardRole, context: BoardTransaction) {
    const keep = new Set<string>();
    for (const edit of this.cardEdits.snapshot(boardId).filter(edit => edit.userId === userId)) {
      const card = await this.cardsService.getCardById(boardId, edit.cardId, context.client);
      try {
        this.permissionService.assertContext({ sub: userId } as any, context.board, role, 'card:edit', card);
        keep.add(edit.cardId);
      } catch { /* Only leases forbidden by the new role are released. */ }
    }
    return keep;
  }

  private sessionKey(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private removeBoardClient(key: string) {
    const client = this.boardClients.get(key);
    if (!client || client.sockets.size > 0) return;
    if (client.disconnectTimer) clearTimeout(client.disconnectTimer);
    this.boardClients.delete(key);
    this.server.to(client.boardId).emit('event:client:left', { id: client.id });
    if (![...this.boardClients.values()].some(other => other.boardId === client.boardId))
      this.icebreakerService.clear(client.boardId);
  }

  disconnectSession(userId: string, token: string) {
    const session = this.sessionKey(token);
    const sockets = [...this.server.sockets.sockets.values()].filter(
      socket => socket.data.user?.sub === userId && socket.data.authSession === session,
    );
    for (const socket of sockets) {
      socket.data.explicitLogout = true;
      socket.data.user = undefined;
      socket.emit('auth:logout');
      socket.disconnect(true);
    }
    // Logout may happen after leaving a board while its reconnect grace period is pending.
    for (const [key, client] of this.boardClients) {
      if (client.id === userId && client.disconnectSession === session)
        this.removeBoardClient(key);
    }
  }

  private serializeClient(client: BoardClient) {
    return {
      id: client.id,
      name: client.name,
      avatarUrl: client.avatarUrl,
      status: client.status,
      role: client.role
    };
  }

  private getBoardClients(boardId: string) {
    return [...this.boardClients.values()].filter(c => c.boardId === boardId).map(c => this.serializeClient(c));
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

  handleConnection(client: Socket) {
    try {
      const cookiesHeader = client.handshake.headers.cookie || '';
      const cookies = cookie.parse(cookiesHeader);
      const token = cookies.token;
      if (!token) {
        client.disconnect();
        return;
      }

      const payload = jwt.verify(token, process.env.JWT_SECRET!) as {
        sub: string;
        name: string;
        type: string;
      };
      client.data.authSession = this.sessionKey(token);
      client.data.user = {
        ...payload,
        avatarUrl: getAvatarUrl(payload.sub)
      }
    } catch (e) {
      client.disconnect();
    }
  }

  handleDisconnect(
    client: Socket
  ) {
    this.cardEdits.releaseSocket(client.id);
    const key = this.socketToUser.get(client.id);
    if (!key) return;

    const boardClient = this.boardClients.get(key);
    if (!boardClient) return;

    boardClient.sockets.delete(client.id);
    this.socketToUser.delete(client.id);

    if (boardClient.sockets.size > 0) return;
    boardClient.disconnectSession = client.data.authSession;
    if (client.data.explicitLogout) {
      this.removeBoardClient(key);
      return;
    }
    boardClient.disconnectTimer = setTimeout(() => this.removeBoardClient(key), 8000);
  }

  @SubscribeMessage('board:join')
  async handleJoinBoard(
    @MessageBody() boardId: string,
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if ( !user?.sub ) throw new WsException('AUTH_UNAUTHORIZED');
    const board = await this.boardsService.getBoardById(boardId);
    if ( !board ) throw new WsException('BOARD_NOT_FOUND');
    const role = await this.boardsService.roleGet(boardId, user.sub);
    if ( !role ) throw new WsException('BOARD_JOIN_FORBIDDEN');

    const icebreakers = await this.icebreakerService.getOrCreate(boardId);
    if (!client.connected || !client.data.user || client.data.explicitLogout) return;
    client.join(boardId);
    const key = this.clientKey( boardId, user.sub );
    let boardClient = this.boardClients.get( key );

    if ( !boardClient ) {
      boardClient = {
        id: user.sub,
        name: user.name,
        avatarUrl: user.avatarUrl,
        role: role,
        boardId,
        sockets: new Set(),
        status: 'online',
      };

      this.boardClients.set(key, boardClient);

      client.to(boardId).emit('event:client:join',
        this.serializeClient( boardClient ),
      );
    }

    boardClient.sockets.add(client.id);
    boardClient.status = 'online';
    boardClient.disconnectSession = undefined;

    if (boardClient.disconnectTimer) {
      clearTimeout(boardClient.disconnectTimer);
      boardClient.disconnectTimer = undefined;
    }

    this.socketToUser.set(client.id, key);

    // A joining tab must receive its snapshot before subsequent text mutations.
    await this.cardEdits.run(boardId, async () => {
      const state = await this.boardsService.getBoardState( boardId );
      const roles = await this.boardsRepo.getBoardRoles( boardId );
      const users = await this.boardsService.getUsersByBoard( boardId );
      const clients = this.getBoardClients( boardId );
      const userLikes = await this.boardsService.getUserLikesCount( boardId, user );

      const rolesMap = new Map((roles ?? []).map(r => [r.user_id, r.role]));
      const usersMap = new Map(users.map(u => [u.id, u]));
      const clientsMap = new Map(clients.map(c => [c.id, c]));

      const allIds = new Set([
        ...users.map(u => u.id),
        ...clients.map(c => c.id)
      ]);

      const boardUsers = [...allIds].map(id => {
        const user = usersMap.get(id);
        const client = clientsMap.get(id);

        return {
          id,
          name: user?.name ?? client?.name ?? null,
          avatarUrl: getAvatarUrl(id),
          status: client?.status ?? 'offline',
          role: rolesMap.get(id) ?? 'participant',
        };
      });

      client.emit('board:state', {
        ...state,
        userLikes,
        edits: this.cardEdits.snapshot(boardId),
        users: boardUsers,
        icebreakers
      });
    });
  }

  @SubscribeMessage('card:edit:start')
  async handleEditStart(
    @MessageBody() data: { boardId: string; cardId: string },
    @ConnectedSocket() client: Socket,
  ) {
    return this.mutation(data.boardId, client, async (context) => {
        this.assertEditClient(client, data.boardId);
        const epoch = this.cardEdits.epoch(data.boardId);
        const card = await this.cardsService.getCardById(data.boardId, data.cardId, context.client);
        await this.permissionService.assertCan(client.data.user, data.boardId, 'card:edit', card, context);
        await this.assertFamilyUnlocked(data.boardId, [data.cardId], context);
        this.assertEditClient(client, data.boardId);
        if (epoch !== this.cardEdits.epoch(data.boardId)) throw new Error('CARD_EDIT_EXPIRED');
        const result: { ok: boolean; edit?: any } = { ok: true };
        context.afterCommit(() => {
          this.assertEditClient(client, data.boardId);
          result.edit = this.cardEdits.acquire(data.boardId, data.cardId, client.id, client.data.user.sub, client.data.user.name);
        });
        context.emit('event:card:release', data.cardId);
        return result;
    }).catch(error => ({ ok: false, message: error.message }));
  }

  @SubscribeMessage('card:edit:save')
  async handleEditSave(
    @MessageBody() data: { boardId: string; cardId: string; editId: string; text: string },
    @ConnectedSocket() client: Socket,
  ) {
    return this.mutation(data.boardId, client, async (context) => {
        this.assertEditClient(client, data.boardId);
        const text = typeof data.text === 'string' ? data.text.trim() : '';
        if (!text) throw new Error('CARD_EMPTY_TEXT');
        if (text.length > 8000) throw new Error('CARD_TEXT_TOO_LONG');
        if (context.client) await context.client.query(
          'SELECT c.id FROM column_cards c JOIN board_columns col ON col.id=c.column_id WHERE col.board_id=$1 AND c.id=$2 FOR UPDATE OF c',
          [data.boardId, data.cardId],
        );
        const card = await this.cardsService.getCardById(data.boardId, data.cardId, context.client);
        await this.permissionService.assertCan(client.data.user, data.boardId, 'card:edit', card, context);
        this.assertEditClient(client, data.boardId);
        this.cardEdits.renew(data.boardId, data.cardId, data.editId, client.id);
        const updated = await this.cardsService.editCard(data.boardId, data.cardId, text, context.client);
        context.emit('event:card:update', updated);
        this.cardEdits.assertOwner(data.boardId, data.cardId, data.editId, client.id);
        context.afterCommit(() => this.cardEdits.cancel(data.boardId, data.cardId, data.editId, client.id));
        return { ok: true };
    }).catch(error => ({ ok: false, message: error.message }));
  }

  @SubscribeMessage('card:edit:heartbeat')
  async handleEditHeartbeat(
    @MessageBody() data: { boardId: string; cardId: string; editId: string },
    @ConnectedSocket() client: Socket,
  ) {
    return this.mutation(data.boardId, client, async (context) => {
      this.assertEditClient(client, data.boardId);
      const card = await this.cardsService.getCardById(data.boardId, data.cardId, context.client);
      await this.permissionService.assertCan(client.data.user, data.boardId, 'card:edit', card, context);
      this.cardEdits.renew(data.boardId, data.cardId, data.editId, client.id);
      return { ok: true };
    }).catch(error => ({ ok: false, message: error.message }));
  }

  @SubscribeMessage('card:edit:cancel')
  handleEditCancel(
    @MessageBody() data: { boardId: string; cardId: string; editId: string },
    @ConnectedSocket() client: Socket,
  ) {
    this.cardEdits.cancel(data.boardId, data.cardId, data.editId, client.id);
    return { ok: true };
  }

  @SubscribeMessage('card:create')
  async handleNewCard(
    @MessageBody() data: { boardId: string, columnId: string, text: string },
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(data.boardId, client, async (context) => {
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text) throw new WsException('CARD_EMPTY_TEXT');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'card:create', undefined, context);
      await this.cardsService.assertColumnsOnBoard(data.boardId, [data.columnId], context.client);
      const card = await this.cardsService.createCard(user, data.columnId, text, context.client);
      context.emit( 'event:card:create', card );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  @SubscribeMessage('card:delete')
  async handleDeleteCard(
    @MessageBody() data: { boardId: string, cardId: string },
    @ConnectedSocket() client: Socket,
  ) {
    return this.mutation(data.boardId, client, async (context) => {
      const user = client.data.user;
      if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

      try{
        let cardCheck = await this.cardsService.getCardById( data.boardId, data.cardId, context.client);
        await this.permissionService.assertCan( user, data.boardId, 'card:delete', cardCheck, context);
        await this.assertFamilyUnlocked(data.boardId, [data.cardId], context);
        cardCheck = await this.cardsService.getCardById(data.boardId, data.cardId, context.client);
        await this.permissionService.assertCan(user, data.boardId, 'card:delete', cardCheck, context);
        if (client.connected === false || !client.data.user) throw new Error('AUTH_UNAUTHORIZED');
        const affectedChildren = await this.cardsService.ungroupChildren( data.boardId, data.cardId, context.client);
        const card = await this.cardsService.deleteCard( data.boardId, data.cardId, context.client);
        const affectedParent = ( card.parent ) ? await this.cardsService.getCardById( data.boardId, cardCheck.parent, context.client ) : null;
        context.emit( 'event:card:delete', { card, affectedChildren, affectedParent } );
        return { ok: true };
      } catch( error ){
        throw new WsException( error.message );
      }
    });
  }

  @SubscribeMessage('card:like')
  async handleToggleLike(
    @MessageBody() data: { boardId: string, cardId: string },
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(data.boardId, client, async (context) => {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');
    const card = await this.cardsService.getCardById( data.boardId, data.cardId, context.client);
    if( card.parent && !card.likes.includes(user.sub) ) throw new WsException('LIKE_CHILD_CARD');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'card:like', undefined, context);
      const card = await this.cardsService.toggleLike( user, data.cardId, context.client);
      const userLikes = await this.boardsService.getUserLikesCount( data.boardId, user, context.client);
      context.emit( 'event:card:like', card );
      context.toClient('state:likes:count', userLikes );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  @SubscribeMessage('card:move')
  async handleMoveCard(
    @MessageBody() data: { boardId: string, fromColumn: string, toColumn: string, cardId: string, beforeCard: string },
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(data.boardId, client, async (context) => {
      const user = client.data.user;
      if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

      try {
        await this.permissionService.assertCan( user, data.boardId, 'card:move', undefined, context);
        const source = await this.cardsService.getCardById(data.boardId, data.cardId, context.client);
        if (source.column !== data.fromColumn) throw new Error('ACCESS_DENIED');
        await this.cardsService.assertColumnsOnBoard(data.boardId, [data.fromColumn, data.toColumn], context.client);
        await this.assertFamilyUnlocked(data.boardId, [data.cardId], context);
        if (client.connected === false || !client.data.user) throw new Error('AUTH_UNAUTHORIZED');
        const card = await this.cardsService.moveCard( data.fromColumn, data.toColumn, data.cardId, context.client);
        const affectedChildren = await this.cardsService.moveChildren( data.cardId, data.toColumn, context.client);
        const parent = (card.from_parent) ? await this.cardsService.getCardById( data.boardId, card.from_parent, context.client ) : null;
        const extraData = {
          fromColumn: data.fromColumn,
          fromParent: parent
        }
        context.emit( 'event:card:move', { card, affectedChildren, extraData } );
        return { ok: true };
      } catch( error ){
        throw new WsException( error.message );
      }
    });
  }

  @SubscribeMessage('card:group')
  async handleGroupCard(
    @MessageBody() data: { boardId: string, fromColumn: string, toColumn: string, cardId: string, toCard: string },
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(data.boardId, client, async (context) => {
      const user = client.data.user;
      if( !user ) throw new WsException('AUTH_UNAUTHORIZED');
      const sourceCard = await this.cardsService.getCardById( data.boardId, data.cardId, context.client);
      await this.permissionService.assertCan(user,data.boardId,'card:move',undefined,context);
      if( sourceCard.parent === data.toCard ) {
        context.emit( 'event:card:release', data.cardId );
        return { ok: true };
      }

      try {
        await this.permissionService.assertCan( user, data.boardId, 'card:move', undefined, context);
        if (data.cardId === data.toCard) throw new Error('ACCESS_DENIED');
        const target = await this.cardsService.getCardById(data.boardId, data.toCard, context.client);
        if (target.parent) throw new Error('ACCESS_DENIED');
        await this.cardsService.assertColumnsOnBoard(data.boardId, [data.fromColumn, data.toColumn], context.client);
        if (target.column !== data.toColumn || sourceCard.column !== data.fromColumn) throw new Error('ACCESS_DENIED');
        await this.assertFamilyUnlocked(data.boardId, [data.cardId, data.toCard], context);
        if (client.connected === false || !client.data.user) throw new Error('AUTH_UNAUTHORIZED');
        const affectedChildren = await this.cardsService.regroupChildren( data.cardId, data.fromColumn, data.toColumn, data.toCard, context.client);
        const cardCheck = await this.cardsService.groupCard( data.cardId, data.fromColumn, data.toColumn, data.toCard, context.client);
        const fromParent = (cardCheck.old_parent) ? await this.cardsService.getCardById( data.boardId, cardCheck.old_parent, context.client ) : null;
        const toParent = (cardCheck.parent) ? await this.cardsService.getCardById( data.boardId, data.toCard, context.client ) : null;
        const card = await this.cardsService.getCardById( data.boardId, data.cardId, context.client);
        const extraData = {
          fromParent: fromParent,
          toParent: toParent
        }
        context.emit( 'event:card:group', { card, affectedChildren, extraData } );
        return { ok: true };
      } catch( error ){
        throw new WsException( error.message );
      }
    });
  }

  @SubscribeMessage('card:grab')
  async handleGrabCard(
    @MessageBody() data: { boardId: string, cardId: string},
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(data.boardId, client, async (context) => {
      const user = client.data.user;
      if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

      try {
        await this.permissionService.assertCan( user, data.boardId, 'card:move', undefined, context);
        await this.cardsService.getCardById(data.boardId, data.cardId, context.client);
        await this.assertFamilyUnlocked(data.boardId, [data.cardId], context);
        context.emit( 'event:card:grab', data.cardId );
        return { ok: true };
      } catch( error ){
        throw new WsException( error.message );
      }
    });
  }

  @SubscribeMessage('card:release')
  async handleReleaseCard(
    @MessageBody() data: { boardId: string, cardId: string},
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(data.boardId, client, async (context) => {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try{
      await this.permissionService.assertCan( user, data.boardId, 'card:move', undefined, context);
      context.emit( 'event:card:release', data.cardId );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  @SubscribeMessage('comment:create')
  async addComment(
    @MessageBody() data: { boardId: string, cardId: string; text: string },
    @ConnectedSocket() client: Socket,
  ) {
    return this.mutation(data.boardId, client, async (context) => {
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text) throw new WsException('COMMENT_EMPTY_TEXT');
    const card = await this.cardsService.getCardById( data.boardId, data.cardId, context.client);
    if( card.parent ) throw new WsException('COMMENT_CHILD_CARD');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'comment:create', undefined, context);
      const comment = await this.commentsService.createComment( user, data.cardId, text, context.client);
      const card = await this.cardsService.getCardById( data.boardId, data.cardId, context.client);
      context.emit('event:comment:create', { card: card, comment: comment });
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  @SubscribeMessage('comment:delete')
  async handleDeleteCardComment(
    @MessageBody() data: { boardId: string, cardId: string, commentId: string },
    @ConnectedSocket() client: Socket,
  ) {
    return this.mutation(data.boardId, client, async (context) => {
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.cardsService.getCardById(data.boardId, data.cardId, context.client);
      if (context.client) await context.client.query(
        `SELECT com.id FROM card_comments com
         JOIN column_cards c ON c.id=com.card_id JOIN board_columns col ON col.id=c.column_id
         WHERE col.board_id=$1 AND c.id=$2 AND com.id=$3 FOR UPDATE OF com`,
        [data.boardId, data.cardId, data.commentId],
      );
      const commentCheck = await this.commentsService.getCommentById( data.cardId, data.commentId, context.client);
      await this.permissionService.assertCan( user, data.boardId, 'comment:delete', commentCheck, context);
      const comment = await this.commentsService.deleteComment( data.cardId, data.commentId, context.client);
      const card = await this.cardsService.getCardById( data.boardId, data.cardId, context.client);
      context.emit( 'event:comment:delete', { card: card, comment: comment } );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  @SubscribeMessage('timer:start')
  async startTimer(
    @MessageBody() { boardId, minutes },
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(boardId, client, async (context) => {
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, boardId, 'board:manage:timer', undefined, context);
      await this.timerRepo.start( boardId, minutes, context.client);
      const timer = await this.timerRepo.get( boardId, context.client);
      context.emit( 'state:timer', timer );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  @SubscribeMessage('timer:stop')
  async stopTimer(
    @MessageBody() { boardId },
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(boardId, client, async (context) => {
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, boardId, 'board:manage:timer', undefined, context);
      await this.timerRepo.stop( boardId, context.client);
      const timer = await this.timerRepo.get( boardId, context.client);
      context.emit( 'state:timer', timer );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  @SubscribeMessage('likes:limit')
  async handleLikesLimit(
    @MessageBody() data: { boardId: string, limit: number },
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(data.boardId, client, async (context) => {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try{
      await this.permissionService.assertCan( user, data.boardId, 'board:manage:likes', undefined, context);
      const limit = await this.boardsRepo.setLikesLimit( data.boardId, data.limit, context.client);
      context.emit( 'state:likes:limit', limit );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  @SubscribeMessage('role:set')
  async handleUserToggleModerator(
    @MessageBody() data: { boardId: string, userId: string, role: string },
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(data.boardId, client, async (context) => {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'board:manage:role', undefined, context);
      const actorRole = await this.boardsService.roleGet(data.boardId, user.sub, context.client);
      const userRole = await this.boardsService.roleGet(data.boardId, data.userId, context.client);
      const rank = { owner: 3, moderator: 2, participant: 1, readonly: 0 };
      if (!['moderator', 'participant', 'readonly'].includes(data.role)
        || user.sub === data.userId || !userRole || rank[userRole] >= rank[actorRole]
        || rank[data.role] >= rank[actorRole]) throw new WsException('ROLE_SET_MODERATOR_DENIED');
      const board = await this.boardsService.getBoardById( data.boardId, context.client);
      const role = await this.boardsService.roleSet( data.boardId, data.userId, data.role, board.board_type, context.client);
      const keep = await this.allowedEdits(data.boardId, data.userId, data.role as BoardRole, context);
      context.afterCommit(() => this.cardEdits.invalidateExcept(data.boardId, data.userId, keep));
      context.emit( 'event:role:set', role );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  @SubscribeMessage('phase:set')
  async handlePhaseSet(
    @MessageBody() data: { boardId: string, targetPhase: RetroPhase },
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(data.boardId, client, async (context) => {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'board:manage:phase', undefined, context);
      const board = await this.boardsService.changePhase( data.boardId, data.targetPhase, context.client);
      if( board !== null)
        context.afterCommit(() => this.coordinator.phase({ ...board, id: data.boardId }));
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  @SubscribeMessage('icebreaker:renew')
  async handleIceBreakerRenew(
    @MessageBody() data: { boardId: string },
    @ConnectedSocket() client: Socket
  ) {
    return this.mutation(data.boardId, client, async (context) => {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'board:manage:icebreaker', undefined, context);
      context.afterCommit(async () => {
        const icebreakers = await this.icebreakerService.regenerate(data.boardId);
        context.emit('event:icebreakers:renew', icebreakers);
      });
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
    });
  }

  async notifyBoardDeleted(
    boardId: string
  ) {
    this.coordinator.deleted(boardId);
  }

  async httpPhase(boardId: string, user: AuthUserExtended, target: RetroPhase, action: 'board:state:close' | 'board:state:reopen') {
    return this.coordinator.run(boardId, async () => {
      const board = await this.boardsRepo.withBoardTransaction(boardId, async context => {
        await this.permissionService.assertCan(user, boardId, action, undefined, context);
        return this.boardsRepo.changePhase(boardId, target, undefined, context.client);
      });
      this.coordinator.phase(board);
      return board;
    });
  }

  async httpPasswordJoin(boardId: string, user: AuthUserExtended) {
    return this.coordinator.run(boardId, async () => {
      let keep = new Set<string>();
      const role = await this.boardsRepo.withBoardTransaction(boardId, async context => {
        if (!context.board.password_hash) throw new Error('BOARD_INVALID_PASSWORD');
        const result = await this.boardsService.roleSet(boardId,user.sub,'participant','protected',context.client);
        keep = await this.allowedEdits(boardId,user.sub,'participant',context);
        return result;
      });
      this.cardEdits.invalidateExcept(boardId,user.sub,keep);
      this.coordinator.emit(boardId,'event:role:set',role);
      return role;
    });
  }

  async httpDelete(boardId: string, user: AuthUserExtended) {
    return this.coordinator.run(boardId, async () => {
      const board = await this.boardsRepo.withBoardTransaction(boardId, async context => {
        await this.permissionService.assertCan(user, boardId, 'board:delete', undefined, context);
        return this.boardsRepo.deleteBoard(boardId, context.client);
      });
      this.coordinator.deleted(boardId);
      return board;
    });
  }

  async advanceTimers() {
    for (const id of await this.boardsRepo.getExpiredTimerIds()) {
      await this.coordinator.run(id, async () => {
        for (const board of await this.boardsRepo.advanceExpiredTimers(id)) this.coordinator.phase(board);
      });
    }
  }

  async notifyBoardPhase(
    board: any
  ) {
    this.coordinator.phase(board);
  }

  async notifyUserUpdated(
    user: AuthUserExtended
  ){
    const boards = await this.boardsRepo.getAllUserBoards( user );
    const boardIds = new Set<string>([
      ...boards,
      ...this.getOnlineBoardsForUser(user.sub),
    ]);
    const client = {
      id: user.sub,
      name: user.name,
      avatarUrl: user.avatarUrl
    }
    for (const boardId of boardIds) {
      this.server.to(boardId).emit('event:client:update', client);
    }
  }
}
