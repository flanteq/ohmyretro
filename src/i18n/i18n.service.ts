import * as fs from 'fs';
import * as path from 'path';
import { Injectable } from '@nestjs/common';

export interface TranslationTree {
  [key: string]: string | TranslationTree;
}

@Injectable()
export class I18nService {
  private translations = new Map<string, TranslationTree>();
  private baseLanguage = 'en';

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

  getTranslations(lang: string): TranslationTree {
    return (
      this.translations.get(lang) || this.translations.get(this.baseLanguage)!
    );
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
