import { HttpException, type ArgumentsHost } from '@nestjs/common';
import type { Response } from 'express';
import { stub } from '../../test/test-types';
import { SecurityExceptionFilter } from '../auth/security-exception.filter';
import { commandError, errorStatus } from './board-command.types';
import { InputError } from '../common/runtime-validation';
describe('R8 safe error contract', () => {
  it.each([
    ['SERIES_GUEST_FORBIDDEN', 403],
    ['SERIES_CONTINUE_FORBIDDEN', 403],
    ['SERIES_PARENT_NOT_CLOSED', 409],
    ['SERIES_CONTINUATION_STALE', 409],
    ['SERIES_CONTINUATION_CONFLICT', 409],
  ])('publishes %s at %s', (code, status) => {
    expect(commandError(new Error(code)).code).toBe(code);
    expect(errorStatus(code)).toBe(status);
  });
  it('passes only safe search/series issue metadata through the command filter', () => {
    const json = jest.fn<void, [unknown]>(),
      status = jest.fn().mockReturnValue({ json });
    const failure = commandError(
      new InputError('VALIDATION_ERROR', 'createdFrom', 'INVALID_DATE'),
    );
    new SecurityExceptionFilter().catch(
      new HttpException(
        {
          ...failure,
          existingBoard: { id: 'private', url: 'private' },
          details: {
            issues: [
              {
                field: 'createdFrom',
                code: 'INVALID_DATE',
                value: 'PRIVATE_SEARCH',
              },
              { field: 'seriesName', code: 'TEXT_TOO_LONG', max: 150 },
              { field: 'PRIVATE_FIELD', code: 'INVALID_VALUE' },
            ],
          },
        },
        400,
      ),
      stub<ArgumentsHost>({
        getType: () => 'http',
        switchToHttp: () => ({
          getResponse: () => stub<Response>({ status }),
          getRequest: () => ({ originalUrl: '/api/boards/my' }),
        }),
      }),
    );
    const wire = json.mock.calls[0][0] as {
      details: { issues: { field: string; code: string; max?: number }[] };
    };
    expect(wire.details.issues).toEqual([
      { field: 'createdFrom', code: 'INVALID_DATE' },
      { field: 'seriesName', code: 'TEXT_TOO_LONG', max: 150 },
    ]);
    expect(JSON.stringify(wire)).not.toContain('PRIVATE');
    expect(wire).not.toHaveProperty('existingBoard');
  });
});
