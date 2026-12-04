import { reportMessage } from './session';
import { useFormError } from './form-error';

// Both board endpoints can return a group-level issue without a column index.
export function useBoardFormError() {
  const errors = useFormError();
  function showFailure(error) {
    let field = error.details?.issues?.[0]?.field;
    if (['board.name', 'board_name'].includes(field)) field = 'name';
    if (
      [
        'board.columns',
        'column_names',
        'column_colors',
        'columns.name',
        'columns.color',
      ].includes(field)
    )
      field = 'columns';
    if (!field)
      field = {
        BOARD_EMPTY_NAME: 'name',
        BOARD_TOO_LESS_COLUMNS: 'columns',
        BOARD_NOT_ALL_COLUMN_NAMES: 'columns',
        BOARD_PASSWORD_TOO_LONG: 'password',
      }[error.code || error.message];
    errors.show(reportMessage(error), field);
  }
  return { ...errors, showFailure };
}
