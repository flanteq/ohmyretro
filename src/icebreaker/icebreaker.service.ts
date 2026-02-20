import { Injectable } from '@nestjs/common';
import { I18nService } from '../i18n/i18n.service';

@Injectable()
export class IcebreakerService {
  private readonly boardIcebreakers = new Map<string, string[]>();

  constructor(
    private readonly i18n: I18nService
  ) {}
  async getOrCreate(boardId: string): Promise<string[]> {
    const existing = this.boardIcebreakers.get(boardId);
    if (existing) {
      return existing;
    }
    const keys = await this.pickTwoRandomKeys();
    this.boardIcebreakers.set(boardId, keys);
    return keys;
  }
  async regenerate(boardId: string): Promise<string[]> {
    const oldKeys = this.boardIcebreakers.get(boardId) ?? [];

    const keys = await this.pickTwoRandomKeys(oldKeys);

    this.boardIcebreakers.set(boardId, keys);
    return keys;
  }
  private async getAllIcebreakerKeys(): Promise<string[]> {
    const translations = await this.i18n.getTranslations('en');
    const ice = translations?.icebreakers;
    if (!ice || typeof ice !== 'object') {
      return [];
    }
    return Object.keys(ice).map(
      key => `icebreakers.${key}`,
    );
  }

  private async pickTwoRandomKeys(
    exclude: string[] = [],
  ): Promise<string[]> {
    const allKeys = await this.getAllIcebreakerKeys();
    const available = allKeys.filter(k => !exclude.includes(k));
    if (available.length < 2) {
      return this.shuffle(allKeys).slice(0, 2);
    }
    const shuffled = this.shuffle(available);
    return shuffled.slice(0, 2);
  }

  private shuffle<T>(array: T[]): T[] {
    const arr = [...array];

    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }

    return arr;
  }
  clear(boardId: string) {
    console.log("Icebraker clear");
    this.boardIcebreakers.delete(boardId);
  }
}
