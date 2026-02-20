import * as fs from 'fs';
import * as path from 'path';
import { Injectable } from '@nestjs/common';

export type LanguageMeta = {
  code: string;
  name: string;
  flag: string; // emoji или код
};

@Injectable()
export class I18nService {
  private translations = new Map<string, Record<string, string>>();

  private languages: LanguageMeta[] = [
    { code: 'en', name: 'English', flag: '🇬🇧' },
    { code: 'ru', name: 'Русский', flag: '🇷🇺' }
  ];

  constructor() {
    const dir = path.join(process.cwd(), 'src/i18n/lang');

    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;

      const lang = path.basename(file, '.json');
      const content = JSON.parse(
        fs.readFileSync(path.join(dir, file), 'utf8')
      );

      this.translations.set(lang, content);
    }
  }

  getLanguages(): LanguageMeta[] {
    return this.languages;
  }

  getTranslations(lang: string) {
    return this.translations.get(lang) || this.translations.get('en')!;
  }
}
