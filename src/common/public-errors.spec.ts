import { createRequire } from 'node:module';
import { HttpException } from '@nestjs/common';
import { commandError, errorStatus } from '../boards/board-command.types';
import { ExportBusyError } from '../boards/export/export.service';
import { SecurityExceptionFilter } from '../auth/security-exception.filter';
import { stub } from '../../test/test-types';
import type { ArgumentsHost } from '@nestjs/common';
import type { Response } from 'express';

describe('R5 safe errors and diagnostic correlation', () => {
  it.each([1000, 1501, 60000])(
    'publishes export busy retry timing %d through the HTTP filter',
    (retryAfterMs) => {
      const json = jest.fn();
      const status = jest.fn().mockReturnValue({ json });
      const setHeader = jest.fn();
      new SecurityExceptionFilter().catch(
        new ExportBusyError(retryAfterMs),
        stub<ArgumentsHost>({
          getType: () => 'http',
          switchToHttp: () => ({
            getResponse: () => stub<Response>({ status, setHeader }),
            getRequest: () => ({ originalUrl: '/api/boards/report/export' }),
          }),
        }),
      );
      expect(status).toHaveBeenCalledWith(429);
      expect(setHeader).toHaveBeenCalledWith(
        'Retry-After',
        Math.ceil(retryAfterMs / 1000),
      );
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'EXPORT_BUSY', retryAfterMs }),
      );
    },
  );
  it.each([
    ['EXPORT_FORBIDDEN', 403],
    ['EXPORT_NOT_CLOSED', 409],
    ['EXPORT_STATE_CHANGED', 409],
    ['EXPORT_TOO_LARGE', 413],
    ['EXPORT_BUSY', 429],
    ['EXPORT_TIMEOUT', 503],
    ['EXPORT_UNAVAILABLE', 503],
  ])(
    'publishes export error %s with its stable HTTP status',
    (code, status) => {
      expect(commandError(new Error(code)).code).toBe(code);
      expect(errorStatus(code)).toBe(status);
    },
  );
  it('keeps correlation through HTTP and excludes sensitive failure details from response and diagnostic', () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const failure = commandError(
      Object.assign(new TypeError('PRIVATE_SQL_PASSWORD_TEXT'), {
        code: 'XX000',
        detail: 'PRIVATE_SQL_PASSWORD_TEXT',
      }),
    );
    expect(errorStatus(failure.code)).toBe(500);
    const json = jest.fn(),
      status = jest.fn().mockReturnValue({ json });
    new SecurityExceptionFilter().catch(
      new HttpException(failure, 500),
      stub<ArgumentsHost>({
        getType: () => 'http',
        switchToHttp: () => ({
          getResponse: () => stub<Response>({ status }),
          getRequest: () => ({ originalUrl: '/api/boards' }),
        }),
      }),
    );
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        correlationId: failure.correlationId,
        code: 'SERVER_ERROR',
      }),
    );
    expect(JSON.stringify(log.mock.calls)).toContain(failure.correlationId);
    expect(JSON.stringify(log.mock.calls)).toContain('TypeError');
    expect(
      JSON.stringify(log.mock.calls) + JSON.stringify(json.mock.calls),
    ).not.toContain('PRIVATE_SQL_PASSWORD_TEXT');
    log.mockRestore();
  });
  it('does not echo arbitrary command correlation or collapse unknown commit/auth availability', () => {
    expect(
      commandError(new Error('ACCESS_DENIED'), { text: 'secret' } as never)
        .commandId,
    ).toBeUndefined();
    const unknown = commandError({ commitUnknown: true, message: 'private' });
    expect(unknown).toMatchObject({
      status: 'unknown',
      retryable: true,
      code: 'COMMIT_UNKNOWN',
    });
    expect(errorStatus(unknown.code)).toBe(503);
    expect(errorStatus('AUTH_UNAVAILABLE')).toBe(503);
    expect(errorStatus('USERNAME_EMPTY')).toBe(400);
  });
  it('accepts only parser HttpError classes and exact parser status/type pairs', () => {
    const parserRequire = createRequire(
      createRequire(require.resolve('express')).resolve('body-parser'),
    );
    const createError = parserRequire('http-errors') as (
      status: number,
      message: string,
      properties: Record<string, unknown>,
    ) => Error;
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const cases: [unknown, number, string][] = [
        [
          createError(413, 'PRIVATE_BODY', { type: 'entity.too.large' }),
          413,
          'HTTP_413',
        ],
        [
          createError(415, 'PRIVATE_ENCODING', {
            type: 'encoding.unsupported',
          }),
          415,
          'HTTP_415',
        ],
        [
          createError(400, 'PRIVATE_SIZE', { type: 'request.size.invalid' }),
          400,
          'HTTP_400',
        ],
        [
          Object.assign(new Error('PRIVATE_UNKNOWN'), {
            status: 413,
            statusCode: 413,
            type: 'entity.too.large',
          }),
          500,
          'SERVER_ERROR',
        ],
        [
          createError(413, 'PRIVATE_MISMATCH', {
            type: 'request.size.invalid',
          }),
          500,
          'SERVER_ERROR',
        ],
      ];
      for (const [error, expectedStatus, code] of cases) {
        const json = jest.fn(),
          status = jest.fn().mockReturnValue({ json });
        new SecurityExceptionFilter().catch(
          error,
          stub<ArgumentsHost>({
            getType: () => 'http',
            switchToHttp: () => ({
              getResponse: () => stub<Response>({ status }),
              getRequest: () => ({ originalUrl: '/api/auth/guest' }),
            }),
          }),
        );
        expect(status).toHaveBeenCalledWith(expectedStatus);
        expect(json).toHaveBeenCalledWith(
          expect.objectContaining({
            code,
            message: code,
            correlationId: expect.any(String) as unknown,
          }),
        );
        expect(JSON.stringify(json.mock.calls)).not.toContain('PRIVATE_');
      }
      expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_');
    } finally {
      log.mockRestore();
    }
  });
  it('recognizes native decoder400 only inside the unfinished compressed parser boundary', () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const native = (extra: Record<string, unknown> = {}) =>
      Object.assign(new Error('PRIVATE_DECODER'), {
        status: 400,
        statusCode: 400,
        expose: true,
        code: 'Z_DATA_ERROR',
        errno: -3,
        ...extra,
      });
    const request = {
      originalUrl: '/api/auth/guest',
      headers: {
        'content-encoding': 'gzip',
        'content-type': 'application/json',
      },
      body: undefined,
      readableEnded: true,
      complete: true,
    };
    const cases: [unknown, unknown, number][] = [
      [native(), request, 400],
      [native({ code: 'Z_BUF_ERROR', errno: -5 }), request, 400],
      [
        native({ code: 'Z_NEED_DICT', errno: 2 }),
        {
          ...request,
          headers: { ...request.headers, 'content-encoding': 'deflate' },
        },
        400,
      ],
      [
        native({ code: 'Z_NEED_DICT', errno: -3 }),
        {
          ...request,
          headers: { ...request.headers, 'content-encoding': 'deflate' },
        },
        500,
      ],
      [native({ code: 'Z_NEED_DICT', errno: 2 }), request, 500],
      [
        native({ code: 'ERR__ERROR_FORMAT_PADDING_2', errno: -15 }),
        {
          ...request,
          headers: { ...request.headers, 'content-encoding': 'br' },
        },
        400,
      ],
      [native({ errno: -99 }), request, 500],
      [native({ type: 'entity.parse.failed' }), request, 500],
      [native({ status: 413, statusCode: 413 }), request, 500],
      [native({ code: 'UNKNOWN' }), request, 500],
      [native({ expose: false }), request, 500],
      [native(), { ...request, body: {} }, 500],
      [native(), { ...request, headers: {} }, 500],
      [native(), { ...request, complete: false }, 500],
      [
        Object.assign(new Error('PRIVATE_UNKNOWN'), {
          status: 400,
          statusCode: 400,
          type: 'entity.parse.failed',
        }),
        request,
        500,
      ],
    ];
    try {
      for (const [error, req, expected] of cases) {
        const json = jest.fn(),
          status = jest.fn().mockReturnValue({ json });
        new SecurityExceptionFilter().catch(
          error,
          stub<ArgumentsHost>({
            getType: () => 'http',
            switchToHttp: () => ({
              getResponse: () => stub<Response>({ status }),
              getRequest: () => req,
            }),
          }),
        );
        expect(status).toHaveBeenCalledWith(expected);
        expect(json).toHaveBeenCalledWith(
          expect.objectContaining({
            code: expected === 400 ? 'HTTP_400' : 'SERVER_ERROR',
          }),
        );
        expect(JSON.stringify(json.mock.calls)).not.toContain('PRIVATE_');
      }
    } finally {
      log.mockRestore();
    }
  });
});
