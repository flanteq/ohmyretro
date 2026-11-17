import { describe, expect, it } from 'vitest';
import {
  INPUT_LIMITS,
  isIntegerInRange,
  utf8Bytes,
  validateText,
  validateBoardPassword,
  validateLdapPassword,
} from '../src/lib/input-validation';

describe('R5 form boundaries', () => {
  it('accepts integer endpoints, including explicit unlimited, without coercion', () => {
    expect(isIntegerInRange(1, 1, INPUT_LIMITS.timerMinutes)).toBe(true);
    expect(isIntegerInRange(240, 1, INPUT_LIMITS.timerMinutes)).toBe(true);
    expect(isIntegerInRange(0, 0, INPUT_LIMITS.likes)).toBe(true);
    expect(isIntegerInRange(1000, 0, INPUT_LIMITS.likes)).toBe(true);
    for (const value of [
      '',
      '1',
      null,
      undefined,
      NaN,
      Infinity,
      1.5,
      -1,
      1001,
    ])
      expect(isIntegerInRange(value, 0, INPUT_LIMITS.likes)).toBe(false);
  });
  it('counts names after trim and raw text in UTF-16 without truncating drafts', () => {
    const name = { field: 'username', max: 80, name: true };
    expect(validateText(`  ${'я'.repeat(80)}  `, name)).toBeNull();
    expect(validateText('я'.repeat(81), name).details.issues[0].max).toBe(80);
    const text = { field: 'text', max: 8000 };
    expect(validateText('🙂'.repeat(4000), text)).toBeNull();
    expect(validateText(`${'🙂'.repeat(4000)} `, text).code).toBe(
      'VALIDATION_ERROR',
    );
    expect(validateText(' \n ', text).details.issues[0].code).toBe('REQUIRED');
    expect(validateText(' '.repeat(8001), text).details.issues[0].code).toBe(
      'TEXT_TOO_LONG',
    );
    expect(validateText('a\0b', text).details.issues[0].code).toBe(
      'INVALID_VALUE',
    );
  });
  it('checks raw new board passwords in UTF-8 while keeping meaningful spaces', () => {
    expect(utf8Bytes('я🙂')).toBe(6);
    for (const value of [
      null,
      '',
      'a'.repeat(72),
      'я'.repeat(36),
      '🙂'.repeat(18),
    ])
      expect(validateBoardPassword(value)).toBeNull();
    expect(validateBoardPassword(` ${'a'.repeat(70)} `)).toBeNull();
    for (const value of ['a'.repeat(73), `${'я'.repeat(36)}a`])
      expect(validateBoardPassword(value)).toMatchObject({
        code: 'BOARD_PASSWORD_TOO_LONG',
        details: { issues: [{ field: 'password', max: 72 }] },
      });
    expect(validateBoardPassword('   ').code).toBe('VALIDATION_ERROR');
  });
  it('keeps LDAP raw nonempty passwords separate from bcrypt limits', () => {
    expect(validateLdapPassword(' ')).toBeNull();
    expect(validateLdapPassword('я'.repeat(2048))).toBeNull();
    expect(validateLdapPassword('')).not.toBeNull();
    expect(validateLdapPassword('a\0b').details.issues[0].code).toBe(
      'INVALID_VALUE',
    );
    expect(validateLdapPassword(`${'я'.repeat(2048)}a`)).toMatchObject({
      details: { issues: [{ field: 'password', max: 4096 }] },
    });
  });
});
