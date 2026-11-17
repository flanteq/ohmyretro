import { static as serveStatic, type RequestHandler } from 'express';
import { avatarStore } from './avatar.util';

// Retained legacy originals are recovery sources, not public current assets.
export function avatarAssets(
  directory = avatarStore.directory,
): RequestHandler[] {
  return [
    (req, res, next) => {
      if (
        !/^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{64}\.png$/i.test(
          req.path,
        )
      ) {
        res.status(404).end();
        return;
      }
      next();
    },
    serveStatic(directory),
  ];
}
