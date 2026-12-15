import { InputError, object, text } from '../common/runtime-validation';

export function renameName(value: unknown): string {
  object(value);
  if (Object.keys(value).some((key) => key !== 'name'))
    throw new InputError('VALIDATION_ERROR', 'body', 'UNKNOWN_FIELD');
  text(value.name, 'name', 150, 'VALIDATION_ERROR', 'VALIDATION_ERROR', true);
  return (value.name as string).trim();
}
