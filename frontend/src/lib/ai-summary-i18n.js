export const aiSummaryMessages = {
  ru: {
    embedding: 'Эмбеддинги',
    emptyProfiles: 'У вас пока нет личных ИИ-профилей.',
    purpose: 'Назначение',
    operationSummary: 'ИИ-сводки',
    operationEmbedding: 'Аналитика серии · векторизация карточек',
    operationGenerative: 'Аналитика серии · подготовка отчёта',
    requestAnalyticsScope:
      'Владелец подключения может разрешить вам этот этап анализа ваших серий и задать число запусков.',
    yourEmbeddingProfile: 'Ваш профиль для векторизации',
    configureEmbeddingBeforeSharing:
      'Для этого запроса нужен профиль для векторизации с выбранной моделью.',
    allowAnalyticsConditions:
      'Получатель сможет использовать это подключение для указанного этапа в своих сериях. Расходы провайдера относятся к вашему счёту. Доступ можно отозвать. Расширение лимита или смена подключения требуют нового запроса.',

    requestConnection: 'Запросить подключение',
    requestScope:
      'Владелец подключения сможет разрешить вам запускать ИИ-сводки на ваших завершённых досках и выбрать число запусков.',
    sharingOwner: 'Владелец подключения',
    choosePerson: 'Выберите пользователя',
    enterPersonId: 'Указать ID другого пользователя',
    personId: 'ID пользователя',
    askForId: 'Попросите владельца скопировать свой ID в шапке профиля.',
    sendRequest: 'Отправить запрос',
    requestSent: 'Запрос на подключение отправлен',
    alreadyRequested:
      'Вы уже отправили запрос этому пользователю. Ответ появится в вашем профиле.',
    recipientsFailed:
      'Не удалось загрузить участников доски. Вы можете указать ID пользователя.',
    incomingCount: 'Профиль · входящие запросы на ИИ-подключение: {count}',
    ownProfilesTitle: 'Мои ИИ-профили',
    delegatedCount: 'Делегирован: {count}',
    manageAccess: 'Доступы',
    profileAccessTitle: 'Доступ к ИИ-профилю',
    profileAccessLabel: 'Профиль:',
    pendingRequestsCount: 'Запросы: {count}',
    receivedProfiles: 'Предоставленные профили',
    grantUsage: 'Использовано: {used} из {limit}',
    usedRuns: 'Использовано',
    usedOutOfLimit: '{used} из {limit}',
    noPendingRequests: 'Новых запросов нет.',
    noProfileAccess: 'Действующих разрешений нет.',
    myIdLabel: 'Мой ID:',
    incomingSharing: 'Запросы',
    incomingSharingHint:
      'Пользователи ниже запросили доступ к вашим ИИ-профилям.',
    sharingReadFailed: 'Не удалось обновить запросы и разрешения.',
    copyId: 'Скопировать ID',
    idCopied: 'ID скопирован',
    delegatedProfileOwner: 'Делегирован ({name})',
    routeQuotaRemaining: 'Квота: {remaining}',
    routeQuotaExhausted: 'Квота: исчерпана',
    shareProfile: 'Предоставить подключение',
    shareShort: 'Разрешить',
    declineRequest: 'Отклонить запрос',
    declineShort: 'Отклонить',
    revokeAccess: 'Отозвать доступ',
    revokeShort: 'Отозвать',
    grantAccess: 'Разрешить запуски',
    accessGranted: 'Доступ к подключению предоставлен',
    requestDeclined: 'Запрос отклонён',
    accessRevoked: 'Доступ к подключению отозван',
    accessRecipient: 'Получатель доступа',
    yourProfile: 'Ваш генеративный профиль',
    configureBeforeSharing:
      'Для этого запроса нужен генеративный профиль с выбранной моделью.',
    allowedRuns: 'Число запусков',
    allowConditions:
      'Получатель сможет вручную создавать сводки на своих завершённых досках. Провайдер может списать средства с вашего счёта за каждый запуск. Вы можете отозвать доступ в любой момент. Для пополнения лимита или смены подключения нужен новый запрос.',
    revokeConditions:
      'Получатель потеряет все оставшиеся запуски через этот профиль. Провайдер может списать средства за уже отправленный запрос.',
    recipientNotFound:
      'Укажите ID другого пользователя с постоянной учётной записью.',
    sharingChanged: 'Состояние запроса изменилось. Проверьте текущий статус.',
    sharingUnavailable:
      'Это разрешение больше недоступно. Запросите подключение снова.',
    sharingLimit:
      'Запуски по этому разрешению закончились. Для пополнения отправьте новый запрос.',
    modelChangeRevokesAccess:
      'Изменение модели приведет к отзыву всех предоставленных доступов к этому профилю',
    profilesTitle: 'ИИ-профили',
    providerChangedKey:
      'Провайдер изменился. При сохранении прежний API-ключ будет удалён.',
    providerChangedRequiredKey:
      'Провайдер изменился. При сохранении прежний API-ключ будет заменён. Введите ключ нового провайдера.',
    profileKeyRequired: 'Для этого подключения нужен API-ключ.',
    createProfile: 'Новый профиль',
    editProfile: 'Редактировать профиль',
    profileName: 'Название профиля',
    profileType: 'Тип профиля',
    generative: 'Генеративный',
    embeddingUnavailable: 'Эмбеддинги — пока недоступно',
    profileDefault: 'По умолчанию',
    saveProfile: 'Сохранить профиль',
    defaultProfileSwitch: 'Профиль по умолчанию',
    deleteProfileTitle: 'Удалить профиль «{name}»?',
    profileDeleted: 'ИИ-профиль удалён',
    emptyGenerative: 'У вас пока нет личных профилей для генерации.',
    chooseProfile: 'Выберите подключение',
    systemChoice: 'Системный профиль',
    personalChoice: 'Личный профиль',
    noGenerativeRoute: 'Нет доступного подключения для генерации.',
    profileModelMissing: 'Для профиля не задана модель',
    profileMissing: 'Профиль больше недоступен. Проверьте список подключений.',
    profileTypeMismatch: 'Этот тип профиля не подходит для операции.',
    title: 'ИИ-сводка',
    editResult: 'Редактировать ИИ-сводку',
    saveEdit: 'Сохранить',
    saveFreshnessHint: 'Сохранение подтверждает актуальность сводки.',
    confirmFreshness: 'Подтвердить актуальность',
    reloadBoardData: 'Обновить данные доски',
    freshnessReloaded:
      'Данные доски обновлены. Проверьте сводку перед повторным действием.',
    freshnessChanged:
      'Данные доски изменились. Обновите данные доски, проверьте сводку и повторите действие.',
    freshnessUnavailable:
      'Не удалось проверить данные доски. Сохранение с подтверждением актуальности недоступно. Обновите приложение и повторите попытку.',
    freshnessRecovery:
      'Результат подтверждения пока неизвестен. Проверьте его или повторите тот же запрос. Новая генерация не запускается.',
    cancelEdit: 'Отмена',
    manuallyEdited: 'Изменено вручную',
    revert: 'Вернуть ИИ-оригинал',
    revertTitle: 'Вернуть исходную ИИ-сводку?',
    revertMessage:
      'Ручные изменения и подтверждение актуальности будут сброшены. Сохранится исходный ответ ИИ с исходной проверкой актуальности. Это действие нельзя отменить.',
    discardTitle: 'Не сохранять изменения?',
    discardMessage: 'Несохранённые изменения будут потеряны.',
    discardUnknown:
      'Результат сохранения пока неизвестен. Закрытие удалит черновик и возможность повторить этот запрос. Уже принятое сервером сохранение останется в силе.',
    discard: 'Не сохранять',
    editRecovery:
      'Результат запроса пока неизвестен. Проверьте его или повторите тот же запрос. Черновик сохранён в этом окне.',
    editorText: 'Редактируемая сводка',
    codeText: 'Исходный текст сводки',
    formatting: 'Форматирование сводки',
    paragraph: 'Абзац',
    heading: 'Заголовок',
    bold: 'Жирный',
    bulletList: 'Маркированный список',
    orderedList: 'Нумерованный список',
    undo: 'Отменить изменение',
    redo: 'Повторить изменение',
    codeMode: 'Как код',
    visualMode: 'Визуально',
    literalHint:
      'Исходный текст остаётся обычным текстом, пока вы не примените форматирование.',
    documentInvalid:
      'Не удалось сохранить такое форматирование или превышен размер сводки. Изменения остались в редакторе. Упростите их или отмените последнее действие.',
    resultMissing:
      'Сохранённой сводки больше нет. Ваш черновик остался в редакторе.',
    settings: 'ИИ-настройки',
    deleteResult: 'Удалить ИИ-сводку',
    showCurrent: 'Показать текущее состояние',
    deleteExpired:
      'Срок восстановления запроса удаления истёк. Можно показать текущее состояние без повторного удаления.',
    deleteConfirmTitle: 'Удалить сохранённую ИИ-сводку?',
    deleteConfirmMessage:
      'Сохранённая ИИ-сводка будет удалена и перестанет включаться в новые отчёты. Использованная квота не возвращается. Новая генерация не запускается.',
    deleteRecovery:
      'Результат удаления пока неизвестен. Проверьте запрос или повторите тот же запрос. Новый запрос удаления автоматически не создаётся.',
    resultChanged:
      'Сохранённая сводка изменилась. Ваш черновик остался в редакторе. Проверьте текущее состояние перед новым действием.',
    settingsHint: 'Настройки подключения для ИИ-функций.',
    disabled: 'ИИ-сводка отключена администратором',
    source: 'Подключение к ИИ',
    server: 'Настройки сервера',
    personal: 'Мои настройки',
    provider: 'Провайдер',
    model: 'Модель',
    modelStep: 'Выбор модели',
    saveConnection: 'Сохранить подключение',
    saveModel: 'Сохранить модель',
    modelCatalog: 'Список моделей',
    searchModels: 'Поиск моделей',
    manualModel: 'Задать вручную',
    refreshModels: 'Обновить список',
    noModels: 'Модели не найдены. ID можно задать вручную.',
    modelHint:
      'Сохраните модель, чтобы использовать личное подключение для генерации. Можно указать ID вручную.',
    saveConnectionFirst: 'Сначала сохраните изменения подключения.',
    accountChangedKey:
      'Account ID изменён. Для нового аккаунта может потребоваться другой API-ключ.',
    endpointChangedKey:
      'Endpoint изменён. Для нового адреса может потребоваться другой API-ключ.',
    loadingModels: 'Загружается список моделей…',
    catalogUnavailable:
      'Список моделей недоступен. Укажите ID вручную или обновите список.',
    catalogRateLimited:
      'Список пока нельзя обновить. Можно задать модель вручную и повторить обновление позже.',
    catalogPartial:
      'Показана часть моделей. Нужный ID также можно задать вручную.',

    endpoint: 'Endpoint',
    account: 'Cloudflare Account ID',
    authentication: 'Авторизация',
    keyAuth: 'API-ключ',
    noAuth: 'Без ключа (если разрешено сервером)',
    key: 'API-ключ',
    keySaved: 'Ключ сохранён',
    keyMissing: 'Ключ не сохранён',
    replaceKey: 'Заменить ключ',
    setKey: 'Установить ключ',
    removeKey: 'Удалить ключ',
    deleteKeyTitle: 'Удалить API-ключ?',
    deleteKeyMessage:
      'Сохранённый API-ключ будет удалён сразу. Настройки подключения и несохранённые изменения останутся. Для подключения с ключом потребуется новый API-ключ.',
    keyRemoved: 'API-ключ удалён',
    keyInput: 'Новый API-ключ',
    connection: 'Соединение',
    direct: 'Напрямую',
    directForbidden: 'Напрямую (запрещено)',
    global_proxy: 'Глобальный прокси',
    connectionHint: 'Прямое подключение запрещено настройками сервера.',
    saveSettings: 'Сохранить ИИ-настройки',
    resetDraft: 'Отменить изменения',
    deleteOverride: 'Удалить личные ИИ-настройки и ключ',
    deleteSettingsTitle: 'Удаление ИИ-настроек',
    deleteSettingsMessage:
      'Вы собираетесь удалить персональные настройки ИИ-интеграций и сохранённый API-ключ. Дальнейшие запросы будут использовать серверный маршрут, если он доступен, с учётом действующей квоты. Режим соединения сохранится.',
    deleteHint:
      'Режим соединения сохранится. Следующие запросы используют серверный маршрут, если он доступен.',
    savedSettings: 'ИИ-настройки сохранены',
    conflict:
      'ИИ-настройки изменились в другой вкладке. Сверьте текущие значения; ключ нужно ввести заново.',
    reloadSettings: 'Загрузить текущие настройки',
    cryptoUnavailable:
      'Хранилище ключей недоступно. Обратитесь к администратору.',
    routeUnavailable:
      'Маршрут пока недоступен. Проверьте настройки и разрешения установки.',
    create: 'Создать ИИ-сводку',
    regenerate: 'Создать заново',
    confirmTitle: 'Создать ИИ-сводку?',
    confirm: 'Передать данные и создать',
    refresh: 'Обновить состояние',
    noResult: 'Сохранённой ИИ-сводки пока нет.',
    queued: 'В очереди',
    pending: 'Генерация',
    complete: 'Готова',
    stale: 'Устарела',
    queueHint: 'Запрос сохранён. До начала обработки его можно отменить.',
    pendingHint: 'Сводка готовится. Можно закрыть окно. Отмена уже недоступна.',
    freezeHint:
      'После создания запроса на ИИ-сводку доску нельзя переоткрыть до завершения выполнения или отмены запроса.',
    cancelJob: 'Отменить запрос',
    deadline:
      'Если запрос не завершится до {date}, он будет остановлен. Для новой попытки создайте запрос заново.',
    nextAttempt: 'Следующая попытка',
    generated: 'Создана',
    resultHint: 'ИИ-сводка: проверьте выводы.',
    staleHint:
      'С момента создания сводки данные на доске изменились. Устаревшая версия не будет включена в экспорт.',
    oldResult: 'Предыдущая сохранённая сводка',
    previousResult: 'Предыдущая сводка',
    savedText: 'Текст сохранённой сводки',
    scrollMore: 'Прокрутите, чтобы прочитать дальше',
    jobFailed: 'Не удалось создать ИИ-сводку',
    jobCancelled: 'Запрос отменён',
    jobExpired: 'Срок запроса истёк',
    jobStopped: 'Генерация остановлена',
    failedRead:
      'Не удалось обновить состояние. Последние данные могут быть неактуальны.',
    unavailable:
      'ИИ-сводка недоступна. Повторите запрос или проверьте настройки.',
    emptyBoard: 'На доске нет карточек для анализа.',
    recipient: 'Адрес сервиса',
    downstreamRecipientHint:
      'Фактический обработчик запроса определяется выбранным сервисом.',
    data: 'Данные',
    dataScope: 'Карточки, стопки, колонки, число голосов и комментариев.',
    privacy:
      'Авторство, список участников, тексты комментариев и созданные задачи не передаются. Имена и другие персональные данные могут быть в самих текстах карточек.',
    disclosure:
      'После подтверждения запроса указанные выше данные ретроспективы будут переданы указанному сервису.',
    routeOwner: 'Владелец профиля',
    ownerSystem: 'Система',
    ownerYou: 'Вы',
    quotaLabel: 'Квота',
    quotaExhausted: 'Исчерпана',
    quotaRemaining: 'Осталось сегодня: {remaining}',
    quotaNotApplicable: 'Не применяется',
    quotaUnlimited: 'Без лимита',
    noAuthCost:
      'Маршрут не использует API-ключ. Возможные расходы и ограничения определяются настроенным сервисом.',
    cost: 'Запрос может расходовать квоту сервиса и средства владельца API-ключа.',
    nextAvailable: 'Следующая генерация будет доступна с {time}',
    applicationZone: 'Часовой пояс приложения',
    recovery:
      'Результат отправки пока неизвестен. Новый запрос автоматически не создаётся.',
    checkAgain: 'Проверить снова',
    retrySame: 'Повторить тот же запрос',
    newRequest: 'Новый запрос с новым подтверждением',
    previewExpired:
      'Срок подтверждения истёк. Нажмите «Повторить», затем подтвердите передачу данных.',
    confirmationChanged:
      'Условия запроса изменились. Проверьте подключение и подтвердите передачу данных заново.',
    exportIncluded: 'В отчёт будет включена сохранённая актуальная ИИ-сводка.',
    exportStale: 'Устаревшая ИИ-сводка не включена в отчёт.',
    openOnlyClosed: 'Новая генерация будет доступна после завершения ретро.',
    noop: 'Настройки не изменились',
    configuring: 'Настроить в профиле',
    createAiProfileLink: 'Создать ИИ-профиль',
    working: 'Выполняется…',
    loading: 'Загрузка…',
    tokenParameter: 'Параметр бюджета модели',
    cancelTooLate: 'Генерация уже началась, отмена недоступна.',
    quotaDenied: 'Суточная квота исчерпана',
    checkSettings: 'Проверьте настройки провайдера и разрешённый маршрут.',
  },
  en: {
    embedding: 'Embedding',
    emptyProfiles: 'You do not have any personal AI profiles yet.',
    purpose: 'Purpose',
    operationSummary: 'AI summaries',
    operationEmbedding: 'Series analytics · card embeddings',
    operationGenerative: 'Series analytics · report generation',
    requestAnalyticsScope:
      'The connection owner can allow this stage of analysis for your own series and choose how many runs to grant.',
    yourEmbeddingProfile: 'Your embedding profile',
    configureEmbeddingBeforeSharing:
      'This request needs an embedding profile with a model selected.',
    allowAnalyticsConditions:
      'The requester can use this connection for the indicated stage on their own series. Your provider may charge your account. You can revoke access. A higher limit or a different connection requires a new request.',

    requestConnection: 'Request a connection',
    requestScope:
      'The connection owner can let you generate AI summaries on your completed boards and choose how many runs to allow.',
    sharingOwner: 'Connection owner',
    choosePerson: 'Choose a person',
    enterPersonId: 'Enter another user’s ID',
    personId: 'User ID',
    askForId: 'Ask the owner to copy their ID from the top of their profile.',
    sendRequest: 'Send request',
    requestSent: 'Connection request sent',
    alreadyRequested:
      'You have already asked this person. Their response will appear in your profile.',
    recipientsFailed: 'Could not load board members. You can enter a user ID.',
    incomingCount: 'Profile · incoming AI connection requests: {count}',
    ownProfilesTitle: 'My AI profiles',
    delegatedCount: 'Shared: {count}',
    manageAccess: 'Access',
    profileAccessTitle: 'AI profile access',
    profileAccessLabel: 'Profile:',
    pendingRequestsCount: 'Requests: {count}',
    receivedProfiles: 'Profiles shared with me',
    grantUsage: 'Used: {used} of {limit}',
    usedRuns: 'Used',
    usedOutOfLimit: '{used} of {limit}',
    noPendingRequests: 'No pending requests.',
    noProfileAccess: 'No active grants.',
    myIdLabel: 'My ID:',
    incomingSharing: 'Requests',
    incomingSharingHint:
      'The users below have requested access to your AI profiles.',
    sharingReadFailed: 'Could not refresh requests and permissions.',
    copyId: 'Copy ID',
    idCopied: 'ID copied',
    delegatedProfileOwner: 'Delegated ({name})',
    routeQuotaRemaining: 'Quota: {remaining}',
    routeQuotaExhausted: 'Quota: exhausted',
    shareProfile: 'Share a connection',
    shareShort: 'Share',
    declineRequest: 'Decline request',
    declineShort: 'Decline',
    revokeAccess: 'Revoke access',
    revokeShort: 'Revoke',
    grantAccess: 'Allow runs',
    accessGranted: 'Connection access granted',
    requestDeclined: 'Request declined',
    accessRevoked: 'Connection access revoked',
    accessRecipient: 'Access recipient',
    yourProfile: 'Your generative profile',
    configureBeforeSharing:
      'This request needs a generative profile with a model selected.',
    allowedRuns: 'Number of runs',
    allowConditions:
      'The recipient can manually generate summaries on completed boards they own. Your provider may charge your account for each run. You can revoke access at any time. More runs or a different connection require a new request.',
    revokeConditions:
      'The recipient will lose all remaining runs through this profile. Your provider may still charge for a request already sent.',
    recipientNotFound: 'Enter the ID of another user with a permanent account.',
    sharingChanged: 'This request has changed. Check its current status.',
    sharingUnavailable:
      'This permission is no longer available. Request the connection again.',
    sharingLimit:
      'This permission has no runs left. Send a new request for more runs.',
    modelChangeRevokesAccess:
      'Changing the model will revoke all access granted to this profile.',
    profilesTitle: 'AI profiles',
    providerChangedKey:
      'The provider has changed. The previously saved API key will be removed when you save.',
    providerChangedRequiredKey:
      'The provider has changed. Saving will replace the previous API key. Enter a key for the new provider.',
    profileKeyRequired: 'This connection requires an API key.',
    createProfile: 'New profile',
    editProfile: 'Edit profile',
    profileName: 'Profile name',
    profileType: 'Profile type',
    generative: 'Generative',
    embeddingUnavailable: 'Embedding — unavailable',
    profileDefault: 'Default',
    saveProfile: 'Save profile',
    defaultProfileSwitch: 'Default profile',
    deleteProfileTitle: 'Delete profile “{name}”?',
    profileDeleted: 'AI profile deleted',
    emptyGenerative: 'You have no personal generation profiles yet.',
    chooseProfile: 'Choose a connection',
    systemChoice: 'System profile',
    personalChoice: 'Personal profile',
    noGenerativeRoute: 'No connection is available for generation.',
    profileModelMissing: 'No model is set for this profile',
    profileMissing:
      'This profile is no longer available. Review the connections.',
    profileTypeMismatch: 'This profile type cannot be used for this operation.',
    title: 'AI Summary',
    editResult: 'Edit summary',
    saveEdit: 'Save',
    saveFreshnessHint: 'Saving confirms that the summary is up to date.',
    confirmFreshness: 'Confirm freshness',
    reloadBoardData: 'Reload board data',
    freshnessReloaded:
      'Board data reloaded. Review the summary before trying again.',
    freshnessChanged:
      'Board data changed. Reload board data, review the summary and try again.',
    freshnessUnavailable:
      'Board data could not be verified. Saving with freshness confirmation is unavailable. Update the application and try again.',
    freshnessRecovery:
      'The confirmation outcome is still unknown. Check it or retry the same request. No new generation will start.',
    cancelEdit: 'Cancel',
    manuallyEdited: 'Manually edited',
    revert: 'Restore AI original',
    revertTitle: 'Restore the original AI summary?',
    revertMessage:
      'Manual changes and freshness confirmation will be reset. The original AI response and its original freshness check will be restored. This action cannot be undone.',
    discardTitle: 'Discard changes?',
    discardMessage: 'Your unsaved changes will be lost.',
    discardUnknown:
      'The save outcome is still unknown. Closing discards the draft and the ability to retry this request. A save already accepted by the server remains in effect.',
    discard: 'Discard',
    editRecovery:
      'The request outcome is still unknown. Check it or retry the same request. Your draft remains in this window.',
    editorText: 'Editable summary',
    codeText: 'Summary source text',
    formatting: 'Summary formatting',
    paragraph: 'Paragraph',
    heading: 'Heading',
    bold: 'Bold',
    bulletList: 'Bullet list',
    orderedList: 'Numbered list',
    undo: 'Undo',
    redo: 'Redo',
    codeMode: 'As code',
    visualMode: 'Visual',
    literalHint: 'The original stays plain text until you apply formatting.',
    documentInvalid:
      'This formatting cannot be saved, or the summary is too large. Your changes remain in the editor. Simplify them or undo the last change.',
    resultMissing:
      'The saved summary no longer exists. Your draft remains in the editor.',
    settings: 'AI settings',
    deleteResult: 'Delete AI Summary',
    showCurrent: 'Show current state',
    deleteExpired:
      'The deletion recovery window expired. You can show the current state without repeating the deletion.',
    deleteConfirmTitle: 'Delete the saved AI Summary?',
    deleteConfirmMessage:
      'The saved summary will be deleted and excluded from new reports. Used quota is not refunded. No new generation will start.',
    deleteRecovery:
      'The deletion result is unknown. Check the request or retry the same request. No new deletion request is created automatically.',
    resultChanged:
      'The saved summary changed. Your draft remains in the editor. Check the current result before another action.',
    settingsHint: 'Connection settings for AI features.',
    disabled: 'AI Summary is disabled by the administrator',
    source: 'AI connection',
    server: 'Server settings',
    personal: 'My settings',
    provider: 'Provider',
    model: 'Model',
    modelStep: 'Model selection',
    saveConnection: 'Save connection',
    saveModel: 'Save model',
    modelCatalog: 'Model list',
    searchModels: 'Search models',
    manualModel: 'Enter manually',
    refreshModels: 'Refresh list',
    noModels: 'No models found. You can enter an ID manually.',
    modelHint:
      'Save a model to use your personal connection for generation. You can enter its ID manually.',
    saveConnectionFirst: 'Save the connection changes first.',
    accountChangedKey:
      'Account ID changed. The new account may require a different API key.',
    endpointChangedKey:
      'Endpoint changed. The new address may require a different API key.',
    loadingModels: 'Loading models…',
    catalogUnavailable:
      'The model list is unavailable. Enter an ID manually or refresh the list.',
    catalogRateLimited:
      'The list cannot be refreshed yet. You can enter a model manually and try refreshing later.',
    catalogPartial:
      'Only some models are listed. You can also enter the required ID manually.',

    endpoint: 'Endpoint',
    account: 'Cloudflare Account ID',
    authentication: 'Authentication',
    keyAuth: 'API key',
    noAuth: 'No key (if allowed by the server)',
    key: 'API key',
    keySaved: 'Key saved',
    keyMissing: 'No key saved',
    replaceKey: 'Replace key',
    setKey: 'Set API key',
    removeKey: 'Delete key',
    deleteKeyTitle: 'Delete API key?',
    deleteKeyMessage:
      'The saved API key will be deleted immediately. Connection settings and unsaved changes will be kept. A connection that uses a key will need a new API key.',
    keyRemoved: 'API key deleted',
    keyInput: 'New API key',
    connection: 'Connection',
    direct: 'Direct',
    directForbidden: 'Direct (disabled by server)',
    global_proxy: 'Global proxy',
    connectionHint: 'Direct connections are disabled by the server settings.',
    saveSettings: 'Save AI settings',
    resetDraft: 'Discard changes',
    deleteOverride: 'Delete personal AI settings and key',
    deleteSettingsTitle: 'Delete AI settings',
    deleteSettingsMessage:
      'Your personal AI integration settings and saved API key will be deleted. New requests will use the server route, if available, subject to its current quota. The connection mode will be kept.',
    deleteHint:
      'The connection mode is kept. New requests use the server route if available.',
    savedSettings: 'AI settings saved',
    conflict:
      'AI settings changed in another tab. Review the current values and enter the key again.',
    reloadSettings: 'Load current settings',
    cryptoUnavailable: 'Key storage is unavailable. Contact the administrator.',
    routeUnavailable:
      'The route is not available yet. Check your settings and installation policy.',
    create: 'Create AI Summary',
    regenerate: 'Create again',
    confirmTitle: 'Create AI Summary?',
    confirm: 'Send data and create',
    refresh: 'Refresh status',
    noResult: 'There is no saved AI summary yet.',
    queued: 'Queued',
    pending: 'Generating',
    complete: 'Ready',
    stale: 'Outdated',
    queueHint:
      'The request is saved. You can cancel it before processing starts.',
    pendingHint:
      'The summary is being prepared. You can close this window. Cancellation is no longer available.',
    freezeHint:
      'After an AI Summary request is created, the board cannot be reopened until the request finishes or is cancelled.',
    cancelJob: 'Cancel request',
    deadline:
      'If the request has not finished by {date}, it will be stopped. Create a new request to try again.',
    nextAttempt: 'Next attempt',
    generated: 'Generated',
    resultHint: 'AI summary: review its conclusions.',
    staleHint: 'Source data changed. This summary is excluded from exports.',
    oldResult: 'Previous saved summary',
    previousResult: 'Previous summary',
    savedText: 'Saved summary text',
    scrollMore: 'Scroll to read more',
    jobFailed: 'Could not create AI Summary',
    jobCancelled: 'Request cancelled',
    jobExpired: 'Request expired',
    jobStopped: 'Generation stopped',
    failedRead: 'Could not refresh status. The last data may be outdated.',
    unavailable:
      'AI Summary is unavailable. Retry the request or check your settings.',
    emptyBoard: 'This board has no cards to analyze.',
    recipient: 'Service address',
    downstreamRecipientHint:
      'The selected service determines which system processes the request.',
    data: 'Data',
    dataScope: 'Cards, groups, columns, vote counts and comment counts.',
    privacy:
      'Authorship, the participant list, comment text and created tasks are not sent. Card text itself may contain names or other personal data.',
    disclosure:
      'After you confirm the request, the retrospective data listed above will be sent to the specified service.',
    routeOwner: 'Profile owner',
    ownerSystem: 'System',
    ownerYou: 'You',
    quotaLabel: 'Quota',
    quotaExhausted: 'Exhausted',
    quotaRemaining: '{remaining} remaining today',
    quotaNotApplicable: 'Not applicable',
    quotaUnlimited: 'Unlimited',
    noAuthCost:
      'This route uses no API key. The configured service determines any costs and limits.',
    cost: 'The request may use the service quota and the API key owner’s funds.',
    nextAvailable: 'You can generate again starting {time}',
    applicationZone: 'Application time zone',
    recovery:
      'The request outcome is still unknown. No new request is created automatically.',
    checkAgain: 'Check again',
    retrySame: 'Retry the same request',
    newRequest: 'New request with fresh confirmation',
    previewExpired:
      'Confirmation expired. Select “Try again”, then confirm sending the data.',
    confirmationChanged:
      'The request details changed. Review the connection and confirm sending the data again.',
    exportIncluded: 'The report will include the current saved AI summary.',
    exportStale: 'The outdated AI summary is excluded from the report.',
    openOnlyClosed:
      'You will be able to generate a new summary after the retro ends.',
    noop: 'Settings are unchanged',
    configuring: 'Configure in profile',
    createAiProfileLink: 'Create an AI profile',
    working: 'Working…',
    loading: 'Loading…',
    tokenParameter: 'Model budget parameter',
    cancelTooLate:
      'Generation has already started. Cancellation is unavailable.',
    quotaDenied: 'Daily quota exhausted',
    checkSettings: 'Check the provider settings and permitted route.',
  },
};

export function aiErrorMessage(code, t) {
  const sharingError = {
    AI_SHARING_RECIPIENT_NOT_FOUND: 'recipientNotFound',
    AI_SHARING_NOT_FOUND: 'sharingUnavailable',
    AI_SHARING_STATE_CHANGED: 'sharingChanged',
    AI_SHARING_UNAVAILABLE: 'sharingUnavailable',
    AI_SHARING_LIMIT_EXCEEDED: 'sharingLimit',
  }[code];
  if (sharingError) return t('app.aiSummary.' + sharingError);
  if (code === 'AI_PROFILE_KEY_REQUIRED')
    return t('app.aiSummary.profileKeyRequired');
  if (code === 'AI_PROFILE_KEY_CHANGE_REQUIRED')
    return t('app.aiSummary.providerChangedKey');
  if (code === 'AI_PROFILE_VERSION_CONFLICT')
    return t('app.aiSummary.conflict');
  if (code === 'AI_PROFILE_NOT_FOUND') return t('app.aiSummary.profileMissing');
  if (code === 'AI_PROFILE_TYPE_MISMATCH')
    return t('app.aiSummary.profileTypeMismatch');
  if (code === 'AI_EMPTY_BOARD') return t('app.aiSummary.emptyBoard');
  if (code === 'AI_SOURCE_CHANGED') return t('app.aiSummary.freshnessChanged');
  if (code === 'AI_FRESHNESS_UNAVAILABLE')
    return t('app.aiSummary.freshnessUnavailable');
  if (code === 'AI_DOCUMENT_INVALID') return t('app.aiSummary.documentInvalid');
  if (code === 'AI_RESULT_NOT_FOUND') return t('app.aiSummary.resultMissing');
  if (code === 'AI_MODEL_REQUIRED') return t('app.aiSummary.modelHint');
  if (code === 'AI_RESULT_CHANGED') return t('app.aiSummary.resultChanged');
  if (code === 'AI_GENERATION_ACTIVE') return t('app.aiSummary.freezeHint');
  const key =
    code === 'AI_DAILY_QUOTA_EXCEEDED'
      ? 'quotaDenied'
      : code === 'AI_ALREADY_STARTED'
        ? 'cancelTooLate'
        : code === 'AI_CONFIRMATION_CHANGED'
          ? 'confirmationChanged'
          : code === 'AI_DISABLED'
            ? 'disabled'
            : code === 'AI_CRYPTO_UNAVAILABLE'
              ? 'cryptoUnavailable'
              : code === 'AI_NOT_CLOSED'
                ? 'openOnlyClosed'
                : [
                      'AI_ROUTE_UNAVAILABLE',
                      'AI_ENDPOINT_FORBIDDEN',
                      'AI_TRANSPORT_FORBIDDEN',
                      'AI_CREDENTIAL_INVALID',
                      'AI_MODEL_LIMIT',
                    ].includes(code)
                  ? 'checkSettings'
                  : 'unavailable';
  return t(`app.aiSummary.${key}`);
}
