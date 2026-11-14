import * as fs from 'fs';
import * as path from 'path';
import { Injectable } from '@nestjs/common';

export type LanguageMeta = {
  code: string;
  name: string;
  flag: string;
};

export interface TranslationTree {
  [key: string]: string | TranslationTree;
}

@Injectable()
export class I18nService {
  private translations = new Map<string, TranslationTree>();
  private baseLanguage = 'en';

  private languages: LanguageMeta[] = [
    { code: 'en', name: 'English', flag: '🇬🇧' },
    { code: 'ru', name: 'Русский', flag: '🇷🇺' },
  ];

  constructor() {
    const dir = path.join(process.cwd(), 'src/i18n/lang');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));

    // Loading base lang pack
    const baseFile = files.find(
      (f) => path.basename(f, '.json') === this.baseLanguage,
    );

    if (!baseFile) {
      throw new Error(`Base language "${this.baseLanguage}" not found`);
    }

    const baseTranslations = JSON.parse(
      fs.readFileSync(path.join(dir, baseFile), 'utf8'),
    ) as TranslationTree;

    this.translations.set(this.baseLanguage, baseTranslations);

    // Loading another lang pack with deep merge
    for (const file of files) {
      const lang = path.basename(file, '.json');
      if (lang === this.baseLanguage) continue;
      const content = JSON.parse(
        fs.readFileSync(path.join(dir, file), 'utf8'),
      ) as TranslationTree;
      const merged = this.deepMerge(structuredClone(baseTranslations), content);
      this.translations.set(lang, merged);
    }
  }

  getLanguages(): LanguageMeta[] {
    return this.languages;
  }

  getTranslations(lang: string): TranslationTree {
    return (
      this.translations.get(lang) || this.translations.get(this.baseLanguage)!
    );
  }

  // For future improvements
  translate(lang: string, key: string): string | TranslationTree {
    const dict = this.getTranslations(lang);
    const result = key
      .split('.')
      .reduce<
        string | TranslationTree | undefined
      >((obj, part) => (typeof obj === 'object' ? obj?.[part] : undefined), dict);
    return result ?? key;
  }

  // Deep merge withfallback to base
  private deepMerge(
    base: TranslationTree,
    override: TranslationTree,
  ): TranslationTree {
    for (const key in override) {
      if (
        override[key] &&
        typeof override[key] === 'object' &&
        !Array.isArray(override[key])
      ) {
        if (!base[key]) {
          base[key] = {};
        }
        base[key] = this.deepMerge(base[key] as TranslationTree, override[key]);
      } else {
        base[key] = override[key];
      }
    }
    return base;
  }
}
