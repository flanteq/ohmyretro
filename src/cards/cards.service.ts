import { PoolClient } from 'pg';

import { Injectable } from '@nestjs/common';
import { AuthUser } from 'src/auth/auth.context';
import { CardsRepository } from './cards.repository';

@Injectable()
export class CardsService {
  constructor(private cardsRepo: CardsRepository) {}

  async assertColumnsOnBoard(
    boardId: string,
    columnIds: string[],
    client?: PoolClient,
  ) {
    return this.cardsRepo.assertColumnsOnBoard(boardId, columnIds, client);
  }

  async editCard(
    boardId: string,
    cardId: string,
    text: string,
    client?: PoolClient,
  ) {
    return this.cardsRepo.editCard(boardId, cardId, text, client);
  }

  async getCardFamilyIds(boardId: string, cardId: string, client?: PoolClient) {
    return this.cardsRepo.getCardFamilyIds(boardId, cardId, client);
  }

  async createCard(
    user: AuthUser,
    columnId: string,
    text: string,
    client?: PoolClient,
  ) {
    const result = await this.cardsRepo.createCard(
      user,
      columnId,
      text,
      client,
    );
    return {
      id: result.id,
      text: result.text,
      column: result.column_id,
      author: result.author_id,
      created: result.created_at,
      likes: [],
      comments: 0,
      children: 0,
      parent: null,
    };
  }

  async deleteCard(boardId: string, cardId: string, client?: PoolClient) {
    const card = await this.cardsRepo.getCardById(boardId, cardId, client);
    if (!card) throw new Error('CARD_NOT_FOUND');

    const result = await this.cardsRepo.deleteCard(boardId, cardId, client);
    return {
      id: result.id,
      column: result.column_id,
      parent: result.parent_id,
    };
  }

  async ungroupChildren(boardId: string, cardId: string, client?: PoolClient) {
    const result = await this.cardsRepo.ungroupChildren(
      boardId,
      cardId,
      client,
    );
    return result.map((row) => ({
      id: row.id,
      column: row.column_id,
      parent: row.parent_id,
    }));
  }

  async regroupChildren(
    fromParent: string,
    fromColumn: string,
    toColumn: string,
    toParent: string,
    client?: PoolClient,
  ) {
    const result = await this.cardsRepo.regroupChildren(
      fromParent,
      fromColumn,
      toColumn,
      toParent,
      client,
    );
    return result.map((row) => ({
      id: row.id,
      text: row.text,
      column: row.column_id,
      author: row.author_id,
      created: row.created_at,
      likes: row.likes,
      comments: row.comments_count,
      children: row.children,
      parent: row.parent_id,
      old_parent: row.old_parent,
    }));
  }

  async getCardById(boardId: string, cardId: string, client?: PoolClient) {
    const result = await this.cardsRepo.getCardById(boardId, cardId, client);
    if (!result) throw new Error('CARD_NOT_FOUND');
    return {
      id: result.id,
      text: result.text,
      column: result.column_id,
      author: result.author_id,
      created: result.created_at,
      likes: result.likes,
      comments: result.comments_count,
      children: result.children_count,
      parent: result.parent_id,
    };
  }

  async getCardsByBoard(boardId: string, client?: PoolClient) {
    const result = await this.cardsRepo.getCardsByBoard(boardId, client);

    if (!result) return [];
    return result.map((row) => ({
      id: row.id,
      text: row.text,
      column: row.column_id,
      author: row.author_id,
      created: row.created_at,
      likes: row.likes,
      comments: row.comments_count,
      children: row.children_count,
      parent: row.parent_id,
    }));
  }

  async consolidateFamilyLikes(
    boardId: string,
    rootId: string,
    client: PoolClient,
  ) {
    await this.cardsRepo.consolidateFamilyLikes(boardId, rootId, client);
    return (await this.cardsRepo.getFamilyCards(boardId, rootId, client)).map(
      (row) => ({
        id: row.id,
        text: row.text,
        column: row.column_id,
        author: row.author_id,
        created: row.created_at,
        likes: row.likes,
        comments: row.comments_count,
        children: row.children_count,
        parent: row.parent_id,
      }),
    );
  }

  async setLike(
    user: AuthUser,
    cardId: string,
    liked: boolean,
    client?: PoolClient,
  ) {
    const result = await this.cardsRepo.setLike(user, cardId, liked, client);
    return { id: result.id, column: result.column_id, likes: result.likes };
  }

  async toggleLike(user: AuthUser, cardId: string, client?: PoolClient) {
    const result = await this.cardsRepo.toggleLike(user, cardId, client);
    return {
      id: result.id,
      column: result.column_id,
      likes: result.likes,
    };
  }

  async moveCard(
    fromColumn: string,
    toColumn: string,
    cardId: string,
    client?: PoolClient,
  ) {
    const result = await this.cardsRepo.moveCard(
      fromColumn,
      toColumn,
      cardId,
      client,
    );
    return {
      id: result.id,
      column: result.column_id,
      parent: result.parent_id,
      from_parent: result.old_parent,
    };
  }

  async moveChildren(cardId: string, toColumn: string, client?: PoolClient) {
    const result = await this.cardsRepo.moveChildren(cardId, toColumn, client);
    return result.map((row) => ({
      id: row.id,
      column: row.column_id,
      parent: row.parent_id,
    }));
  }

  async groupCard(
    cardId: string,
    fromColumn: string,
    toColumn: string,
    toCard: string,
    client?: PoolClient,
  ) {
    const result = await this.cardsRepo.groupCard(
      cardId,
      fromColumn,
      toColumn,
      toCard,
      client,
    );
    return {
      id: result.id,
      text: result.text,
      column: result.column_id,
      author: result.author_id,
      created: result.created_at,
      likes: result.likes,
      comments: result.comments_count,
      children: result.children,
      parent: result.parent_id,
      old_parent: result.old_parent,
    };
  }
}
