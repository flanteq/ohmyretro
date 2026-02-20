import { Request, Response, NextFunction } from 'express';
import { I18nService } from './i18n.service';

export function i18nMiddleware(i18n: I18nService) {
  return (req: Request, res: Response, next: NextFunction) => {
    const lang = req.cookies?.lang || 'en';

    const translations = i18n.getTranslations(lang);

    res.locals.lang = lang;
    res.locals.languages = i18n.getLanguages();
    res.locals.t = translations;
    res.locals.translationsJson = JSON.stringify(translations);

    next();
  };
}
