export const actionItemMessages = {
  ru: {
    done: 'Готово',
    deleteTitle: 'Удалить решение?',
    deleteItemMessage:
      '«{title}» будет удалено без возможности восстановления.',
    deleteUnknown:
      'Результат удаления пока неизвестен. Повторите исходный запрос.',
    retryDelete: 'Повторить удаление',
    dateInPast: 'Новый срок не может быть раньше сегодняшней даты (UTC).',
    title: 'Решения',
    myTitle: 'Мои action items',
    intro:
      'Принятые обязательства этой встречи. Исходные идеи остаются на доске.',
    myIntro: 'Решения из доступных досок, назначенные вам.',
    personalFilterLabel: 'Фильтр решений',
    personalFilter: {
      all: 'Все решения',
      overdue: 'Просроченные',
      unfinished: 'Незавершённые',
    },
    personalSort: { retro_date: 'По дате ретро', deadline: 'По сроку' },
    overdueSection: 'Просроченные',
    otherSection: 'Остальные решения',
    filteredItemsEmpty: 'Нет решений по выбранному фильтру',
    create: 'Создать Action Item',
    fromCard: 'Сделать Action Item',
    newTitle: 'Новое решение',
    edit: 'Редактировать решение',
    editTitle: 'Редактирование решения',
    titleLabel: 'Заголовок',
    description: 'Описание',
    independent:
      'Текст решения самостоятельный. Изменения карточки его не переписывают.',
    assignee: 'Ответственный',
    unassigned: 'Не назначен',
    dueDate: 'Срок',
    noDue: 'Без срока',
    overdue: 'Просрочено',
    dateHint: 'Необязательно · календарная дата, просрочка по UTC',
    statusLabel: 'Статус',
    status: {
      open: 'Открыто',
      in_progress: 'В работе',
      done: 'Готово',
      cancelled: 'Отменено',
    },
    noSource: 'Без связанной карточки',
    sourceUnavailable:
      'Исходная карточка больше недоступна. Ваш текст остаётся в форме.',
    withoutSource: 'Продолжить без карточки',
    linkedSource: 'Связано с карточкой',
    openBoard: 'Открыть доску',
    backToList: 'К списку решений',
    allItems: 'Все решения',
    linkedItems: 'Решения этой карточки',
    empty: 'Пока нет решений',
    myEmpty: 'Вам пока не назначены решения',
    emptyHint:
      'Ведущий может оформить договорённость из карточки или создать её вручную.',
    myEmptyHint: 'Здесь появятся ваши назначения из доступных досок.',
    guest: 'На гостевых досках создавать Action Items нельзя.',
    phase:
      'Создание решений доступно ведущим при обсуждении и после завершения ретро.',
    role: 'Новые решения оформляет владелец или модератор доски.',
    readOnly:
      'Право редактирования изменилось. Ваш текст остаётся в этой форме.',
    discardTitle: 'Отменить несохранённые изменения?',
    discard: 'Отбросить изменения',
    keepEditing: 'Продолжить редактирование',
    refresh: 'Обновить решения',
    unavailable: 'Решение недоступно или больше не назначено вам.',
    stale:
      'Не удалось обновить данные. Обновите решения перед изменением статуса.',
    conflict:
      'Решение изменилось. Ваш черновик сохранён. Загрузите актуальную версию или явно примените к ней свои изменения.',
    loadCurrent: 'Загрузить актуальную версию',
    reapply: 'Применить мои изменения к актуальной версии',
    reapplyHint:
      'Применение обновит только черновик. Проверьте поля и нажмите «Сохранить» отдельно.',
    current: 'Актуальная версия',
    retrySave: 'Повторить сохранение',
    unknown:
      'Результат сохранения пока неизвестен. Повтор использует ту же команду.',
    candidatesFailed: 'Не удалось загрузить ответственных. Повторите загрузку.',
    candidateUnavailable: 'Текущее назначение недоступно для нового выбора',
    filteredEmpty: 'Нет досок с выбранными решениями',
    filter: 'Решения на досках',
    filterAll: 'Все доски',
    filterAny: 'Есть Action Items',
    filterOpen: 'Есть незавершённые',
    total: 'Решений',
    open: 'Незавершённых',
    deleteMessage:
      'Будут удалены решения: {total}, из них незавершённых: {open}. Это действие нельзя отменить.',
    deleteBoard: 'Удалить доску',
    titleRequired: 'Укажите заголовок решения.',
    titleLong: 'Заголовок — не более 200 символов.',
    descriptionLong: 'Описание — не более 8000 символов.',
    invalidText: 'Текст содержит недопустимый символ.',
    invalidDate: 'Укажите корректную календарную дату.',
    loadingDetails: 'Проверяем решение и доступные действия…',
    saved: 'Решение сохранено',
    more: 'Открыть решение',
    page: 'Страница',
    noCandidates:
      'Пока нет доступных ответственных. Можно сохранить без назначения.',
  },
  en: {
    done: 'Done',
    deleteTitle: 'Delete action item?',
    deleteItemMessage: '“{title}” will be permanently deleted.',
    deleteUnknown:
      'The deletion result is unknown. Retry the original request.',
    retryDelete: 'Retry deletion',
    dateInPast: 'A new due date cannot be before today (UTC).',
    title: 'Action items',
    myTitle: 'My action items',
    intro:
      'Commitments from this meeting. The original ideas stay on the board.',
    myIntro: 'Items assigned to you from boards you can access.',
    personalFilterLabel: 'Filter action items',
    personalFilter: {
      all: 'All items',
      overdue: 'Overdue',
      unfinished: 'Unfinished',
    },
    personalSort: {
      retro_date: 'Retro date (newest first)',
      deadline: 'Due date (nearest first)',
    },
    overdueSection: 'Overdue',
    otherSection: 'Other action items',
    filteredItemsEmpty: 'No items match this filter',
    create: 'Create action item',
    fromCard: 'Make an action item',
    newTitle: 'New action item',
    edit: 'Edit action item',
    editTitle: 'Edit action item',
    titleLabel: 'Title',
    description: 'Description',
    independent:
      'This commitment has its own text. Card changes do not overwrite it.',
    assignee: 'Assignee',
    unassigned: 'Unassigned',
    dueDate: 'Due date',
    noDue: 'No due date',
    overdue: 'Overdue',
    dateHint: 'Optional · calendar date, overdue based on UTC',
    statusLabel: 'Status',
    status: {
      open: 'Open',
      in_progress: 'In progress',
      done: 'Done',
      cancelled: 'Cancelled',
    },
    noSource: 'No linked card',
    sourceUnavailable:
      'The source card is no longer available. Your text remains in this form.',
    withoutSource: 'Continue without a card',
    linkedSource: 'Linked to a card',
    openBoard: 'Open board',
    backToList: 'Back to action items',
    allItems: 'All action items',
    linkedItems: 'Items linked to this card',
    empty: 'No action items yet',
    myEmpty: 'No items assigned to you yet',
    emptyHint:
      'A facilitator can create a commitment from a card or write one from scratch.',
    myEmptyHint: 'Your assignments from accessible boards will appear here.',
    guest: 'Action items cannot be created on guest boards.',
    phase:
      'Facilitators can create items during discussion and after the retro is closed.',
    role: 'The board owner or a moderator creates action items.',
    readOnly:
      'Your editing permission changed. Your text remains in this form.',
    discardTitle: 'Discard unsaved changes?',
    discard: 'Discard changes',
    keepEditing: 'Keep editing',
    refresh: 'Refresh action items',
    unavailable: 'This item is unavailable or is no longer assigned to you.',
    stale: 'Could not refresh. Refresh action items before changing a status.',
    conflict:
      'This item changed. Your draft is retained. Load the current version or explicitly reapply your changes to it.',
    loadCurrent: 'Load current version',
    reapply: 'Reapply my changes to the current version',
    reapplyHint:
      'Reapplying only updates your draft. Review the fields, then save separately.',
    current: 'Current version',
    retrySave: 'Retry save',
    unknown: 'The save outcome is unknown. Retrying uses the same command.',
    candidatesFailed: 'Could not load assignees. Try loading them again.',
    candidateUnavailable:
      'The current assignment is unavailable for a new selection',
    filteredEmpty: 'No boards match this filter',
    filter: 'Board action items',
    filterAll: 'All boards',
    filterAny: 'Has action items',
    filterOpen: 'Has unfinished items',
    total: 'Items',
    open: 'Unfinished',
    deleteMessage:
      'Action items to delete: {total}, including unfinished: {open}. This cannot be undone.',
    deleteBoard: 'Delete board',
    titleRequired: 'Enter an action item title.',
    titleLong: 'The title must be at most 200 characters.',
    descriptionLong: 'The description must be at most 8000 characters.',
    invalidText: 'The text contains an invalid character.',
    invalidDate: 'Enter a valid calendar date.',
    loadingDetails: 'Checking this item and available actions…',
    saved: 'Action item saved',
    more: 'Open action item',
    page: 'Page',
    noCandidates:
      'No eligible assignees yet. You can save without an assignment.',
  },
};
export const actionItemErrors = {
  ru: {
    ACTION_ITEM_NOT_FOUND: 'Решение недоступно.',
    ACTION_ITEM_VERSION_CONFLICT:
      'Решение изменилось. Сверьте актуальную версию и повторите действие.',
    ACTION_ITEM_CREATE_FORBIDDEN: 'Создание решения недоступно.',
    ACTION_ITEM_UPDATE_FORBIDDEN: 'Редактирование решения недоступно.',
    ACTION_ITEM_DELETE_FORBIDDEN: 'Удаление решения недоступно.',
    ACTION_ITEM_STATUS_FORBIDDEN: 'Этот переход статуса недоступен.',
    ACTION_ITEMS_GUEST_FORBIDDEN:
      'На гостевых досках создавать Action Items нельзя.',
    ACTION_ITEM_ASSIGNEE_INVALID:
      'Ответственный больше недоступен для назначения. Выберите другого или снимите назначение.',
    ACTION_ITEM_LIMIT:
      'Достигнут предел количества или объёма решений на доске.',
    BOARD_DELETE_CONFIRMATION_REQUIRED:
      'Подтвердите удаление доски вместе с решениями.',
    BOARD_DELETE_CONFIRMATION_CHANGED:
      'Доска изменилась. Проверьте обновлённые данные перед удалением.',
  },
  en: {
    ACTION_ITEM_NOT_FOUND: 'This action item is unavailable.',
    ACTION_ITEM_VERSION_CONFLICT:
      'This item changed. Review the current version and try again.',
    ACTION_ITEM_CREATE_FORBIDDEN: 'Creating an action item is not allowed.',
    ACTION_ITEM_UPDATE_FORBIDDEN: 'Editing this item is not allowed.',
    ACTION_ITEM_DELETE_FORBIDDEN: 'Deleting this action item is not allowed.',
    ACTION_ITEM_STATUS_FORBIDDEN: 'This status transition is not allowed.',
    ACTION_ITEMS_GUEST_FORBIDDEN:
      'Action items cannot be created on guest boards.',
    ACTION_ITEM_ASSIGNEE_INVALID:
      'This assignee is no longer eligible. Select someone else or remove the assignment.',
    ACTION_ITEM_LIMIT:
      'The board has reached its action item count or text limit.',
    BOARD_DELETE_CONFIRMATION_REQUIRED:
      'Confirm deleting the board and its action items.',
    BOARD_DELETE_CONFIRMATION_CHANGED:
      'The board changed. Review the updated details before deleting it.',
  },
};
