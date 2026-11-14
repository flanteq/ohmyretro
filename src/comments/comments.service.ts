import { PoolClient } from 'pg';
import { CommentsRepository } from './comments.repository';
import { Injectable } from '@nestjs/common';
import { AuthUser } from '../auth/auth.context';

@Injectable()
export class CommentsService {
  constructor(private commentsRepo: CommentsRepository) {}

  async createComment(
    user: AuthUser,
    cardId: string,
    text: string,
    client?: PoolClient,
  ) {
    const result = await this.commentsRepo.createComment(
      user,
      cardId,
      text,
      client,
    );
    return {
      id: result.id,
      text: result.text,
      card: result.card_id,
      author: user.sub,
      created: result.created_at,
    };
  }

  async deleteComment(cardId: string, commentId: string, client?: PoolClient) {
    const comment = await this.commentsRepo.getCommentById(
      cardId,
      commentId,
      client,
    );
    if (!comment) throw new Error('COMMENT_NOT_FOUND');

    const result = await this.commentsRepo.deleteComment(
      cardId,
      commentId,
      client,
    );
    return {
      id: result.id,
    };
  }

  async getCommentById(cardId: string, commentId: string, client?: PoolClient) {
    const result = await this.commentsRepo.getCommentById(
      cardId,
      commentId,
      client,
    );
    if (!result) throw new Error('COMMENT_NOT_FOUND');
    return {
      id: result.id,
      text: result.text,
      card: result.card_id,
      author: result.author_id,
      created: result.created_at,
    };
  }

  async getCommentsByBoard(boardId: string, client?: PoolClient) {
    const result = await this.commentsRepo.getCommentsByBoard(boardId, client);
    if (!result) return [];
    return result.map((row) => ({
      id: row.id,
      text: row.text,
      card: row.card_id,
      author: row.author_id,
      created: row.created_at,
    }));
  }
}
