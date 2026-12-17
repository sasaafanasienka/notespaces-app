/**
 * Слой пользовательского копирайта (i18n-ready).
 *
 * Здесь живут только строки, которые видит человек: подписи, заголовки,
 * плейсхолдеры, тексты ошибок и доступности. Ни React, ни `shared/ui`, ни
 * моделей здесь нет — объект можно импортировать и в компонент, и в чистую
 * модель, и в тест. Это делает будущую локализацию заменой одного словаря, а не
 * поиском строк по всему приложению.
 *
 * Множественное число в английском — это 1/other, поэтому счётчики оформлены
 * функциями (`notes.total(count)`), а не склейкой числа с существительным на
 * месте. Имена ключей описывают смысл, а не исходный русский текст.
 */

/** Английская форма числа: единственное или общее. */
function pluralEn(count: number, one: string, other: string): string {
  return count === 1 ? one : other;
}

export const COPY = {
  common: {
    back: 'Back',
    cancel: 'Cancel',
    close: 'Close',
    retry: 'Retry',
    refresh: 'Refresh',
    refreshAgain: 'Refresh again',
    save: 'Save',
    saving: 'Saving…',
    create: 'Create',
    creating: 'Creating…',
    delete: 'Delete',
    deleting: 'Deleting…',
    restore: 'Restore',
    restoring: 'Restoring…',
    collapse: 'Collapse',
    menu: 'Menu',
    code: 'Code',
    version: 'version',
    unknownReason: 'reason unknown',
    yes: 'Yes',
    no: 'No',
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    connection: (label: string): string => `Connection: ${label}`,
    errorCode: (code: string): string => `Code: ${code}`,
  },

  auth: {
    signInTitle: 'Sign in to NoteSpaces',
    signInCaption:
      'Sign in to your account. Your data stays on the device and is available offline after sign-in.',
    registerTitle: 'Create a NoteSpaces account',
    registerCaption:
      'Create an account. Your data stays on the device and is available offline after registration.',
    signIn: 'Sign in',
    signingIn: 'Signing in…',
    noAccount: 'No account?',
    register: 'Create account',
    registering: 'Creating account…',
    alreadyHaveAccount: 'Already have an account?',
    email: 'Email',
    password: 'Password',
    passwordPlaceholder: 'Password',
    invalidCredentials: 'Incorrect email or password.',
    accountExists: 'An account with this email already exists.',
    network: 'No network. Check your connection and try again.',
    genericSignIn: 'Could not sign in. Try again later.',
    genericRegister: 'Could not create the account. Try again later.',
    emailRequired: 'Enter your email.',
    emailInvalid: 'Email must contain exactly one @ and no spaces.',
    passwordRequired: 'Enter your password.',
    invalidFieldsPrefix: 'Check the fields:',
  },

  session: {
    degradedNotice:
      'No connection — only saved data is available. Changes are disabled until the connection returns.',
    signOut: 'Sign out',
    signingOut: 'Signing out…',
    confirmSignOutQuestion: 'Sign out and delete data from this device?',
    confirmSignOut: 'Confirm sign-out',
    signOutError: 'Some data could not be deleted. Try signing out again.',
  },

  notes: {
    title: 'Notes',
    trashTitle: 'Trash',
    emptyTitle: 'No notes in this workspace yet',
    emptyHint: 'Tap + to add your first note.',
    trashEmptyTitle: 'Trash is empty',
    trashEmptyText:
      'Deleted notes will appear here and can be restored until the date the server specifies.',
    personal: 'Personal',
    shared: 'Shared',
    /**
     * Подпись бейджа папки для скринридера.
     *
     * Короткая метка («Дача», «Личная») не говорит, что это папка, поэтому
     * подпись всегда называет и роль: без неё шапка для незрячего — одно слово
     * без контекста.
     */
    folderA11y: (label: string): string => `Folder: ${label}`,
    /**
     * Недоступная папка (AC1, AC2): только то, что состояние действительно знает.
     *
     * Ни «удалена», ни «заметки остаются читаемыми»: терминальный цикл не всегда
     * означает удаление, а строка могла просто не приехать; список при этом
     * заменяется объяснением, а не остаётся на экране.
     */
    folderUnavailableTitle: 'Folder unavailable',
    folderUnavailableMessage:
      'This folder is unavailable — it may have been deleted or not synced to this device yet.',
    folderUnavailableBack: 'Back to folders',
    folderUnavailableTrash: 'Open trash',
    workspaceMissingTitle: 'Workspace not found',
    workspaceErrorTitle: 'Could not determine the workspace',
    workspaceAmbiguous:
      'This account has more than one personal workspace, so the list cannot choose one.',
    workspaceOffline:
      'No network and no local data: connect to the network to determine the workspace.',
    workspaceNoPersonal:
      'This account has no personal workspace available in this build.',
    workspaceOfflineMessage:
      'A server connection is required — notes will remain in the local database.',
    refreshFailed: (error: string): string => `Could not refresh notes: ${error}`,
    restartTitle: 'App restart required',
    restartMessage:
      'The database on this device is newer than this build, so this version cannot open it. ' +
      'Restart the process: close the app completely and launch it again. ' +
      'Retrying will not help; the data stays in the database.',
    selected: (count: number): string => `${count} selected`,
    purgeUntil: (date: string): string => `until ${date}`,
    trashPurge: (label: string): string => `In trash ${label}`,
    /** Срок до безвозвратного удаления: рядом с бейджами в строке корзины. */
    trashDaysLeft: (days: number): string =>
      days <= 0
        ? 'deletes today'
        : `${days} ${pluralEn(days, 'day', 'days')} until permanent deletion`,
    restoreNoteA11y: 'Restore note',
    purgeNoteA11y: 'Delete note forever',
    readErrorTrash: 'Could not read the trash',
    readErrorNotes: 'Could not read notes',
    readErrorDefault: 'The database did not respond.',
    syncRunning: 'Syncing…',
    syncRunningAction: 'Sync in progress',
    syncFailed: 'Sync failed',
    syncFailedWithCode: (code: string): string => `Sync failed · ${code}`,
    syncRetry: 'Retry sync',
    syncUnavailableNoUser: 'Sync unavailable: no user',
    sync: 'Sync',
    syncUnavailableOffline: 'Sync unavailable without a network',
    syncDiscarded: 'Sync result discarded: the session changed',
    synced: 'Synced',
    notSynced: 'Not synced yet',
    newNote: 'New note',
    textHint: 'Text',
    checklistHint: 'Checklist',
    soon: 'soon',
    workspaceSettings: 'Workspace settings',
    createFailed: 'Could not create the note.',
    unknownType: 'Note',
    textType: 'Text',
    checklistType: 'Checklist',
    dateUnknown: 'date unknown',
    placeholder: (type: string, date: string): string => `${type} from ${date}`,
    contentNotLoaded: 'content not loaded',
    contentNotLoadedOffline: 'content not loaded, network required',
    conflict: 'conflict',
    unsaved: 'not saved',
    createNote: 'Create note',
    creatingNote: 'Creating…',
    deleteNote: 'Delete note',
    deleteNoteA11y: 'Delete note',
    rowMenuA11y: 'Note actions',
    deletingNote: 'Deleting…',
    deleteFailed: 'Could not delete the note',
    deleteBlockedByEditing:
      'This note is being edited. It can be deleted after editing ends.',
    restoreNote: 'Restore',
    restoreFailed: 'Could not restore the note',
    purgeNote: 'Delete forever',
    purgeFailed: 'Could not permanently delete the note',
    restoringNote: 'Restoring…',
    purgingNote: 'Deleting',
    purgeAction: 'Delete forever',
    restoreAction: 'Restore',
    purgingAction: 'Deleting',
    noteChangedOnServer: 'The note changed on the server — try again.',
    noteDeletedOnServer:
      'The note was deleted on the server — local data has been cleared.',
    actionFailed: 'The action was not completed.',
    actionFailedWithCode: (code: string): string =>
      `The action was not completed · ${code}`,
    conflictSheet: {
      title: 'Change not saved',
      subtitle:
        'The note was changed on another device. You can retry your intent on top of the current version — the other change is not overwritten silently.',
      currentVersion: (version: number): string => `Server version: ${version}`,
      currentVersionUnknown: 'Server version is unknown',
      retry: 'Retry on current version',
      close: 'Close',
      blocked: {
        createNote:
          'A note with this id cannot be created again: it already exists on the server. The change will remain unsent.',
        notParked:
          'The conflict is no longer relevant: the command is not waiting for a decision.',
        invalidConflict:
          'The saved server conflict response was not parsed, so there is nothing to retry. The change will remain unsent.',
      },
    },
  },

  /*
   * Календарь — список дней с заметками и пустое окно (CAP-1, CAP-3).
   *
   * Подпись дня собирается здесь, а не в разметке: «день недели, число и месяц» —
   * это правило показа, и второй формат в странице разошёлся бы с моделью. Дни
   * недели — массив из семи имён в порядке «воскресенье первым»: индекс дня
   * недели считает модель из гражданской даты, а не `Date`. Месяцы — массив из
   * двенадцати сокращённых имён в порядке «январь первым»: месяц берётся из
   * разобранной гражданской даты.
   */
  calendar: {
    tab: 'Calendar',
    title: 'Calendar',
    untitledNote: 'Untitled note',
    readFailed: 'Could not read the calendar',
    dateUnavailable: 'Today’s date is unavailable on this device',
    today: 'Today',
    openNoteA11y: 'Open note',
    /*
     * Ссылки роста окна (CAP-3). «Раньше» добавляет предыдущую неделю сверху,
     * «позже» — следующую снизу; русские формулировки спеки — смысл, а не литерал.
     */
    loadEarlier: 'Load earlier days',
    loadLater: 'Load later days',
    /*
     * Состояние автодогрузки дат окна (CAP-5). Формулировки те же по смыслу, что
     * у экрана расписания (`schedule.calendar`), но живут в секции календаря: у
     * экранов разные причины обновления, и общий словарь связал бы их молча.
     * «Нет сети» отделено от «не удалось обновить»: первое — состояние
     * устройства, второе — отказ запроса.
     */
    autoloadLoading: 'Refreshing dates…',
    autoloadOffline: 'No network — showing saved dates.',
    autoloadFailed: 'Could not refresh dates.',
    weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const,
    months: [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ] as const,
    dayLabel: (weekday: string, day: number, month: string): string =>
      `${weekday}, ${day} ${month}`,
    /*
     * Текст пустого окна: число недель до «сегодня» и после него решает модель
     * экрана по границам окна. Ноль предыдущих недель — окно начинается с
     * сегодняшнего дня, поэтому «previous» не упоминается; иначе перечислены обе
     * стороны и множественное число каждой недели сохранено.
     */
    noNotesInWindow: (previousWeeks: number, nextWeeks: number): string => {
      const previous =
        previousWeeks === 1 ? 'the previous week' : `the previous ${previousWeeks} weeks`;
      const next = nextWeeks === 1 ? 'the next week' : `the next ${nextWeeks} weeks`;

      return previousWeeks === 0
        ? `No notes in ${next}`
        : `No notes in ${previous} and ${next}`;
    },
  },

  noteView: {
    loading: 'Opening the note…',
    openScheduleA11y: 'Open note schedule',
    emptyNote: 'Note is empty',
    edit: 'Edit',
    done: 'Done',
    requestingEdit: 'Requesting edit access…',
    busyBy: (who: string): string => `Edited by ${who}`,
    busyAnotherDevice: 'Open on another device',
    editUnavailableA11y: (reason: string): string => `Edit unavailable. ${reason}`,
    raceLost: 'Someone else started editing this note. You are still viewing it.',
    offlineDraft:
      'No connection. Edits are saved on this device and sent later; another participant may start editing first.',
    leaseLost:
      'Someone else is editing this note. Your changes were saved in a separate copy.',
    versionConflict:
      'The note changed while you were away. Your changes were saved in a separate copy.',
    openCopy: 'Open copy',
    unavailableTitle: 'Content not loaded',
    errorTitle: 'Could not load the note',
    loadContentFailed: 'Could not load note content',
    reasonUnknown: 'reason unknown',
    connection: {
      connected: 'Connected',
      reconnecting: 'Reconnecting…',
      offline: 'No connection',
      readOnly: 'Read-only',
    },
    unavailable: {
      notFound: 'note not found on the server',
      conflict: 'note version conflict',
      schemaUnsupported: 'document schema is not supported by this build',
      documentSchemaInvalid: 'document failed schema validation',
      typeMismatch: 'note type does not match the document',
      generationMismatch: 'note generation is outdated',
      contentTooLarge: 'note exceeds the allowed size',
      invalidContentBody: 'server returned invalid content',
      evicted: 'content evicted from the device by budget',
      noteDeleted: 'note was deleted on the server',
    },
    collisionDuplicate:
      'Edit not applied: the document contains a duplicate item id — read-only for now',
    collisionFallback:
      'Edit not applied: the document failed validation — read-only for now',
    documentLimit: (bytes: string, kib: number): string =>
      `Edit not applied: the document would exceed the ${bytes} byte limit (${kib} KiB)`,
    save: {
      saving: 'Saving…',
      saved: 'Saved',
      unsaved: 'Not saved',
      draft: 'Draft on this device',
      failed: 'Not saved — your changes are still on this device',
    },
  },

  checklist: {
    empty: 'No items yet',
    unavailable: 'Items are not loaded yet',
    refused: 'Document failed schema validation',
    pendingSend: 'Changes are saved on the device and waiting to be sent',
    add: 'Add item',
    remove: 'Delete',
    moveUp: 'Move up',
    moveDown: 'Move down',
    toggleOn: 'Check',
    toggleOff: 'Uncheck',
    textLabel: 'Item text',
    failed: 'Could not save the change',
    done: 'Done',
    notDone: 'Not done',
    overlay: 'This list is checked by day — open the note schedule',
    unsupported: 'The check mode is outside the contract — checking is unavailable',
    noSchedule: 'This note has no schedule — checks are stored in the document.',
    document: 'Note checks live in the document — they cannot be changed here.',
    unknownItem: 'The item was not found in the document — the check was not saved.',
    unsupportedMode:
      'The server returned a mode outside the contract — checking is unavailable.',
    checkUnavailable: 'Checking unavailable',
    toggleFailed: 'Could not change the check',
  },

  schedule: {
    summaryTitle: 'Confirmed schedule',
    summaryFrom: (date: string): string => `From ${date}`,
    noSchedule: 'No schedule',
    loading: 'Reading schedule…',
    unsaved: 'Not confirmed',
    draft: 'The note is not saved on the server yet — the schedule will appear after sync.',
    deleted: 'The note is in the trash — the schedule cannot be edited.',
    purging: 'The note is being deleted — the schedule is unavailable.',
    unknown: 'The note state is unknown — the schedule is unavailable.',
    rejectedWithoutCode: 'The change was not saved on the server.',
    conflictWithoutVersion:
      'The schedule changed on the server — the saved conflict was not parsed.',
    resolutionBlocked: 'Resolution unavailable',
    resolutionReasonUnknown: 'reason unknown',
    conflictNeedsDecision:
      'The schedule changed on the server — a conflict decision is required.',
    rejectedValidation: 'The server rejected the schedule — check the fields.',
    gone: 'The note is no longer available on the server.',
    unsavedWithCode: (code: string): string => `Change not saved · ${code}`,
    unknownStatus: (status: string): string => `Unknown date status: ${status}`,
    conflictVersion: (version: number): string =>
      `The schedule changed on the server (version ${version}).`,
    conflictResolveSuffix:
      ' A decision is required: save again on top of the current version.',
    conflictBlockedSuffix: (reason: string): string =>
      ` Resolution unavailable: ${reason}.`,
    startDateLabel: 'Start date (YYYY-MM-DD)',
    startDateA11y: 'Schedule start date',
    timezoneLabel: 'Time zone (IANA)',
    timezoneA11y: 'Series time zone',
    recurring: 'Recurring',
    oneTime: 'One-time',
    recurringA11y: 'Recurring schedule',
    saveSchedule: 'Save schedule',
    removeSchedule: 'Remove schedule',
    assignSchedule: 'Assign schedule',
    editSchedule: 'Edit schedule',
    assign: 'Assign',
    edit: 'Edit',
    remove: 'Remove',
    removing: 'Removing…',
    saving: 'Saving…',
    save: 'Save',
    noteNotReady:
      'The note is not saved on the server yet — a schedule cannot be assigned.',
    invalidValue: 'The schedule is invalid — check the date, time zone and recurrence.',
    saveFailed: 'Could not save the schedule',
    summaryPrefix: (date: string, timezone: string, recurrence: string): string =>
      `From ${date} · ${timezone} · ${recurrence}`,
    days: {
      one: 'day',
      other: 'days',
    },
    weeks: {
      one: 'week',
      other: 'weeks',
    },
    months: {
      one: 'month',
      other: 'months',
    },
    times: {
      one: 'time',
      other: 'times',
    },
    everyDay: 'every day',
    everyNDays: (count: number): string =>
      `every ${count} ${pluralEn(count, 'day', 'days')}`,
    everyWeek: 'every week',
    everyNWeeks: (count: number): string =>
      `every ${count} ${pluralEn(count, 'week', 'weeks')}`,
    monthly: 'monthly',
    everyNMonths: (count: number): string =>
      `every ${count} ${pluralEn(count, 'month', 'months')}`,
    until: (date: string): string => `until ${date}`,
    timesCount: (count: number): string =>
      `${count} ${pluralEn(count, 'time', 'times')}`,
    noRecurrence: 'no recurrence',
    unknownFrequency: 'recurrence (frequency not recognized)',
    weekday: {
      MO: 'Mon',
      TU: 'Tue',
      WE: 'Wed',
      TH: 'Thu',
      FR: 'Fri',
      SA: 'Sat',
      SU: 'Sun',
    },
    frequency: {
      daily: 'Every day',
      weekly: 'Every week',
      monthly: 'Monthly',
    },
    end: {
      never: 'Never ends',
      untilDate: 'Until date',
      count: 'By count',
    },
    placeholderDate: 'YYYY-MM-DD',
    intervalLabel: (min: number, max: number): string => `Interval (${min}…${max})`,
    intervalA11y: 'Recurrence interval',
    untilDateA11y: 'Recurrence end date',
    countA11y: 'Number of repetitions',
    weekdaysForbiddenInline: 'This frequency does not use weekdays',
    path: {
      startDate: 'Start date',
      timezone: 'Time zone',
      frequency: 'Frequency',
      interval: 'Interval',
      weekdays: 'Weekdays',
      end: 'End',
      untilDate: 'End date',
      count: 'Number of repetitions',
      recurrence: 'Recurrence',
    },
    issue: {
      invalidStartDate: 'date in YYYY-MM-DD form that exists in the calendar',
      invalidTimezone: 'IANA time zone, 1…64 characters (for example Europe/Warsaw)',
      invalidFrequency: 'one of DAILY, WEEKLY, MONTHLY',
      invalidInterval: 'integer from 1 to 365',
      weekdaysRequired: 'weekly recurrence needs at least one day',
      weekdaysForbidden: 'DAILY and MONTHLY do not use weekdays',
      invalidWeekday: 'weekday from MO, TU, WE, TH, FR, SA, SU',
      duplicateWeekday: 'each weekday only once',
      invalidEnd: 'either an end date or a repetition count',
      invalidUntilDate: 'date in YYYY-MM-DD form that exists in the calendar',
      invalidCount: 'integer from 1 to 10000',
      invalidRecurrence: 'the recurrence rule is invalid',
      fallback: 'check the value',
    },
    screen: {
      title: 'Schedule',
      backA11y: 'Back to the note',
      dates: 'Dates',
      fromDateLabel: 'From date (YYYY-MM-DD)',
      toDateLabel: 'To date (YYYY-MM-DD)',
      fromDateA11y: 'Date range start',
      toDateA11y: 'Date range end',
      refreshDates: 'Refresh dates',
      openItemsA11y: 'Open date items',
      itemsTitle: 'Items',
      cancelA11y: 'Cancel',
      resolveA11y: 'Retry saving on top of the current version',
      resolve: 'Retry',
    },
    calendar: {
      loading: 'Reading dates…',
      empty: 'No dates in this range',
      noSchedule: 'No schedule — dates will appear after it is assigned.',
      rangeHint: 'Enter the date range as YYYY-MM-DD',
      refreshing: 'Refreshing dates…',
      notFound: 'Dates unavailable: the server does not provide them.',
      offline: 'No network — showing saved dates.',
      forbidden: 'The session expired — dates were not refreshed.',
      unsupported:
        'The server returned a date outside the contract — the response was not applied.',
      invalidPage: 'The server response does not match the contract.',
      unknown: 'Could not refresh dates.',
    },
    skip: {
      skip: 'Skip',
      restore: 'Restore',
      skipped: 'skipped',
      unsavedSkip: 'skip not confirmed',
      unsavedRestore: 'restore not confirmed',
      conflictBlocked: 'Resolution unavailable: the saved conflict was not parsed.',
      resolve: 'Retry',
      resolveA11y: 'Retry the change on top of the current date version',
      skipA11y: 'Skip this date',
      restoreA11y: 'Restore this date',
      changeFailed: 'Could not change the date',
      skipping: 'Skipping…',
      restoring: 'Restoring…',
    },
    occurrence: {
      loading: 'Reading items…',
      noOccurrence:
        'The selected date is not in the projection yet — it will appear after sync.',
      checklistEmpty: 'The checklist has no items',
      document: 'Checks for this note are stored in the document.',
      unsupported:
        'The server returned a mode outside the contract — items are unavailable.',
      readFailed: 'Could not read checklist items',
      select: 'Items',
      today: 'today',
      status: {
        active: 'Active',
        skipped: 'Skipped',
      },
    },
  },

  workspaces: {
    title: 'Workspaces',
    personal: 'Personal',
    shared: 'Shared',
    owner: 'Owner',
    member: 'Member',
    createOpen: 'New workspace',
    create: 'Create',
    creating: 'Creating…',
    createRetry: 'Retry',
    createCancel: 'Collapse',
    nameLabel: 'Name',
    namePlaceholder: 'Cottage',
    listErrorTitle: 'Could not read workspaces',
    personalCount: (count: number): string => `Personal: ${count}`,
    sharedCount: (count: number): string => `Shared: ${count}`,
    emptyTitle: 'No workspaces',
    emptyText:
      'No workspaces are available. This is a state, not an error: the list will appear ' +
      'when the server returns at least one workspace.',
    unsupportedTitle: 'Server response is not supported',
    unsupportedKind:
      'The server returned a workspace kind that this build does not know. ' +
      'An app update will add it — guessing permissions is not allowed.',
    unsupportedRole:
      'The server returned a role that this build does not know. ' +
      'Showing actions by guesswork would grant permissions the user does not have.',
    unsupportedLifecycle:
      'The server returned a workspace state that this build does not know. ' +
      'Deletion and restoration are not shown in that state.',
    needsNetwork: 'A server connection is required — creation is unavailable.',
    settingsOpen: 'Settings',
    membersYou: 'You',
    membersAnd: 'and',
    membersAndMore: (count: number): string => `and ${count} more`,
    menuA11y: 'Workspace actions',
    openA11y: 'Open workspace',
    backA11y: 'Back to notes',
    nameA11y: 'Workspace name',
    collapseCreateA11y: 'Collapse the create form',
    createA11y: 'Create a workspace',
    retryCreateA11y: 'Retry creating',
    newA11y: 'New workspace',
    readListA11y: 'Read the list again',
    settingsA11y: 'Workspace settings',
    nameIssue: {
      empty: 'Enter a workspace name.',
      tooLong: (max: number): string =>
        `The name is longer than ${max} characters — shorten it.`,
      tooLongWithMin: (max: number, min: number): string =>
        `The name is longer than ${max} characters (minimum ${min}) — shorten it.`,
    },
    listFailure: {
      network:
        'A server connection is required — the workspace list was not read.',
      pageLimit: (pages: number): string =>
        `The list pass stopped after ${pages} pages: the server returned the same cursor. ` +
        'Retrying will not help — the server must return a different cursor.',
      aborted: 'The request was cancelled.',
      invalidResponse:
        'The server response does not match the contract — the list was not read.',
      rejected: (code: string): string => `The server rejected the request: ${code}.`,
      unknown: 'Could not read the workspace list.',
    },
    createFailure: {
      unknown: 'Could not create the workspace — try again.',
      aborted: 'Creation cancelled.',
      network: 'A server connection is required — the workspace was not created.',
      idempotencyReused:
        'The server has already seen this idempotency key with a different body. ' +
        'Retrying with the same key will not help — start the creation again.',
      validation: (min: number, max: number): string =>
        `The server rejected the name: it must be ${min} to ${max} characters.`,
      forbidden: 'You do not have permission to create a workspace.',
      overloaded: (code: string): string =>
        `The server is overloaded (${code}) — try again.`,
      serverRejected: (code: string): string =>
        `The server rejected the request: ${code}.`,
    },
    settings: {
      title: 'Workspace settings',
      refresh: 'Refresh',
      loading: 'Reading workspace state…',
      metaVersionLabel: 'version',
      tombstonedTitle: 'Workspace waiting for restoration',
      tombstonedText:
        'The workspace is deleted and is in the restoration window. Data on the device ' +
        'is not deleted: only the server access-revocation signal clears it.',
      goneTitle: 'Restoration window expired',
      goneText:
        'Restoration is no longer available: the server returned 410 GONE. The retention ' +
        'window belongs to the server, and the client does not calculate it.',
      deletingTitle: 'Deletion in progress',
      deletingText: 'Deletion in progress — restoration is unavailable until TOMBSTONED.',
      forbiddenTitle: 'Access denied',
      forbiddenText: 'The server denied access to the workspace (403 FORBIDDEN).',
      errorTitle: 'Could not read the workspace',
      errorCodeLabel: 'Code',
      errorRetry: 'Retry',
      conflictText:
        'The workspace changed — refresh the state and try the action again.',
      renameOpen: 'Rename',
      renameNameLabel: 'New name',
      renameNamePlaceholder: 'Cottage 2',
      renameSubmit: 'Save',
      renamePending: 'Saving…',
      renameClose: 'Collapse',
      deleteOpen: 'Delete workspace',
      deleteConfirm: 'Delete',
      deleteClose: 'Collapse',
      deletePending: 'Deleting…',
      deleteQuestion:
        'Deletion starts a saga: the workspace becomes unavailable immediately, and the ' +
        'data will be deleted by the server. It cannot be cancelled.',
      restoreLabel: 'Restore',
      restorePending: 'Restoring…',
      needsNetwork: 'A server connection is required — actions are unavailable.',
      membersTitle: 'Members',
      membersLoading: 'Reading members…',
      membersEmpty: 'This workspace has no members yet.',
      membersForbidden: 'The server denied access to members (403 FORBIDDEN).',
      membersErrorTitle: 'Could not read members',
      memberRemoveErrorTitle: 'Could not remove the member',
      membersRetry: 'Retry',
      memberRemove: 'Remove',
      memberRemovePending: 'Removing…',
      memberJoinedLabel: 'member since',
      membersRoleNote:
        'Only the workspace owner can remove members — everyone else can only view the list.',
      membersUnsupportedRole:
        'This build does not recognize one member role — the action is unavailable for that member.',
      invitationsTitle: 'Invitations',
      invitationsLoading: 'Reading invitations…',
      invitationsEmpty: 'No pending invitations.',
      invitationsForbidden:
        'The server denied access to invitations: only the workspace owner can view the list.',
      invitationsErrorTitle: 'Could not read invitations',
      invitationCreateErrorTitle: 'Could not create the invitation',
      invitationRevokeErrorTitle: 'Could not revoke the invitation',
      invitationsRetry: 'Retry',
      invitationEmailLabel: 'Invitation email',
      invitationEmailPlaceholder: 'friend@example.com',
      invitationCreate: 'Invite',
      invitationCreatePending: 'Inviting…',
      invitationRevoke: 'Revoke',
      invitationRevokePending: 'Revoking…',
      invitationExpiresLabel: 'expires',
      invitationCreatedLabel: 'created',
      invitationNoLinkNote:
        'The invitation link is generated outside the app: the server does not return it ' +
        'to the client, so it cannot be copied here.',
      invitationsUnsupportedStatus:
        'This build does not recognize one invitation status — the action is unavailable, ' +
        'and the raw value is shown as is.',
      membersRemoveA11y: 'Remove member from the workspace',
      membersRetryA11y: 'Read members again',
      invitationRevokeA11y: 'Revoke invitation',
      invitationsRetryA11y: 'Read invitations again',
      invitationEmailA11y: 'Invitation email',
      invitationSubmitA11y: 'Send invitation',
      backA11y: 'Back to workspaces',
      refreshA11y: 'Read workspace state again',
      errorRetryA11y: 'Read the state again',
      renameNameA11y: 'New workspace name',
      renameCloseA11y: 'Collapse the rename form',
      renameSaveA11y: 'Save the new name',
      renameOpenA11y: 'Rename workspace',
      deleteCloseA11y: 'Collapse the delete confirmation',
      deleteConfirmA11y: 'Confirm workspace deletion',
      deleteOpenA11y: 'Delete workspace',
      restoreA11y: 'Restore workspace',
      reasons: {
        deletingRestore: 'Deletion in progress — restoration is unavailable until TOMBSTONED.',
        deletingActions: 'Deletion is in progress: changes are unavailable.',
        notTombstoned: 'Restoration is available only after TOMBSTONED.',
        tombstonedRename:
          'The workspace is waiting for restoration — renaming is unavailable.',
        tombstonedDelete: 'The workspace is already deleted — there is nothing to delete.',
        personal:
          'A personal workspace cannot be renamed, deleted or restored.',
        role: 'This action is available to the workspace owner.',
        gone: 'The restoration window has expired — restoration is no longer offered.',
        forbidden: 'The server denied access to the workspace.',
        unsupported: 'This build does not understand the workspace state.',
        loading: 'The workspace has not been read yet.',
      },
      failure: {
        network:
          'A server connection is required — the workspace state was not read.',
        forbidden: 'The server denied access to the workspace (403 FORBIDDEN).',
        gone: 'The restoration window has expired (410 GONE).',
        conflict:
          'The workspace changed — refresh the state and try the action again.',
        deletionInProgress:
          'Restoration is impossible: deletion is in progress (409 WORKSPACE_DELETION_IN_PROGRESS).',
        notFound:
          'The workspace is no longer available (404 NOT_FOUND) — refresh the screen.',
        idempotencyReused:
          'The server has already seen this idempotency key with a different body ' +
          '(409 IDEMPOTENCY_KEY_REUSED) — retrying with the same key will not help.',
        invalidResponse: 'The server response does not match the contract.',
        aborted: 'The request was cancelled.',
        unknown: 'Could not complete the workspace operation.',
        serverRejected: (code: string): string =>
          `The server rejected the request: ${code}.`,
      },
    },
    members: {
      ownerOnly: 'Only the workspace owner can remove members.',
      self: 'The owner cannot remove themselves from their own workspace.',
      personal: 'A personal workspace has no members.',
      unsupported:
        'This build does not understand the member role or the workspace kind, so the action is unavailable.',
      deletionInProgress:
        'The workspace is being deleted — members cannot be changed (409 WORKSPACE_DELETION_IN_PROGRESS).',
      needsNetwork: 'A server connection is required — the action was not sent.',
      network: 'A server connection is required — members were not read.',
      forbidden: 'The server denied access to members.',
      notFound: 'The workspace or member no longer exists — the list was refreshed.',
      conflict:
        'The member list changed — refresh it and try the action again.',
      invalidResponse: 'The server response does not match the contract.',
      aborted: 'The request was cancelled.',
      unknown: 'Could not complete the member operation.',
    },
    invitations: {
      emptyEmail: 'Enter the email address to send the invitation to.',
      tooLongEmail: (max: number): string =>
        `The email is longer than ${max} characters — shorten it.`,
      notAsciiEmail:
        'The email must contain printable ASCII characters, without spaces or non-Latin letters.',
      atCountEmail: 'The email must contain exactly one @ character.',
      needsNetwork: 'A server connection is required — the action was not sent.',
      deletionInProgress:
        'The workspace is being deleted — invitations cannot be changed (409 WORKSPACE_DELETION_IN_PROGRESS).',
      forbidden:
        'The server denied access to invitations: only the workspace owner can view the list.',
      notPending: 'Only a pending invitation can be revoked.',
      empty: 'No pending invitations.',
      network: 'A server connection is required — invitations were not read.',
      notFound:
        'The workspace or invitation no longer exists — the list was refreshed.',
      conflict:
        'The invitation list changed — refresh it and try the action again.',
      idempotencyReused:
        'The server has already seen this idempotency key with a different body — retrying with the same key will not help.',
      validation:
        'The server rejected the email: it does not match the contract rules.',
      invalidResponse: 'The server response does not match the contract.',
      aborted: 'The request was cancelled.',
      unknown: 'Could not complete the invitation operation.',
      status: {
        pending: 'Pending',
        accepted: 'Accepted',
        revoked: 'Revoked',
        expired: 'Expired',
      },
      acceptTitle: 'Accept invitation',
      acceptHint:
        'Paste the token from the email or open the invitation link. The request is sent only after confirmation.',
      tokenLabel: 'Invitation token',
      tokenPlaceholder: 'Paste the invitation token',
      submit: 'Accept invitation',
      submitPending: 'Accepting…',
      acceptedTitle: 'Invitation accepted',
      acceptedWorkspaceLabel: 'Workspace',
      acceptedRoleLabel: 'Role',
      openWorkspaces: 'Open workspaces',
      unsupportedRole: 'This build does not recognize this role value.',
      offlineHint:
        'A server connection is required — the invitation was not sent.',
      linkUnknownPath:
        'The link does not lead to an invitation: it must use the invite path.',
      linkNoToken:
        'The link has no invitation token — open the full link from the email or paste the token manually.',
      linkInvalidToken:
        'The invitation token is invalid: expected a string of 32 to 512 characters, without extra link parameters.',
      tokenEmpty: 'Paste the invitation token from the email.',
      tokenTooShort: (min: number): string =>
        `The token is shorter than ${min} characters — copy the whole token.`,
      tokenTooLong: (max: number): string =>
        `The token is longer than ${max} characters — make sure only the token was copied.`,
      failure: {
        forbidden:
          'The invitation was issued for another email, or your email is not verified.',
        conflict:
          'The workspace is being deleted, or the invitation has already been used.',
        expired: 'The invitation has expired or has already been used.',
        network: 'A server connection is required — the invitation was not sent.',
        invalidResponse: 'The server response does not match the contract.',
        aborted: 'The request was cancelled.',
        unknown: 'Could not accept the invitation.',
      },
      inviteTokenA11y: 'Invitation token',
      openWorkspacesA11y: 'Open workspaces',
      acceptSubmitA11y: 'Accept invitation',
    },
  },

  dev: {
    title: 'Dev: prefetch and content budget',
    caption:
      'Window, queue and device budget counters. Updated once per second; no content or note ids are shown here.',
    tailTitle: 'Open note tail',
    tailEmpty: 'No open note — nothing to count.',
    tailError: 'Could not read tail counters.',
    tailRows: (rows: string): string => `Rows in the open note tail: ${rows}`,
    tailBytes: (bytes: string): string => `Bytes in the open note tail: ${bytes}`,
    reset: 'Reset counters',
    requests: (value: number): string => `Requests: ${value}`,
    applied: (value: number): string => `Applied (200): ${value}`,
    unavailable: (value: number): string => `Unavailable: ${value}`,
    rejected: (value: number): string => `Rejected: ${value}`,
    failed: (value: number): string => `Failures: ${value}`,
    aborted: (value: number): string => `Aborted: ${value}`,
    downloaded: (value: number): string => `Bytes downloaded: ${value}`,
    window: (value: number): string => `Window: ${value}`,
    inFlight: (value: number, max: number): string =>
      `In flight: ${value} (max ${max})`,
    sessionBudget: (used: number, total: number): string =>
      `Session budget: ${used} / ${total}`,
    paused: (paused: boolean): string => `Paused: ${paused ? 'yes' : 'no'}`,
    stopped: (reason: string | null): string => `Stopped: ${reason ?? '—'}`,
    contentBytes: (value: number): string => `Content bytes: ${value}`,
    snapshots: (value: number): string => `Snapshots: ${value}`,
    deviceBudget: (value: number): string => `Device budget: ${value} bytes`,
    lastEviction: (notes: number | null): string =>
      notes === null ? 'Last eviction: never' : `Last eviction: ${notes} notes`,
    exhausted: (value: boolean): string =>
      `Budget exhausted: ${value ? 'yes (prefetch paused)' : 'no'}`,
    seedIdle: 'Seed has not run yet',
    seedRunning: 'Seeding the database…',
    seedDone: (rows: number, elapsedMs: number, primary: number, secondary: number): string =>
      `Done: ${rows} rows in ${elapsedMs} ms; database A: ${primary}, B: ${secondary}`,
    seedError: (message: string): string => `Error: ${message}`,
    seedTitle: 'Dev: seed notes',
    seedCaption:
      'Offline fixture: 1000 notes in workspace A and 10 in workspace B. Re-running does not duplicate rows.',
    seedNote:
      'The seed does not participate in the real note list: the screen shows the personal workspace from the server, and this fixture remains only for measurements and debugging.',
    seedButton: 'Seed 1000 notes',
  },

  errors: {
    noteContentLoad: 'Could not load note content',
    noteMissingLocal: 'The note was not found in the local database',
    notesRead: 'Could not read notes',
    notesSyncRead: 'Could not read the sync state',
    occurrenceRead: 'Could not read dates',
    scheduleRead: 'Could not read the schedule',
    notesRefresh: 'Could not refresh notes',
    network: 'A server connection is required.',
    aborted: 'The request was cancelled.',
    invalidResponse: 'The server response does not match the contract.',
    actionFailed: 'The action was not completed.',
    actionFailedWithCode: (code: string): string =>
      `The action was not completed · ${code}`,
    serverRejected: (code: string): string => `The server rejected the request: ${code}.`,
  },
} as const;

/** Тип слоя: удобно для будущих локалей и тестов без импорта всего приложения. */
export type Copy = typeof COPY;
