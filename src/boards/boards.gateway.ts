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
import { RetroPhase } from './boards.policy';
import { createHash } from 'node:crypto';
import { CardEditLocks } from './card-edit-locks';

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
  private cardEdits = new CardEditLocks((boardId, edit) => this.server.to(boardId).emit('event:card:editing', edit));

  onModuleDestroy() { this.cardEdits.destroy(); }

  private assertEditClient(client: Socket, boardId: string) {
    if (!client.connected || !client.data.user || client.data.explicitLogout || this.socketToUser.get(client.id) !== this.clientKey(boardId, client.data.user.sub))
      throw new Error('AUTH_UNAUTHORIZED');
  }

  private async assertFamilyUnlocked(boardId: string, ids: string[]) {
    const families = await Promise.all(ids.map(id => this.cardsService.getCardFamilyIds(boardId, id)));
    this.cardEdits.assertUnlocked(boardId, families.flat());
  }

  constructor(
    private readonly boardsService: BoardsService,
    private readonly cardsService: CardsService,
    private readonly commentsService: CommentsService,
    private readonly timerRepo: TimerRepository,
    private readonly boardsRepo: BoardsRepository,
    private readonly permissionService: PermissionService,
    private readonly icebreakerService: IcebreakerService
  ) {}

  private clientKey(boardId: string, userId: string) {
    return `${boardId}:${userId}`;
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
    return this.cardEdits.run(data.boardId, async () => {
      try {
        this.assertEditClient(client, data.boardId);
        const epoch = this.cardEdits.epoch(data.boardId);
        const card = await this.cardsService.getCardById(data.boardId, data.cardId);
        await this.permissionService.assertCan(client.data.user, data.boardId, 'card:edit', card);
        await this.assertFamilyUnlocked(data.boardId, [data.cardId]);
        this.assertEditClient(client, data.boardId);
        if (epoch !== this.cardEdits.epoch(data.boardId)) throw new Error('CARD_EDIT_EXPIRED');
        const edit = this.cardEdits.acquire(data.boardId, data.cardId, client.id, client.data.user.sub, client.data.user.name);
        this.server.to(data.boardId).emit('event:card:release', data.cardId);
        return { ok: true, edit };
      } catch (error) { return { ok: false, message: error.message }; }
    });
  }

  @SubscribeMessage('card:edit:save')
  async handleEditSave(
    @MessageBody() data: { boardId: string; cardId: string; editId: string; text: string },
    @ConnectedSocket() client: Socket,
  ) {
    return this.cardEdits.run(data.boardId, async () => {
      try {
        this.assertEditClient(client, data.boardId);
        const text = typeof data.text === 'string' ? data.text.trim() : '';
        if (!text) throw new Error('CARD_EMPTY_TEXT');
        if (text.length > 8000) throw new Error('CARD_TEXT_TOO_LONG');
        const card = await this.cardsService.getCardById(data.boardId, data.cardId);
        await this.permissionService.assertCan(client.data.user, data.boardId, 'card:edit', card);
        this.assertEditClient(client, data.boardId);
        this.cardEdits.renew(data.boardId, data.cardId, data.editId, client.id);
        const updated = await this.cardsService.editCard(data.boardId, data.cardId, text);
        this.server.to(data.boardId).emit('event:card:update', updated);
        this.cardEdits.cancel(data.boardId, data.cardId, data.editId, client.id);
        return { ok: true };
      } catch (error) { return { ok: false, message: error.message }; }
    });
  }

  @SubscribeMessage('card:edit:heartbeat')
  async handleEditHeartbeat(
    @MessageBody() data: { boardId: string; cardId: string; editId: string },
    @ConnectedSocket() client: Socket,
  ) {
    try {
      this.assertEditClient(client, data.boardId);
      this.cardEdits.renew(data.boardId, data.cardId, data.editId, client.id);
      return { ok: true };
    } catch (error) { return { ok: false, message: error.message }; }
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
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text) throw new WsException('CARD_EMPTY_TEXT');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'card:create' );
      await this.cardsService.assertColumnsOnBoard(data.boardId, [data.columnId]);
      const card = await this.cardsService.createCard(user, data.columnId, text);
      this.server.to(data.boardId).emit( 'event:card:create', card );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('card:delete')
  async handleDeleteCard(
    @MessageBody() data: { boardId: string, cardId: string },
    @ConnectedSocket() client: Socket,
  ) {
    return this.cardEdits.run(data.boardId, async () => {
      const user = client.data.user;
      if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

      try{
        const cardCheck = await this.cardsService.getCardById( data.boardId, data.cardId );
        await this.permissionService.assertCan( user, data.boardId, 'card:delete', cardCheck );
        await this.assertFamilyUnlocked(data.boardId, [data.cardId]);
        if (client.connected === false || !client.data.user) throw new Error('AUTH_UNAUTHORIZED');
        const card = await this.cardsService.deleteCard( data.boardId, data.cardId );
        const affectedChildren = await this.cardsService.ungroupChildren( data.boardId, data.cardId );
        const affectedParent = ( card.parent ) ? await this.cardsService.getCardById( data.boardId, cardCheck.parent ) : null;
        this.server.to(data.boardId).emit( 'event:card:delete', { card, affectedChildren, affectedParent } );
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
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');
    const card = await this.cardsService.getCardById( data.boardId, data.cardId );
    if( card.parent && !card.likes.includes(user.sub) ) throw new WsException('LIKE_CHILD_CARD');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'card:like' );
      const card = await this.cardsService.toggleLike( user, data.cardId );
      const userLikes = await this.boardsService.getUserLikesCount( data.boardId, user );
      this.server.to( data.boardId ).emit( 'event:card:like', card );
      client.emit('state:likes:count', userLikes );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('card:move')
  async handleMoveCard(
    @MessageBody() data: { boardId: string, fromColumn: string, toColumn: string, cardId: string, beforeCard: string },
    @ConnectedSocket() client: Socket
  ) {
    return this.cardEdits.run(data.boardId, async () => {
      const user = client.data.user;
      if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

      try {
        await this.permissionService.assertCan( user, data.boardId, 'card:move' );
        await this.cardsService.getCardById(data.boardId, data.cardId);
        await this.cardsService.assertColumnsOnBoard(data.boardId, [data.fromColumn, data.toColumn]);
        await this.assertFamilyUnlocked(data.boardId, [data.cardId]);
        if (client.connected === false || !client.data.user) throw new Error('AUTH_UNAUTHORIZED');
        const card = await this.cardsService.moveCard( data.fromColumn, data.toColumn, data.cardId );
        const affectedChildren = await this.cardsService.moveChildren( data.cardId, data.toColumn );
        const parent = (card.from_parent) ? await this.cardsService.getCardById( data.boardId, card.from_parent ) : null;
        const extraData = {
          fromColumn: data.fromColumn,
          fromParent: parent
        }
        this.server.to(data.boardId).emit( 'event:card:move', { card, affectedChildren, extraData } );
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
    return this.cardEdits.run(data.boardId, async () => {
      const user = client.data.user;
      if( !user ) throw new WsException('AUTH_UNAUTHORIZED');
      const sourceCard = await this.cardsService.getCardById( data.boardId, data.cardId );
      if( sourceCard.parent === data.toCard ) {
        this.server.to(data.boardId).emit( 'event:card:release', data.cardId );
        return { ok: true };
      }

      try {
        await this.permissionService.assertCan( user, data.boardId, 'card:move' );
        if (data.cardId === data.toCard) throw new Error('ACCESS_DENIED');
        const target = await this.cardsService.getCardById(data.boardId, data.toCard);
        if (target.parent) throw new Error('ACCESS_DENIED');
        await this.cardsService.assertColumnsOnBoard(data.boardId, [data.fromColumn, data.toColumn]);
        if (target.column !== data.toColumn || sourceCard.column !== data.fromColumn) throw new Error('ACCESS_DENIED');
        await this.assertFamilyUnlocked(data.boardId, [data.cardId, data.toCard]);
        if (client.connected === false || !client.data.user) throw new Error('AUTH_UNAUTHORIZED');
        const affectedChildren = await this.cardsService.regroupChildren( data.cardId, data.fromColumn, data.toColumn, data.toCard );
        const cardCheck = await this.cardsService.groupCard( data.cardId, data.fromColumn, data.toColumn, data.toCard );
        const fromParent = (cardCheck.old_parent) ? await this.cardsService.getCardById( data.boardId, cardCheck.old_parent ) : null;
        const toParent = (cardCheck.parent) ? await this.cardsService.getCardById( data.boardId, data.toCard ) : null;
        const card = await this.cardsService.getCardById( data.boardId, data.cardId );
        const extraData = {
          fromParent: fromParent,
          toParent: toParent
        }
        this.server.to(data.boardId).emit( 'event:card:group', { card, affectedChildren, extraData } );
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
    return this.cardEdits.run(data.boardId, async () => {
      const user = client.data.user;
      if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

      try {
        await this.permissionService.assertCan( user, data.boardId, 'card:move' );
        await this.cardsService.getCardById(data.boardId, data.cardId);
        await this.assertFamilyUnlocked(data.boardId, [data.cardId]);
        this.server.to(data.boardId).emit( 'event:card:grab', data.cardId );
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
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try{
      await this.permissionService.assertCan( user, data.boardId, 'card:move' );
      this.server.to(data.boardId).emit( 'event:card:release', data.cardId );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('comment:create')
  async addComment(
    @MessageBody() data: { boardId: string, cardId: string; text: string },
    @ConnectedSocket() client: Socket,
  ) {
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text) throw new WsException('COMMENT_EMPTY_TEXT');
    const card = await this.cardsService.getCardById( data.boardId, data.cardId );
    if( card.parent ) throw new WsException('COMMENT_CHILD_CARD');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'comment:create' );
      const comment = await this.commentsService.createComment( user, data.cardId, text );
      const card = await this.cardsService.getCardById( data.boardId, data.cardId );
      this.server.to(data.boardId).emit('event:comment:create', { card: card, comment: comment });
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('comment:delete')
  async handleDeleteCardComment(
    @MessageBody() data: { boardId: string, cardId: string, commentId: string },
    @ConnectedSocket() client: Socket,
  ) {
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.cardsService.getCardById(data.boardId, data.cardId);
      const commentCheck = await this.commentsService.getCommentById( data.cardId, data.commentId );
      await this.permissionService.assertCan( user, data.boardId, 'comment:delete', commentCheck );
      const comment = await this.commentsService.deleteComment( data.cardId, data.commentId );
      const card = await this.cardsService.getCardById( data.boardId, data.cardId );
      this.server.to(data.boardId).emit( 'event:comment:delete', { card: card, comment: comment } );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('timer:start')
  async startTimer(
    @MessageBody() { boardId, minutes },
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, boardId, 'board:manage:timer' );
      await this.timerRepo.start( boardId, minutes );
      const timer = await this.timerRepo.get( boardId );
      this.server.to(boardId).emit( 'state:timer', timer );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('timer:stop')
  async stopTimer(
    @MessageBody() { boardId },
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, boardId, 'board:manage:timer' );
      await this.timerRepo.stop( boardId );
      const timer = await this.timerRepo.get( boardId );
      this.server.to(boardId).emit( 'state:timer', timer );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('likes:limit')
  async handleLikesLimit(
    @MessageBody() data: { boardId: string, limit: number },
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try{
      await this.permissionService.assertCan( user, data.boardId, 'board:manage:likes' );
      const limit = await this.boardsRepo.setLikesLimit( data.boardId, data.limit );
      this.server.to(data.boardId).emit( 'state:likes:limit', limit );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('role:set')
  async handleUserToggleModerator(
    @MessageBody() data: { boardId: string, userId: string, role: string },
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'board:manage:role' );
      const actorRole = await this.boardsService.roleGet(data.boardId, user.sub);
      const userRole = await this.boardsService.roleGet(data.boardId, data.userId);
      const rank = { owner: 3, moderator: 2, participant: 1, readonly: 0 };
      if (!['moderator', 'participant', 'readonly'].includes(data.role)
        || user.sub === data.userId || !userRole || rank[userRole] >= rank[actorRole]
        || rank[data.role] >= rank[actorRole]) throw new WsException('ROLE_SET_MODERATOR_DENIED');
      const board = await this.boardsService.getBoardById( data.boardId );
      const role = await this.boardsService.roleSet( data.boardId, data.userId, data.role, board.board_type );
      this.cardEdits.invalidate(data.boardId, data.userId);
      this.server.to(data.boardId).emit( 'event:role:set', role );
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('phase:set')
  async handlePhaseSet(
    @MessageBody() data: { boardId: string, targetPhase: RetroPhase },
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'board:manage:phase' );
      const board = await this.boardsService.changePhase( data.boardId, data.targetPhase );
      if( board !== null)
        await this.notifyBoardPhase({ ...board, id: data.boardId });
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('icebreaker:renew')
  async handleIceBreakerRenew(
    @MessageBody() data: { boardId: string },
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'board:manage:icebreaker' );
      const icebreakers = await this.icebreakerService.regenerate(data.boardId);
      this.server.to(data.boardId).emit('event:icebreakers:renew', icebreakers);
      return { ok: true };
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  async notifyBoardDeleted(
    boardId: string
  ) {
    this.cardEdits.invalidate(boardId);
    this.server.to(boardId).emit('event:board:delete', { boardId });
  }

  async notifyBoardPhase(
    board: any
  ) {
    this.cardEdits.invalidate(board.id);
    this.server.to(board.id).emit( 'state:board:phase', board );
    this.server.to(board.id).emit( 'state:timer', board.timers ?? null );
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
