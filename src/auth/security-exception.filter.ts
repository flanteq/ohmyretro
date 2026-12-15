import { constants as zlibConstants } from 'node:zlib';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Inject,
  Optional,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { RateLimitError } from './rate-limiter';
import {
  commandError,
  errorStatus,
  isPublicErrorCode,
} from '../boards/board-command.types';
import { UUID } from '../boards/board-command.types';
import { InputError } from '../common/runtime-validation';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { logicalPath } from '../config/app-path';
import { AiSummaryError } from '../ai-summary/errors';

// Resolve the same constructor used by Express's installed parser, rather than
// trusting status/type properties attached to an arbitrary application Error.
const parserRequire = createRequire(
  createRequire(require.resolve('express')).resolve('body-parser'),
);
const { HttpError: ParserHttpError, isHttpError } = parserRequire(
  'http-errors',
) as {
  HttpError: typeof Error;
  isHttpError: (value: unknown) => boolean;
};
const PARSER_STATUSES = new Map([
  ['entity.too.large', 413],
  ['parameters.too.many', 413],
  ['encoding.unsupported', 415],
  ['charset.unsupported', 415],
  ['request.aborted', 400],
  ['request.size.invalid', 400],
  ['querystring.parse.rangeError', 400],
]);
const BROTLI_FORMAT_CODES = new Map<string, number>();
for (const [name, errno] of Object.entries(zlibConstants)) {
  if (
    name.startsWith('BROTLI_DECODER_ERROR_FORMAT_') &&
    typeof errno === 'number' &&
    errno < 0
  )
    BROTLI_FORMAT_CODES.set(
      name.replace('BROTLI_DECODER_ERROR_', 'ERR__ERROR_'),
      errno,
    );
}
function decoderBadRequest(error: unknown, req: Request): boolean {
  if (!(error instanceof Error) || !isHttpError(error)) return false;
  const candidate = error as Error & {
    status?: unknown;
    statusCode?: unknown;
    expose?: unknown;
    type?: unknown;
    code?: unknown;
    errno?: unknown;
  };
  if (
    candidate.status !== 400 ||
    candidate.statusCode !== 400 ||
    candidate.expose !== true ||
    candidate.type !== undefined ||
    req.body !== undefined ||
    !req.readableEnded ||
    !req.complete
  )
    return false;
  const encoding = req.headers['content-encoding'];
  const contentType = req.headers['content-type'];
  if (
    typeof encoding !== 'string' ||
    !['gzip', 'deflate', 'br'].includes(encoding.toLowerCase()) ||
    typeof contentType !== 'string' ||
    !['application/json', 'application/x-www-form-urlencoded'].includes(
      contentType.split(';')[0].trim().toLowerCase(),
    )
  )
    return false;
  if (
    candidate.code === 'Z_BUF_ERROR' &&
    candidate.errno === zlibConstants.Z_BUF_ERROR
  )
    return true;
  if (
    encoding.toLowerCase() === 'deflate' &&
    candidate.code === 'Z_NEED_DICT' &&
    candidate.errno === zlibConstants.Z_NEED_DICT
  )
    return true;
  if (encoding.toLowerCase() !== 'br')
    return (
      candidate.code === 'Z_DATA_ERROR' &&
      candidate.errno === zlibConstants.Z_DATA_ERROR
    );
  return (
    typeof candidate.code === 'string' &&
    BROTLI_FORMAT_CODES.has(candidate.code) &&
    candidate.errno === BROTLI_FORMAT_CODES.get(candidate.code)
  );
}
function parserStatus(error: unknown, req: Request): number | undefined {
  // body-parser annotates native decoder Errors without changing their prototype.
  // Their status alone is never sufficient to classify an application failure.
  if (decoderBadRequest(error, req)) return 400;
  if (!(error instanceof ParserHttpError)) return undefined;
  const candidate = error as Error & {
    type?: unknown;
    status?: unknown;
    statusCode?: unknown;
  };
  if (typeof candidate.type !== 'string') return undefined;
  const status = PARSER_STATUSES.get(candidate.type);
  return status !== undefined &&
    candidate.status === status &&
    candidate.statusCode === status
    ? status
    : undefined;
}

@Catch()
export class SecurityExceptionFilter implements ExceptionFilter {
  constructor(
    @Optional() @Inject(APP_CONFIG) private readonly config?: AppConfig,
  ) {}
  catch(error: unknown, host: ArgumentsHost) {
    if (host.getType() !== 'http') return;
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;
    const req = host.switchToHttp().getRequest<Request>();
    const original =
      error instanceof HttpException ? error.getResponse() : undefined;
    const body =
      typeof original === 'object' && original
        ? (original as Record<string, unknown>)
        : {};
    if (body.status === 'not_ready') {
      res.status(503).json({ status: 'not_ready' });
      return;
    }
    const raw =
      typeof body.message === 'string'
        ? body.message
        : typeof original === 'string'
          ? original
          : '';
    const ownEnvelope =
      body.ok === false &&
      isPublicErrorCode(raw) &&
      typeof body.correlationId === 'string' &&
      UUID.test(body.correlationId);
    const parsedStatus = parserStatus(error, req);
    const failure = parsedStatus
      ? { code: `HTTP_${parsedStatus}`, correlationId: randomUUID() }
      : ownEnvelope
        ? { code: raw, correlationId: body.correlationId as string }
        : commandError(error instanceof HttpException ? new Error(raw) : error);
    const known = failure.code !== 'SERVER_ERROR';
    const status =
      parsedStatus ??
      (error instanceof HttpException && !known
        ? error.getStatus()
        : errorStatus(failure.code));
    const code =
      logicalPath(
        this.config?.app.basePath ?? '',
        req.originalUrl,
      )?.toLowerCase() === '/api/users/avatar' && status === 413
        ? 'AVATAR_TOO_LARGE'
        : !known && error instanceof HttpException && status < 500
          ? `HTTP_${status}`
          : failure.code;
    const isCommand = ownEnvelope;
    const retryAfterMs =
      error instanceof RateLimitError
        ? error.retryAfterMs
        : typeof body.retryAfterMs === 'number' &&
            Number.isFinite(body.retryAfterMs)
          ? body.retryAfterMs
          : undefined;
    if (retryAfterMs !== undefined)
      res.setHeader('Retry-After', Math.ceil(retryAfterMs / 1000));
    // Domain details are accepted only from our own typed error, never arbitrary exceptions.
    const details =
      error instanceof AiSummaryError
        ? safeAiDetails(error.details)
        : error instanceof InputError
          ? error.details
          : body.details instanceof Object && isCommand
            ? raw === 'AI_DAILY_QUOTA_EXCEEDED'
              ? safeAiDetails(body.details)
              : safeIssues(body.details)
            : undefined;
    res.status(status).json({
      ...(isCommand
        ? {
            ok: false,
            status: body.status === 'unknown' ? 'unknown' : 'rejected',
            retryable: body.status === 'unknown',
            serverTime: Number.isSafeInteger(body.serverTime)
              ? body.serverTime
              : Date.now(),
            ...(typeof body.commandId === 'string' &&
            body.commandId.length <= 64
              ? { commandId: body.commandId }
              : {}),
          }
        : {}),
      code,
      message: code,
      correlationId: failure.correlationId,
      ...(details ? { details } : {}),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });
  }
}
function safeAiDetails(value: unknown) {
  if (!value || typeof value !== 'object') return undefined;
  const data = value as Record<string, unknown>;
  if (
    typeof data.nextAvailableAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(data.nextAvailableAt) ||
    typeof data.timeZone !== 'string' ||
    data.timeZone.length > 100 ||
    !/^[A-Za-z0-9_+./-]+$/.test(data.timeZone)
  )
    return undefined;
  return { nextAvailableAt: data.nextAvailableAt, timeZone: data.timeZone };
}
function safeIssues(value: unknown) {
  const fields = new Set([
    'body',
    'q',
    'createdFrom',
    'createdTo',
    'phase',
    'name',
    'series',
    'seriesId',
    'seriesName',
    'expectedContinuationVersion',
    'board.name',
    'board.columns',
    'columns.name',
    'columns.color',
    'access.mode',
    'boardId',
    'joinRequestId',
    'requestId',
    'subscriptionId',
    'known.epoch',
    'known.revision',
    'cardId',
    'commentId',
    'columnId',
    'fromColumn',
    'toColumn',
    'toCard',
    'userId',
    'editId',
    'board_name',
    'columns',
    'column_names',
    'column_colors',
    'password',
    'username',
    'text',
    'minutes',
    'limit',
    'liked',
    'role',
    'targetPhase',
    'ownerPage',
    'participantPage',
  ]);
  const codes = new Set([
    'REQUIRED',
    'INVALID_TYPE',
    'INVALID_UUID',
    'OUT_OF_RANGE',
    'TEXT_TOO_LONG',
    'INVALID_VALUE',
    'INVALID_DATE',
    'INVALID_RANGE',
    'UNKNOWN_FIELD',
  ]);
  const issues = (value as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return undefined;
  return {
    issues: (issues as unknown[])
      .slice(0, 8)
      .filter(
        (x): x is { field: string; code: string; max?: number } =>
          !!x &&
          typeof x === 'object' &&
          fields.has((x as { field: string }).field) &&
          codes.has((x as { code: string }).code),
      )
      .map((x) => ({
        field: x.field,
        code: x.code,
        ...(Number.isSafeInteger(x.max) ? { max: x.max } : {}),
      })),
  };
}
