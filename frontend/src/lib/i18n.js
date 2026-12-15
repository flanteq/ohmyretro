import { ref, watch } from 'vue';
import { actionItemMessages, actionItemErrors } from './action-items-i18n';
import { analyticsMessages } from './series-analytics-i18n';
import { retroSeriesMessages, retroSeriesErrors } from './retro-series-i18n';
import { formatInstant } from './display-time';
import { preferencesMessages } from './preferences-i18n';
import { aiSummaryMessages } from './ai-summary-i18n';
import en from '../../../src/i18n/lang/en.json';
import ru from '../../../src/i18n/lang/ru.json';

export const locale = ref(
  document.cookie.match(/(?:^|; )lang=(ru|en)(?:;|$)/)?.[1] || 'ru',
);
const extra = {
  ru: {
    trash: {
      title: 'Корзина',
      hint: 'Здесь только ваши удалённые доски. Восстановление не открывает доску и не запускает таймер. После указанного срока восстановление недоступно.',
      empty: 'В корзине пока нет досок.',
      deletedAt: 'Удалена',
      purgeAfter: 'Хранится до',
      restore: 'Восстановить',
      purge: 'Удалить навсегда',
      clear: 'Очистить корзину',
      clearTitle: 'Очистить корзину?',
      clearMessage:
        'Все доски в корзине, включая доски на других страницах, будут удалены вместе с карточками, комментариями и задачами. Восстановить их будет нельзя.',
      clearDone: 'Корзина очищена.',
      restoreTitle: 'Восстановить доску?',
      restoreMessage:
        'Доска «{boardName}» со всеми связанными данными и задачами будет восстановлена в состояние на момент удаления.',
      purgeTitle: 'Удалить доску навсегда?',
      purgeMessage:
        'Доска «{boardName}», её карточки, комментарии и задачи будут удалены без возможности восстановления.',
      restoreDone: 'Доска восстановлена. Её можно открыть из «Моих досок».',
      purgeDone: 'Доска удалена навсегда.',
      restoreExpired: 'Срок восстановления истёк.',
      unknown:
        'Результат действия с доской «{boardName}» пока неизвестен. Повторите тот же запрос, прежде чем закрыть корзину.',
      expired:
        'Срок повтора запроса для доски «{boardName}» истёк. Обновите состояние и при необходимости подтвердите действие заново.',
      showCurrent: 'Обновить состояние',
      deleteTitle: 'Переместить доску в корзину?',
      move: 'В корзину',
      deleteMessage:
        'Доска и все связанные задачи ({total}) будут удалены. Вы сможете восстановить доску до истечения срока хранения, после которого она будет удалена окончательно.',
    },
    boardSearch: {
      title: 'Найти карточку',
      shortLabel: 'Поиск',
      label: 'Текст карточки',
      placeholder: 'Текст карточки или идеи',
      found: 'Найдено карточек и стопок:',
      noMatches: 'Не найдено среди видимых карточек.',
      childMatch: 'Совпадение в стопке',
    },
    visibility: {
      title: 'Слепой режим',
      creation: 'Слепой режим',
      creationHint:
        'Скрывать чужие идеи при сборе и итоги голосования до обсуждения. Визуальное скрытие без конфиденциальности.',
      countHidden: 'Число карточек скрыто в слепом режиме',
      ideasStatus: 'Видны только свои идеи',
      votesStatus: 'Общие итоги скрыты',
      ideas: 'Скрывать чужие идеи',
      votes: 'Скрывать чужие голоса',
      formHint:
        'Идеи скрываются при сборе, итоги — при сборе и голосовании. Это визуальный режим без конфиденциальности.',
      ideasHint: 'В сборе идей видны свои карточки',
      votesHint: 'В голосовании видны только свои голоса',
      switchHint:
        'Визуальное скрытие без конфиденциальности. Карточки автоматически раскрываются после сбора идей, голоса — после голосования. Повторно скрыть идеи можно, если на доске нет карточек, итоги — если нет голосов.',
      voteCounted: 'Ваш голос учтён',
      voteAvailable: 'Проголосовать. Общие итоги пока скрыты',
    },
    presentation: {
      content: 'Текст, стопка и комментарии',
      newComments: 'Новые комментарии',
      cards: 'Презентация',
      search: 'Найти по тексту',
      searchHint: 'Карточка или идея в стопке',
      showing: 'Показывается',
      shown: 'Показывали',
      stack: 'Стопка',
      childMatch: 'Совпадение в дочерней карточке',
      noMatches: 'Ничего не найдено',
      wantSpeak: 'Просят слово',
      handRaised: 'Просит слово',
      others: 'Остальные',
      noHands: 'Пока никто не просит слово',
      lowerHand: 'Опустить руку',
      handUp: 'Попросить слово',
      handDown: 'Опустить руку',
      reactions: 'Реакции',
      effects: 'Эффекты реакций',
      hideEffects: 'Скрыть эффекты реакций',
      showEffects: 'Показать эффекты реакций',
      reaction: {
        like: 'Нравится',
        dislike: 'Не нравится',
        heart: 'Поддерживаю',
        angry: 'Злюсь',
        celebrate: 'Празднуем',
        clap: 'Аплодисменты',
        think: 'Есть над чем подумать',
      },
      start: 'Презентация',
      stop: 'Завершить показ',
      heading: 'Режим презентации',
      waitingLeader: 'Ждём восстановления связи с ведущим.',
      waitingTarget: 'Синхронизируем карточку…',
      editPaused:
        'Редактирование приостановлено. Введённый текст остаётся здесь до закрытия редактора или страницы.',
    },
    identity: {
      reflectSpace: 'МЕСТО ДЛЯ РАЗМЫШЛЕНИЙ',
      reflectTogether: 'ДУМАЕМ. ОБСУЖДАЕМ. ДЕЙСТВУЕМ.',
      hello: 'О, ПРИВЕТ!',
      teamSpace: 'МЕСТО ДЛЯ ВАШЕЙ КОМАНДЫ',
      feelAtHome: 'БУДЬТЕ КАК ДОМА',
      conversationToAction: 'ОТ РАЗГОВОРА К ДЕЛУ',
    },
    profileTabs: {
      label: 'Настройки профиля',
      personalization: 'Персонализация',
      aiFeatures: 'ИИ-функции',
    },
    export: {
      label: 'Экспорт',
      authors: 'Включать авторов',
      aiSummary: 'Включать ИИ-сводку',
      preparing: 'Готовим отчёт…',
      checking: 'Проверяем доступ к экспорту…',
      statusFailed: 'Не удалось проверить доступ к экспорту.',
      started: 'Скачивание отчёта началось.',
    },
    capacity: {
      label: 'Доступность досок',
      inlineFresh: 'Слоты: {free} свободно · Активных ретро: {used}',
      slotsFree: 'Свободно: {free}',
      slotsLimits: 'Лимит ретро: {max} · Подключений на доску: {perBoardMax}',
      slotsUsed: 'Текущих ретро: {used}',
      inlineHint: 'Доску можно создать заранее.',
      slotsCounting:
        'Учитываются открытые у участников доски и доски, ожидающие переподключения.',
      slotsPerBoard: 'Лимит подключений на одну доску: {perBoardMax}.',
      slotsPerBoardUnknown: 'Лимит подключений на одну доску пока неизвестен.',
      slotsCreate: 'Доску можно создать даже при отсутствии свободных слотов.',
      inlineFull:
        'Слоты: {free} свободно · Активных ретро: {used} · все слоты заняты',
      inlineStale:
        'Слоты: {free} свободно · Активных ретро: {used} · данные устарели',
      inlineError:
        'Слоты: {free} свободно · Активных ретро: {used} · обновить не удалось',
      inlineLoading: 'Проверяем доступность…',
      inlineUnknown: 'Доступность неизвестна',
      summary:
        'Сейчас открыто досок: {used} из {max} · свободно слотов: {free}',
      formSummary: 'Свободно слотов: {free} из {max}',
      full: 'Сейчас открыто досок: {used} из {max}. Все слоты заняты.',
      hint: 'Создать доску можно заранее, даже если все слоты заняты.',
      formFull:
        'Доску можно создать сейчас и открыть позже, когда освободится слот.',
      fullHint:
        'Вход в уже открытую доску может быть доступен. Новую доску можно создать заранее.',
      loading: 'Проверяем, сколько досок можно открыть…',
      unknown: 'Доступность сейчас неизвестна. Доску можно создать заранее.',
      stale:
        'По последним данным открыто досок: {used} из {max}. Данные могли измениться.',
      refreshing: 'Обновляем…',
      refreshFailed: 'Не удалось обновить доступность.',
      details: 'Как это считается',
      counting:
        'Здесь учитываются доски, открытые у участников, и доски, ожидающие переподключения. В том числе завершённые.',
      perBoard: 'Подключений на одну доску: до {perBoardMax}.',
      asOf: 'Данные сервера на {time}.',
      createdFull:
        'Доска создана. Сейчас все слоты заняты. Откройте её позже из «Моих досок».',
      createdPerBoard:
        'Доска создана. Сейчас нет мест для подключения к ней. Откройте её позже из «Моих досок».',
    },
    loading: 'Загрузка…',
    retry: 'Повторить',
    refreshData: 'Обновить',
    refresh: 'Обновить страницу',
    dismissNotice: 'Закрыть уведомление',
    newBoard: 'Новая доска',
    close: 'Закрыть',
    closePanel: 'Закрыть панель',
    edit: 'Редактировать',
    rename: 'Переименовать',
    renameBoard: 'Переименовать ретроспективу',
    renameSeries: 'Переименовать серию',
    renameLabel: 'Название',
    delete: 'Удалить',
    confirmDelete:
      'Удалить доску и все её карточки? Это действие нельзя отменить.',
    empty: 'Здесь пока нет досок',
    emptyHint: 'Создайте первую доску или присоединитесь по ссылке.',
    connected: 'В сети',
    connecting: 'Подключаемся…',
    serverConnecting: 'Подключение к серверу…',
    serverOffline: 'Потеряно соединение с сервером',
    offline: 'Соединение потеряно',
    reconnect: 'Восстанавливаем соединение…',
    copyLink: 'Скопировать ссылку',
    toolbarLink: 'Ссылка',
    copied: 'Ссылка скопирована',
    settings: 'Управление',
    logout: 'Выйти',
    theme: 'Сменить тему',
    back: 'Назад',
    enter: 'Войти',
    name: 'Имя',
    password: 'Пароль',
    continue: 'Продолжить',
    welcome: 'Хорошие изменения начинаются с разговора.',
    welcomeHint:
      'Соберите мысли команды, найдите главное и решите, что делать дальше.',
    guestHint: 'Без регистрации. Гостевые доски доступны 7 дней.',
    guestBoardExpired: 'Срок доступа к гостевой доске истёк.',
    projectGitHub: 'OhMyRetro на GitHub',
    version: 'Версия',
    or: 'или',
    profile: 'Профиль',
    authProvider: {
      guest: 'Гость',
      ldap: 'LDAP',
      local: 'Локальная учётная запись',
      google: 'Google',
      github: 'GitHub',
    },
    mainNavigation: 'Основные разделы',
    previousPage: 'Предыдущая страница',
    nextPage: 'Следующая страница',
    taskPages: 'Страницы задач',
    meetingPages: 'Страницы встреч серии',
    inheritedPages: 'Страницы задач прошлых ретро',
    boards: 'Мои доски',
    reopen: 'Открыть снова',
    confirmClose: 'Завершить ретроспективу?',
    finishRetro: 'Завершить ретро',
    finish: 'Завершить',
    otherTransitions: 'Другие переходы',
    finishFacilitatorOnly: 'Завершить ретро может владелец или модератор доски',
    notFound: 'Страница не найдена',
    unavailable: 'Не удалось загрузить данные',
    created: 'Создана',
    cards: 'карточек',
    people: 'Участники',
    participantOffline: 'Не в сети',
    dropMove: 'Переместить в колонку',
    dropGroup: 'Объединить в стопку',
    columnColor: 'Цвет колонки',
    addColumn: 'Добавить колонку',
    removeColumn: 'Удалить колонку',
    colors: {
      blue: 'Синий',
      coral: 'Коралловый',
      violet: 'Сиреневый',
      mint: 'Мятный',
      amber: 'Янтарный',
      cyan: 'Голубой',
      slate: 'Серый',
    },
    noCards: 'Пока ни одной мысли',
    noCardsHint: 'Добавьте первую карточку.',
    addCard: 'Добавить карточку',
    send: 'Отправить',
    comments: 'Комментарии',
    ungroup: 'Разгруппировать',
    group: 'Сгруппировать с…',
    move: 'Переместить в…',
    actions: 'Действия',
    manage: 'Управление ретро',
    meetingFlow: 'Ход встречи',
    timer: 'Таймер',
    timerLastMinute: 'Осталась последняя минута',
    timerAutoTransition: 'Автопереключение фаз',
    timerAutoAdvance:
      'Включено: по окончании таймера — следующая фаза, в обсуждении — завершение ретро. Выключено: таймер останавливается, фаза сохраняется. Таймер следующей фазы запускается вручную.',
    timerSoundWaiting: 'Браузер ожидает разрешения',
    timerSoundUnsupported: 'Недоступен в этом браузере',
    timerSoundPersonal: 'Звук таймера у меня',
    timerSoundMute: 'Звук последних 10 секунд включён. Выключить у меня',
    timerSoundEnable: 'Звук таймера выключен у вас. Включить',
    timerSoundUnlock:
      'Звук таймера включён, браузер ожидает разрешения. Выключить у меня',
    timerSoundUnavailable:
      'Звук таймера недоступен в этом браузере. Выключить у меня',
    minutes: 'Минуты',
    minuteUnit: 'мин',
    timerRange: 'Введите целое число от 1 до {max}.',
    readyToStart: 'Готовы начать ретро?',
    startHint: 'Запустите сбор идей — в колонках появятся формы для карточек.',
    waitForFacilitator: 'Сбор идей запускает владелец или модератор доски.',
    startBrainstorm: 'Начать сбор идей',
    start: 'Запустить',
    stop: 'Остановить',
    votes: 'Голоса',
    unlimited: 'Без лимита',
    save: 'Сохранить',
    question: 'Вопросы для разогрева',
    renew: 'Обновить вопросы',
    sorting: 'Сортировка',
    byTime: 'По времени',
    byLikes: 'По голосам',
    byComments: 'По комментариям',
    role: 'Роль',
    remaining: 'Осталось голосов',
    upload: 'Загрузить фото',
    removeAvatar: 'Удалить фото',
    avatarHint: 'PNG или JPEG до 5 МБ. Фото можно обрезать перед сохранением.',
    avatarCrop: 'Обрезать фотографию',
    avatarPosition: 'Положение фотографии в кадре',
    avatarPositionHint:
      'Двигайте фото стрелками. Удерживайте Shift для большого шага.',
    scale: 'Масштаб',
    avatarSaved: 'Фото сохранено',
    cancel: 'Отмена',
    doNotDelete: 'Не удалять',
    keepEditing: 'Продолжить редактирование',
    discardChangesTitle: 'Не сохранять изменения?',
    discardChangesMessage: 'Несохранённые изменения будут потеряны.',
    discardChanges: 'Не сохранять',
    boardName: 'Например, ретро спринта 24',
    template: 'Шаблон ретро',
    columns: 'Колонки',
    access: 'Доступ',
    optionalPassword: 'Пароль, если нужен',
    boardHint: 'Без пароля доска доступна любому, у кого есть ссылка.',
    expiration: 'Гостевая доска будет удалена через 7 дней.',
    noEdit: 'Действия недоступны на этом этапе',
    saving: 'Сохраняем…',
    removeCard: 'Удалить карточку?',
    editCard: 'Редактировать карточку',
    editingBy: 'Редактирует:',
    anonymity: {
      label: 'Анонимная доска',
      creationHint:
        'Авторы карточек и комментариев скрыты от участников и ведущих. После создания изменить это нельзя.',
      author: 'Анонимно',
      you: 'Вы',
      editing: 'Карточку редактируют',
    },
    editInterrupted:
      'Редактирование прервано. Показана последняя сохранённая версия карточки.',
    removeComment: 'Удалить комментарий?',
    leaveWarning: 'Текст ещё не отправлен. Покинуть страницу?',
    showGroup: 'Показать группу',
    hideGroup: 'Свернуть группу',
    copiedFail: 'Не удалось скопировать ссылку',
    networkError: 'Сервер недоступен. Попробуйте ещё раз.',
    roleFailed: 'Не удалось изменить роль',
    avatarTooLarge: 'Выберите изображение до 5 МБ',
    invalidImage: 'Не удалось открыть изображение',
    joining: 'Присоединяемся…',
    language: 'Язык',
    draftHint: 'Черновик сохранён в этом браузере',
    closed: 'Ретроспектива завершена',
    timerOver: 'Время вышло',
    timerStopped: 'Таймер остановлен',
    timerNotStarted: 'Таймер ещё не запускался',
    timerUnavailable: 'Таймер недоступен',
    timerRunning: 'Таймер запущен',
    columnsMin: 'Выберите от 2 до 5 колонок',
    loadingFailed: 'Ошибка загрузки',
    showComments: 'Показать комментарии',
    locked: 'Доска защищена паролем',
    account: 'Аккаунт',
  },
  en: {
    trash: {
      title: 'Trash',
      hint: 'Only boards you own appear here. Restoring does not open a board or start its timer. Restoration is unavailable after the listed deadline.',
      empty: 'There are no boards in Trash.',
      deletedAt: 'Deleted',
      purgeAfter: 'Kept until',
      restore: 'Restore',
      purge: 'Delete permanently',
      clear: 'Empty Trash',
      clearTitle: 'Empty Trash?',
      clearMessage:
        'All boards in Trash, including those on other pages, will be deleted along with their cards, comments and action items. This cannot be undone.',
      clearDone: 'Trash emptied.',
      restoreTitle: 'Restore this board?',
      restoreMessage:
        'The board “{boardName}”, along with all linked data and action items, will be restored to its state at the time of deletion.',
      purgeTitle: 'Delete this board permanently?',
      purgeMessage:
        '“{boardName}”, its cards, comments and Action items will be deleted permanently. This cannot be undone.',
      restoreDone: 'Board restored. You can open it from My boards.',
      purgeDone: 'Board deleted permanently.',
      restoreExpired: 'The restoration deadline has passed.',
      unknown:
        'The outcome for “{boardName}” is unknown. Retry the same request before closing Trash.',
      expired:
        'The retry window for “{boardName}” has expired. Refresh its state and confirm a new action if needed.',
      showCurrent: 'Refresh current state',
      deleteTitle: 'Move this board to Trash?',
      move: 'Move to Trash',
      deleteMessage:
        'The board and all linked action items ({total}) will be deleted. You can restore the board before the retention period expires, after which it will be permanently deleted.',
    },
    boardSearch: {
      title: 'Find a card',
      shortLabel: 'Search',
      label: 'Card text',
      placeholder: 'Card or idea text',
      found: 'Cards and stacks found:',
      noMatches: 'No matches among visible cards.',
      childMatch: 'Match in a stack',
    },
    visibility: {
      title: 'Blind modes',
      creation: 'Blind mode',
      creationHint:
        'Hide other people’s ideas during collection and voting results until discussion. Visual concealment without confidentiality.',
      countHidden: 'Card count is hidden in Blind mode',
      ideasStatus: 'Only your ideas are visible',
      votesStatus: 'Overall results are hidden',
      ideas: 'Hide others’ ideas',
      votes: 'Hide others’ votes',
      formHint:
        'Ideas are hidden during collection; results during collection and voting. This is visual concealment without confidentiality.',
      ideasHint: 'During collection, only your cards are visible',
      votesHint: 'During voting, only your own votes are visible',
      switchHint:
        'Visual concealment without confidentiality. Cards are revealed automatically after idea collection; votes after voting. Ideas can be hidden again when the board has no cards; results when it has no votes.',
      voteCounted: 'Your vote is counted',
      voteAvailable: 'Vote. Overall results are currently hidden',
    },
    presentation: {
      content: 'Text, stack and comments',
      newComments: 'New comments',
      cards: 'Presentation',
      search: 'Search text',
      searchHint: 'Card or idea in a stack',
      showing: 'Presenting',
      shown: 'Previously shown',
      stack: 'Stack',
      childMatch: 'Match in a child card',
      noMatches: 'No matches',
      wantSpeak: 'Want to speak',
      handRaised: 'Wants to speak',
      others: 'Others',
      noHands: 'No hands raised yet',
      lowerHand: 'Lower hand',
      handUp: 'Ask to speak',
      handDown: 'Lower hand',
      reactions: 'Reactions',
      effects: 'Reaction effects',
      hideEffects: 'Hide reaction effects',
      showEffects: 'Show reaction effects',
      reaction: {
        like: 'Like',
        dislike: 'Dislike',
        heart: 'Support',
        angry: 'Angry',
        celebrate: 'Celebrate',
        clap: 'Applause',
        think: 'Thinking',
      },
      start: 'Present',
      stop: 'End presentation',
      heading: 'Presentation mode',
      waitingLeader: 'Waiting for the facilitator to reconnect.',
      waitingTarget: 'Synchronizing the card…',
      editPaused:
        'Editing is paused. Your input stays here until you close the editor or leave this page.',
    },
    identity: {
      reflectSpace: 'A LITTLE SPACE TO REFLECT',
      reflectTogether: 'REFLECT. CONNECT. MOVE FORWARD.',
      hello: 'OH, HELLO!',
      teamSpace: 'YOUR TEAM, YOUR SPACE',
      feelAtHome: 'MAKE YOURSELF AT HOME',
      conversationToAction: 'FROM CONVERSATION TO ACTION',
    },
    profileTabs: {
      label: 'Profile settings',
      personalization: 'Personalization',
      aiFeatures: 'AI-features',
    },
    export: {
      label: 'Export',
      authors: 'Include authors',
      aiSummary: 'Include AI summary',
      preparing: 'Preparing report…',
      checking: 'Checking export access…',
      statusFailed: 'Could not check export access.',
      started: 'Report download started.',
    },
    capacity: {
      label: 'Board availability',
      inlineFresh: 'Slots: {free} free · Current retros: {used}',
      slotsFree: 'Free: {free}',
      slotsLimits: 'Retro limit: {max} · Connections per board: {perBoardMax}',
      slotsUsed: 'Current retros: {used}',
      inlineHint: 'You can create a board in advance.',
      slotsCounting:
        'Includes boards open for participants and boards waiting to reconnect.',
      slotsPerBoard: 'Connections per board: up to {perBoardMax}.',
      slotsPerBoardUnknown: 'The connections limit is not yet known.',
      slotsCreate: 'You can create a board even when no free slots remain.',
      inlineFull:
        'Slots: {free} free · Current retros: {used} · all slots occupied',
      inlineStale:
        'Last known: {free} free slots · current retros {used} · outdated',
      inlineError:
        'Refresh failed · last known: {free} free slots, current retros {used}',
      inlineLoading: 'Checking availability…',
      inlineUnknown: 'Availability unknown',
      summary: 'Boards open now: {used} of {max} · free slots: {free}',
      formSummary: 'Free slots: {free} of {max}',
      full: 'Boards open now: {used} of {max}. All slots are occupied.',
      hint: 'You can create a board in advance, even when all slots are occupied.',
      formFull:
        'You can create a board now and open it later, when a slot is free.',
      fullHint:
        'You may still be able to join a board that is already open. You can create a new board in advance.',
      loading: 'Checking how many boards can be opened…',
      unknown:
        'Availability is currently unknown. You can create a board in advance.',
      stale:
        'Last known: {used} of {max} boards open. Availability may have changed.',
      refreshing: 'Refreshing…',
      refreshFailed: 'Could not refresh availability.',
      details: 'How this is counted',
      counting:
        'This includes boards open for participants and boards waiting for reconnection, including finished boards.',
      perBoard: 'Connections per board: up to {perBoardMax}.',
      asOf: 'Server data as of {time}.',
      createdFull:
        'Board created. All slots are occupied. Open it again later from My boards.',
      createdPerBoard:
        'Board created. There is currently no room to connect to it. Open it again later from My boards.',
    },
    loading: 'Loading…',
    retry: 'Try again',
    refreshData: 'Refresh',
    refresh: 'Refresh page',
    dismissNotice: 'Dismiss notification',
    newBoard: 'New board',
    close: 'Close',
    closePanel: 'Close panel',
    edit: 'Edit',
    rename: 'Rename',
    renameBoard: 'Rename retrospective',
    renameSeries: 'Rename series',
    renameLabel: 'Name',
    delete: 'Delete',
    confirmDelete:
      'Delete this board and all its cards? This cannot be undone.',
    empty: 'No boards yet',
    emptyHint: 'Create your first board or join using a link.',
    connected: 'Connected',
    connecting: 'Connecting…',
    serverConnecting: 'Connecting to the server…',
    serverOffline: 'Connection to the server lost',
    offline: 'Connection lost',
    reconnect: 'Reconnecting…',
    copyLink: 'Copy link',
    toolbarLink: 'Link',
    copied: 'Link copied',
    settings: 'Controls',
    logout: 'Log out',
    theme: 'Toggle theme',
    back: 'Back',
    enter: 'Sign in',
    name: 'Name',
    password: 'Password',
    continue: 'Continue',
    welcome: 'Good changes begin with a conversation.',
    welcomeHint:
      'Gather your team’s thoughts, find what matters and decide what comes next.',
    guestHint: 'No sign-up needed. Guest boards are available for 7 days.',
    guestBoardExpired: 'Access to this guest board has expired.',
    projectGitHub: 'OhMyRetro on GitHub',
    version: 'Version',
    or: 'or',
    profile: 'Profile',
    authProvider: {
      guest: 'Guest',
      ldap: 'LDAP',
      local: 'Local account',
      google: 'Google',
      github: 'GitHub',
    },
    mainNavigation: 'Main navigation',
    previousPage: 'Previous page',
    nextPage: 'Next page',
    taskPages: 'Action item pages',
    meetingPages: 'Series meeting pages',
    inheritedPages: 'Inherited action item pages',
    boards: 'My boards',
    reopen: 'Reopen',
    confirmClose: 'Finish this retrospective?',
    finishRetro: 'Finish retro',
    finish: 'Finish',
    otherTransitions: 'Other transitions',
    finishFacilitatorOnly:
      'The board owner or a moderator can finish the retro',
    notFound: 'Page not found',
    unavailable: 'Could not load data',
    created: 'Created',
    cards: 'cards',
    people: 'Participants',
    participantOffline: 'Offline',
    dropMove: 'Move to column',
    dropGroup: 'Group into a stack',
    columnColor: 'Column color',
    addColumn: 'Add a column',
    removeColumn: 'Remove column',
    colors: {
      blue: 'Blue',
      coral: 'Coral',
      violet: 'Violet',
      mint: 'Mint',
      amber: 'Amber',
      cyan: 'Cyan',
      slate: 'Slate',
    },
    noCards: 'A little room for a thought',
    noCardsHint: 'Add the first card.',
    addCard: 'Add a card',
    send: 'Send',
    comments: 'Comments',
    ungroup: 'Ungroup',
    group: 'Group with…',
    move: 'Move to…',
    actions: 'Actions',
    manage: 'Facilitation',
    meetingFlow: 'Meeting flow',
    timer: 'Timer',
    timerLastMinute: 'Less than a minute remaining',
    timerAutoTransition: 'Automatic phase transitions',
    timerAutoAdvance:
      'On: when the timer ends, the next phase starts; discussion ends the retrospective. Off: the timer stops and the phase stays the same. Start the next phase’s timer manually.',
    timerSoundWaiting: 'Waiting for browser permission',
    timerSoundUnsupported: 'Unavailable in this browser',
    timerSoundPersonal: 'Timer sound for me',
    timerSoundMute: 'Sound for the last 10 seconds is on. Mute for me',
    timerSoundEnable: 'Timer sound is muted for you. Turn on',
    timerSoundUnlock:
      'Timer sound is enabled; the browser is waiting for permission. Mute for me',
    timerSoundUnavailable:
      'Timer sound is unavailable in this browser. Mute for me',
    minutes: 'Minutes',
    minuteUnit: 'min',
    timerRange: 'Enter a whole number from 1 to {max}.',
    readyToStart: 'Ready to start your retro?',
    startHint: 'Start brainstorming to add cards to the columns.',
    waitForFacilitator: 'The board owner or a moderator starts brainstorming.',
    startBrainstorm: 'Start brainstorming',
    start: 'Start',
    stop: 'Stop',
    votes: 'Votes',
    unlimited: 'Unlimited',
    save: 'Save',
    question: 'Warm-up questions',
    renew: 'Refresh questions',
    sorting: 'Sort',
    byTime: 'By time',
    byLikes: 'By votes',
    byComments: 'By comments',
    role: 'Role',
    remaining: 'Votes left',
    upload: 'Upload photo',
    removeAvatar: 'Remove photo',
    avatarHint: 'PNG or JPEG up to 5 MB. Crop your photo before saving.',
    avatarCrop: 'Crop photo',
    avatarPosition: 'Photo position in frame',
    avatarPositionHint:
      'Move the photo with the arrow keys. Hold Shift for larger steps.',
    scale: 'Scale',
    avatarSaved: 'Photo saved',
    cancel: 'Cancel',
    doNotDelete: 'Do not delete',
    keepEditing: 'Keep editing',
    discardChangesTitle: 'Discard unsaved changes?',
    discardChangesMessage: 'Unsaved changes will be lost.',
    discardChanges: 'Discard changes',
    boardName: 'For example, sprint 24 retro',
    template: 'Retro template',
    columns: 'Columns',
    access: 'Access',
    optionalPassword: 'Password, if needed',
    boardHint: 'Without a password, anyone with the link can join.',
    expiration: 'This guest board will be deleted after 7 days.',
    noEdit: 'Actions are unavailable in this phase',
    saving: 'Saving…',
    removeCard: 'Delete this card?',
    editCard: 'Edit card',
    editingBy: 'Editing:',
    anonymity: {
      label: 'Anonymous board',
      creationHint:
        'Card and comment authors are hidden from participants and facilitators. This cannot be changed after creation.',
      author: 'Anonymous',
      you: 'You',
      editing: 'This card is being edited',
    },
    editInterrupted:
      'Editing interrupted. Showing the last saved version of the card.',
    removeComment: 'Delete this comment?',
    leaveWarning: 'Your text has not been sent. Leave this page?',
    showGroup: 'Show group',
    hideGroup: 'Collapse group',
    copiedFail: 'Could not copy link',
    networkError: 'The server is unavailable. Please try again.',
    roleFailed: 'Could not change role',
    avatarTooLarge: 'Choose an image up to 5 MB',
    invalidImage: 'Could not open image',
    joining: 'Joining…',
    language: 'Language',
    draftHint: 'Draft saved in this browser',
    closed: 'Retrospective finished',
    timerOver: 'Time is up',
    timerStopped: 'Timer stopped',
    timerNotStarted: 'The timer has not been started',
    timerUnavailable: 'Timer unavailable',
    timerRunning: 'Timer running',
    columnsMin: 'Choose 2 to 5 columns',
    loadingFailed: 'Loading failed',
    showComments: 'Show comments',
    locked: 'This board is password protected',
    account: 'Account',
  },
};
const clientErrors = {
  ru: {
    BOARD_LIFECYCLE_STALE:
      'Состояние доски изменилось. Обновите список и подтвердите действие заново.',
    BOARD_TRASH_FORBIDDEN: 'Корзина недоступна для этой учётной записи.',
    BOARD_TRASH_NOT_FOUND:
      'Доска больше недоступна в вашей корзине. Обновите список.',
    BOARD_TRASH_EXPIRED: 'Срок восстановления доски истёк. Обновите список.',
    BOARD_NOT_TRASHED: 'Доска уже не находится в корзине. Обновите список.',
    BOARD_TRASH_CONFIRMATION_REQUIRED:
      'Обновите список и подтвердите действие заново.',
    BOARD_VISIBILITY_LOCKED:
      'Скрытие можно включить, только если на доске ещё нет соответствующих карточек или голосов.',
    PRESENTATION_FORBIDDEN: 'Нет прав на управление показом.',
    PRESENTATION_ALREADY_ACTIVE: 'Уже идёт показ. Сначала завершите его.',
    PRESENTATION_HAND_STALE:
      'Состояние руки изменилось. Повторите действие после синхронизации.',
    PRESENTATION_HAND_FORBIDDEN: 'Это действие с рукой недоступно.',
    PRESENTATION_STALE:
      'Состояние показа изменилось. Дождитесь синхронизации и повторите действие.',
    PRESENTATION_TARGET_INVALID:
      'Эту карточку нельзя показать. Выберите отдельную карточку или родителя стопки.',
    PRESENTATION_TARGET_LOCKED:
      'Карточка участвует в показе. Сначала завершите показ.',
    EXPORT_FORBIDDEN: 'Экспорт доступен только участникам этой ретроспективы.',
    EXPORT_NOT_CLOSED: 'Завершите ретроспективу перед экспортом отчёта.',
    EXPORT_STATE_CHANGED:
      'Доска изменилась во время подготовки отчёта. Повторите экспорт.',
    EXPORT_TOO_LARGE: 'Отчёт превышает допустимый размер.',
    EXPORT_BUSY: 'Сейчас готовится другой отчёт. Повторите позже.',
    EXPORT_TIMEOUT:
      'Подготовка отчёта заняла слишком много времени. Повторите позже.',
    EXPORT_UNAVAILABLE: 'Не удалось подготовить отчёт. Повторите позже.',
    VALIDATION_ERROR: 'Проверьте введённые данные.',
    USERNAME_EMPTY: 'Укажите допустимое имя пользователя.',
    TIMER_INVALID_DURATION: 'Укажите целое число минут от 1 до 240.',
    TIMER_ALREADY_EXPIRED:
      'Таймер уже завершён. Повторите изменение настройки.',
    LIKES_INVALID_LIMIT:
      'Укажите целое число голосов от 0 до 1000. Ноль — без лимита.',
    COMMENT_TEXT_TOO_LONG: 'Комментарий не должен превышать 4000 символов.',
    BOARD_PASSWORD_TOO_LONG: 'Пароль доски не должен превышать 72 байта UTF-8.',
    SERVER_ERROR: 'Не удалось выполнить действие. Повторите позже.',
    AUTH_UNAUTHORIZED: 'Сессия завершена. Войдите снова.',
    AUTH_OAUTH_FAILED: 'Не удалось завершить вход. Попробуйте войти снова.',
    RATE_LIMITED:
      'Слишком много запросов. Подождите немного и повторите действие.',
    AVATAR_TOO_LARGE:
      'Изображение слишком большое. Выберите файл меньшего размера.',
    AVATAR_INVALID_IMAGE:
      'Не удалось прочитать изображение. Выберите PNG или JPEG.',
    AVATAR_DIMENSIONS: 'Размеры изображения превышают допустимый предел.',
    COMMIT_UNKNOWN:
      'Не удалось подтвердить результат действия. Проверьте доску перед повторной попыткой.',
    BOARD_TRASH_CLEAR_CHANGED:
      'Содержимое корзины изменилось. Проверьте список и подтвердите очистку заново.',
    BOARD_TRASH_CLEAR_UNKNOWN:
      'Не удалось подтвердить, что корзина очищена. Проверьте её содержимое перед повторной попыткой.',
    COMMAND_EXPIRED:
      'Срок повторной отправки истёк. Обновите доску и проверьте результат действия.',
    COMMAND_ID_REUSED:
      'Не удалось безопасно повторить действие. Обновите доску и проверьте результат.',
    COMMAND_CLOCK_SKEW:
      'Не удалось согласовать время с сервером. Обновите страницу и повторите действие.',
    COMMAND_CAPACITY: 'Слишком много действий. Повторите позже.',
    COMMAND_BUSY: 'Дождитесь завершения текущего действия.',
    BOARD_NOT_JOINED:
      'Соединение с доской восстанавливается. Повторите после подключения.',
    BOARD_CAPACITY:
      'Сейчас нет мест для подключения к этой доске. Повторите вход позже.',
    BOARD_CONCURRENT_CAPACITY:
      'Сейчас нет места открыть ещё одну доску. Повторите вход позже.',
    BOARD_CONNECTION_REPLACED:
      'Эта доска открыта в другой вкладке или окне. Чтобы продолжить здесь, откройте её снова.',
    BOARD_CONNECTION_REPLACED_NAMED:
      'Доска „{boardName}“ открыта в другой вкладке или окне. Чтобы продолжить здесь, откройте её снова.',
    BOARD_CONNECTION_EXPIRED:
      'Подключение к доске завершено. Откройте доску снова, чтобы продолжить.',
    PROTOCOL_MISMATCH: 'Версия соединения изменилась. Обновите страницу.',
  },
  en: {
    BOARD_LIFECYCLE_STALE:
      'The board has changed. Refresh the list and confirm the action again.',
    BOARD_TRASH_FORBIDDEN: 'Trash is unavailable for this account.',
    BOARD_TRASH_NOT_FOUND:
      'This board is no longer available in your Trash. Refresh the list.',
    BOARD_TRASH_EXPIRED:
      'The restoration deadline has passed. Refresh the list.',
    BOARD_NOT_TRASHED: 'This board is no longer in Trash. Refresh the list.',
    BOARD_TRASH_CONFIRMATION_REQUIRED:
      'Refresh the list and confirm the action again.',
    BOARD_VISIBILITY_LOCKED:
      'Hiding can only be enabled when the board has no corresponding cards or votes.',
    PRESENTATION_FORBIDDEN: 'You cannot control the presentation.',
    PRESENTATION_ALREADY_ACTIVE:
      'A presentation is already active. End it first.',
    PRESENTATION_HAND_STALE:
      'The hand has changed. Try again after synchronization.',
    PRESENTATION_HAND_FORBIDDEN: 'This hand action is not available.',
    PRESENTATION_STALE:
      'The presentation changed. Wait for synchronization and try again.',
    PRESENTATION_TARGET_INVALID:
      'This card cannot be presented. Select a standalone card or a stack parent.',
    PRESENTATION_TARGET_LOCKED:
      'This card is being presented. End the presentation first.',
    EXPORT_FORBIDDEN:
      'Export is only available to participants of this retrospective.',
    EXPORT_NOT_CLOSED: 'Finish the retrospective before exporting its report.',
    EXPORT_STATE_CHANGED:
      'The board changed while preparing the report. Try exporting again.',
    EXPORT_TOO_LARGE: 'The report exceeds the size limit.',
    EXPORT_BUSY: 'Another report is being prepared. Please try again later.',
    EXPORT_TIMEOUT:
      'The report took too long to prepare. Please try again later.',
    EXPORT_UNAVAILABLE: 'Could not prepare the report. Please try again later.',
    VALIDATION_ERROR: 'Check the entered values.',
    USERNAME_EMPTY: 'Enter a valid username.',
    TIMER_INVALID_DURATION: 'Enter a whole number of minutes from 1 to 240.',
    TIMER_ALREADY_EXPIRED:
      'The timer has ended. Try changing the setting again.',
    LIKES_INVALID_LIMIT:
      'Enter a whole number of votes from 0 to 1000. Zero means unlimited.',
    COMMENT_TEXT_TOO_LONG: 'Comment text must not exceed 4000 characters.',
    BOARD_PASSWORD_TOO_LONG:
      'The board password must not exceed 72 UTF-8 bytes.',
    SERVER_ERROR: 'Could not complete the action. Please try again later.',
    AUTH_UNAUTHORIZED: 'Your session has ended. Please sign in again.',
    AUTH_OAUTH_FAILED:
      'Could not complete sign-in. Please try signing in again.',
    RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
    AVATAR_TOO_LARGE: 'The image is too large. Please choose a smaller file.',
    AVATAR_INVALID_IMAGE:
      'Could not read the image. Please choose PNG or JPEG.',
    AVATAR_DIMENSIONS: 'The image dimensions exceed the allowed limit.',
    COMMIT_UNKNOWN:
      'The action outcome could not be confirmed. Check the board before trying again.',
    BOARD_TRASH_CLEAR_CHANGED:
      'The contents of Trash changed. Check the list and confirm again.',
    BOARD_TRASH_CLEAR_UNKNOWN:
      'Could not confirm that Trash was emptied. Check its contents before trying again.',
    COMMAND_EXPIRED:
      'The retry window has expired. Refresh the board and check the action outcome.',
    COMMAND_ID_REUSED:
      'The action could not be safely retried. Refresh the board and check the outcome.',
    COMMAND_CLOCK_SKEW:
      'Could not synchronize time with the server. Refresh the page and try again.',
    COMMAND_CAPACITY: 'Too many actions. Please try again later.',
    COMMAND_BUSY: 'Wait for the current action to finish.',
    BOARD_NOT_JOINED: 'Reconnecting to the board. Try again once connected.',
    BOARD_CAPACITY:
      'There is currently no room to connect to this board. Try again later.',
    BOARD_CONCURRENT_CAPACITY:
      'There is currently no room to open another board. Try again later.',
    BOARD_CONNECTION_REPLACED:
      'This board was opened in another tab or window. Open it again to continue here.',
    BOARD_CONNECTION_REPLACED_NAMED:
      'Board “{boardName}” was opened in another tab or window. Open it again to continue here.',
    BOARD_CONNECTION_EXPIRED:
      'Your board connection has ended. Open the board again to continue.',
    PROTOCOL_MISMATCH: 'The connection version has changed. Refresh the page.',
  },
};
export function t(key) {
  const lang = locale.value;
  if (key.startsWith('app.aiSummary.'))
    return aiSummaryMessages[lang]?.[key.slice(14)] ?? key;
  if (key.startsWith('app.preferences.'))
    return preferencesMessages[lang]?.[key.slice(16)] ?? key;
  if (key.startsWith('app.analytics.'))
    return analyticsMessages[lang]?.[key.slice(14)] ?? key;
  if (key.startsWith('app.series.'))
    return retroSeriesMessages[lang]?.[key.slice(11)] ?? key;
  if (key.startsWith('errors.') && retroSeriesErrors[lang]?.[key.slice(7)])
    return retroSeriesErrors[lang][key.slice(7)];
  if (key.startsWith('app.actionItems.'))
    return (
      key
        .slice(16)
        .split('.')
        .reduce((value, part) => value?.[part], actionItemMessages[lang]) ?? key
    );
  if (key.startsWith('errors.') && actionItemErrors[lang]?.[key.slice(7)])
    return actionItemErrors[lang][key.slice(7)];
  if (key.startsWith('errors.') && clientErrors[lang]?.[key.slice(7)])
    return clientErrors[lang][key.slice(7)];
  if (key.startsWith('app.')) {
    const parts = key.slice(4).split('.');
    const get = (dict) => parts.reduce((value, part) => value?.[part], dict);
    return get(extra[lang]) ?? get(extra.en) ?? key;
  }
  const get = (dict) =>
    key.split('.').reduce((value, part) => value?.[part], dict);
  return get(lang === 'ru' ? ru : en) ?? get(en) ?? key;
}
watch(
  locale,
  (lang) => {
    document.documentElement.lang = lang;
    document.cookie = `lang=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
  },
  { immediate: true },
);
export function formatDate(date) {
  return formatInstant(date, locale.value, { dateStyle: 'medium' });
}
