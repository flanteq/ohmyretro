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
    const key = this.socketToUser.get(client.id);
    if (!key) return;

    const boardClient = this.boardClients.get(key);
    if (!boardClient) return;

    boardClient.sockets.delete(client.id);
    this.socketToUser.delete(client.id);

    if (boardClient.sockets.size > 0) return;

    boardClient.disconnectTimer = setTimeout(() => {
      client.to(boardClient.boardId).emit('event:client:left', {
        id: boardClient.id,
      });
      this.boardClients.delete(key);
      if( this.boardClients.size == 0 ) this.icebreakerService.clear(boardClient.boardId);
    }, 8000);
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

    if (boardClient.disconnectTimer) {
      clearTimeout(boardClient.disconnectTimer);
      boardClient.disconnectTimer = undefined;
    }

    this.socketToUser.set(client.id, key);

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
      users: boardUsers,
      icebreakers
    });
  }

  @SubscribeMessage('card:create')
  async handleNewCard(
    @MessageBody() data: { boardId: string, columnId: string, text: string },
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if (!user) throw new WsException('AUTH_UNAUTHORIZED');
    const text = data.text.trim();
    if (!text) throw new WsException('CARD_EMPTY_TEXT');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'card:create' );
      const card = await this.cardsService.createCard(user, data.columnId, text);
      this.server.to(data.boardId).emit( 'event:card:create', card );
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('card:delete')
  async handleDeleteCard(
    @MessageBody() data: { boardId: string, cardId: string },
    @ConnectedSocket() client: Socket,
  ) {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try{
      const cardCheck = await this.cardsService.getCardById( data.boardId, data.cardId );
      await this.permissionService.assertCan( user, data.boardId, 'card:delete', cardCheck );
      const card = await this.cardsService.deleteCard( data.boardId, data.cardId );
      const affectedChildren = await this.cardsService.ungroupChildren( data.boardId, data.cardId );
      const affectedParent = ( card.parent ) ? await this.cardsService.getCardById( data.boardId, cardCheck.parent ) : null;
      this.server.to(data.boardId).emit( 'event:card:delete', { card, affectedChildren, affectedParent } );
    } catch( error ){
      throw new WsException( error.message );
    }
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
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('card:move')
  async handleMoveCard(
    @MessageBody() data: { boardId: string, fromColumn: string, toColumn: string, cardId: string, beforeCard: string },
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'card:move' );
      const card = await this.cardsService.moveCard( data.fromColumn, data.toColumn, data.cardId );
      const affectedChildren = await this.cardsService.moveChildren( data.cardId, data.toColumn );
      const parent = (card.from_parent) ? await this.cardsService.getCardById( data.boardId, card.from_parent ) : null;
      const extraData = {
        fromColumn: data.fromColumn,
        fromParent: parent
      }
      this.server.to(data.boardId).emit( 'event:card:move', { card, affectedChildren, extraData } );
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('card:group')
  async handleGroupCard(
    @MessageBody() data: { boardId: string, fromColumn: string, toColumn: string, cardId: string, toCard: string },
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');
    const card = await this.cardsService.getCardById( data.boardId, data.cardId );
    if( card.parent === data.toCard ) {
      this.server.to(data.boardId).emit( 'event:card:release', data.cardId );
      return;
    }

    try {
      await this.permissionService.assertCan( user, data.boardId, 'card:move' );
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
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  @SubscribeMessage('card:grab')
  async handleGrabCard(
    @MessageBody() data: { boardId: string, cardId: string},
    @ConnectedSocket() client: Socket
  ) {
    const user = client.data.user;
    if( !user ) throw new WsException('AUTH_UNAUTHORIZED');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'card:move' );
      this.server.to(data.boardId).emit( 'event:card:grab', data.cardId );
    } catch( error ){
      throw new WsException( error.message );
    }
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
    const text = data.text.trim();
    if (!text) throw new WsException('COMMENT_EMPTY_TEXT');
    const card = await this.cardsService.getCardById( data.boardId, data.cardId );
    if( card.parent ) throw new WsException('COMMENT_CHILD_CARD');

    try {
      await this.permissionService.assertCan( user, data.boardId, 'comment:create' );
      const comment = await this.commentsService.createComment( user, data.cardId, text );
      const card = await this.cardsService.getCardById( data.boardId, data.cardId );
      this.server.to(data.boardId).emit('event:comment:create', { card: card, comment: comment });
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
      const commentCheck = await this.commentsService.getCommentById( data.cardId, data.commentId );
      await this.permissionService.assertCan( user, data.boardId, 'comment:delete', commentCheck );
      const comment = await this.commentsService.deleteComment( data.cardId, data.commentId );
      const card = await this.cardsService.getCardById( data.boardId, data.cardId );
      this.server.to(data.boardId).emit( 'event:comment:delete', { card: card, comment: comment } );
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
      const userRole = await this.boardsService.roleGet( data.boardId, data.userId );
      if( userRole == "moderator" && data.role == "moderator ") throw new WsException('ROLE_SET_MODERATOR_DENIED');
      const board = await this.boardsService.getBoardById( data.boardId );
      const role = await this.boardsService.roleSet( data.boardId, data.userId, data.role, board.board_type );
      this.server.to(data.boardId).emit( 'event:role:set', role );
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
        this.server.to(data.boardId).emit( 'state:board:phase', board );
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
    } catch( error ){
      throw new WsException( error.message );
    }
  }

  async notifyBoardDeleted(
    boardId: string
  ) {
    this.server.to(boardId).emit('event:board:delete', { boardId });
  }

  async notifyBoardPhase(
    board: any
  ) {
    this.server.to(board.id).emit( 'state:board:phase', board );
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
