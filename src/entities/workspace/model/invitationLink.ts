/**
 * Чистый разбор ссылки-приглашения (E8-S5, AC1; AD-13, AD-38, AD-50).
 *
 * Ссылка приходит приглашённому снаружи — письмом, мессенджером, любым текстом,
 * — и открывает приложение схемой, объявленной в сборке (`app.json`). Здесь
 * живёт **только** разбор уже полученных `{ path, queryParams }`: нативный вызов
 * разбора URL остаётся в маршруте и ровно в одном файле. Поэтому «шесть форм
 * пути» и «три отказа токена» проверяются тестом без React Native, а маршрут
 * остаётся тонким настолько, чтобы его можно было прочитать глазами.
 *
 * Что зафиксировано именно здесь:
 * - **Путь — ровно `invite`.** `invite/`, `invitations/accept`, `note/123`,
 *   пустая строка, отсутствующий путь и путь-массив — один типизированный отказ
 *   `INVITATION_LINK_UNKNOWN_PATH`: «не наша ссылка» и «наша, но с лишним
 *   путём» — не разные приглашения, а разные поводы не отправлять запрос.
 * - **Токен — как есть.** Ни `trim`, ни нормализации регистра, ни повторного
 *   декодирования: значение из query уже разобрано транспортом, и любая правка
 *   сделала бы из него другой токен. Границы 32…512 — из контракта
 *   (`openapi.yaml:489`), а не «на глаз».
 * - **Два токена в одной ссылке — отказ, а не «первый из».** Массив значений
 *   означает `?token=a&token=b`; выбрать один молча значило бы угадать, какое
 *   приглашение принимает пользователь (AD-38).
 * - **Отсутствие и пустота различаются.** Нет параметра — `NO_TOKEN` («в ссылке
 *   нет токена»); пустая строка, массив, не строка или длина вне границ —
 *   `INVALID_TOKEN` («токен испорчен»). Это разные сообщения, потому что это
 *   разные действия пользователя.
 *
 * Чего здесь нет и почему: собственного HTTP-запроса (разбор — не транспорт),
 * сохранения токена (он живёт в состоянии экрана и стирается — AC5), склейки
 * ссылки (клиент её не создаёт: контракт не возвращает токен владельцу — AD-13)
 * и сети.
 */

/** Минимальная длина токена приглашения по контракту 1.1.0 (`openapi.yaml:489`). */
export const INVITATION_TOKEN_MIN_LENGTH = 32;

/** Максимальная длина токена приглашения по контракту 1.1.0 (`openapi.yaml:489`). */
export const INVITATION_TOKEN_MAX_LENGTH = 512;

/**
 * Единственный принимаемый путь ссылки.
 *
 * Значение маршрута (`app/invite.tsx`), а не схема: схема `notespaces` объявлена
 * в `app.json` и этой стори не меняется.
 */
export const INVITATION_LINK_PATH = 'invite';

/**
 * Коды отказа разбора ссылки (AC1).
 *
 * Отдельные коды, а не один «неверная ссылка»: экран обязан сказать, чего именно
 * не хватает, а тест — сравнить код, а не искать текст в разметке (AD-38).
 */
export type InvitationLinkCode =
  | 'INVITATION_LINK_UNKNOWN_PATH'
  | 'INVITATION_LINK_NO_TOKEN'
  | 'INVITATION_LINK_INVALID_TOKEN';

/**
 * Значение query-параметра в том виде, в каком его отдаёт разбор URL.
 *
 * Массив — не украшение типа: повторный параметр доезжает именно так, и
 * `string | string[]` не даёт молча взять первый элемент.
 */
export type InvitationLinkValue =
  | string
  | readonly string[]
  | null
  | undefined;

/** Уже разобранная ссылка: путь и параметры запроса. */
export interface InvitationLinkInput {
  /** Путь ссылки; `null`/отсутствие — «ссылка без пути». */
  readonly path?: string | readonly string[] | null | undefined;
  /** Параметры запроса; `null` — их нет вовсе. */
  readonly queryParams?:
    | Readonly<Record<string, InvitationLinkValue>>
    | null
    | undefined;
}

/** Результат разбора: либо токен, либо типизированный отказ. */
export type InvitationLinkResult =
  | { readonly kind: 'token'; readonly token: string }
  | { readonly kind: 'invalid'; readonly code: InvitationLinkCode };

/** Причина, по которой форма токена не проходит проверку (AC1, AC2). */
export type InvitationTokenIssue = 'empty' | 'too-short' | 'too-long';

const LINK_TEXTS = {
  unknownPath:
    'Ссылка ведёт не на приглашение: нужен путь invite, а не другой экран.',
  noToken:
    'В ссылке нет токена приглашения — откройте ссылку из письма целиком или вставьте токен вручную.',
  invalidToken:
    'Токен приглашения испорчен: ожидается строка от 32 до 512 символов, без лишних параметров в ссылке.',
} as const;

/**
 * Текст отказа разбора для экрана (AC1).
 *
 * В тексте нет ни значения токена, ни его префикса — только требование к форме
 * (AD-39): сообщение об ошибке не должно само становиться утечкой.
 */
export function invitationLinkText(code: InvitationLinkCode): string {
  switch (code) {
    case 'INVITATION_LINK_UNKNOWN_PATH':
      return LINK_TEXTS.unknownPath;
    case 'INVITATION_LINK_NO_TOKEN':
      return LINK_TEXTS.noToken;
    default:
      return LINK_TEXTS.invalidToken;
  }
}

/** Код отказа, который несёт форма токена (AC2). */
export function invitationTokenIssueCode(issue: InvitationTokenIssue): string {
  switch (issue) {
    case 'empty':
      return 'INVITATION_TOKEN_EMPTY';
    case 'too-short':
      return 'INVITATION_TOKEN_TOO_SHORT';
    default:
      return 'INVITATION_TOKEN_TOO_LONG';
  }
}

/**
 * Проверка формы токена: ровно 32…512 символов (AC2).
 *
 * Проверяется только форма, объявленная контрактом: ни набора символов, ни
 * «похожести на токен» здесь нет. Придумать более строгую проверку значило бы
 * отвергать токены, которые сервер принимает; придумать обрезку — отправлять
 * другое значение, чем видит пользователь.
 *
 * Пустая строка — отдельная причина, а не «короче 32»: «вставьте токен» и
 * «токен обрезан» требуют разных слов.
 */
export function invitationTokenIssue(token: string): InvitationTokenIssue | null {
  if (token.length === 0) return 'empty';
  if (token.length < INVITATION_TOKEN_MIN_LENGTH) return 'too-short';
  if (token.length > INVITATION_TOKEN_MAX_LENGTH) return 'too-long';

  return null;
}

/** Текст причины отказа формы токена (AC2). */
export function invitationTokenIssueText(issue: InvitationTokenIssue): string {
  switch (issue) {
    case 'empty':
      return 'Вставьте токен приглашения из письма.';
    case 'too-short':
      return `Токен короче ${INVITATION_TOKEN_MIN_LENGTH} символов — скопируйте его целиком.`;
    default:
      return `Токен длиннее ${INVITATION_TOKEN_MAX_LENGTH} символов — проверьте, что скопирован только токен.`;
  }
}

/**
 * Разбирает ссылку приглашения (AC1).
 *
 * Порядок проверок — часть контракта функции: сначала путь («это вообще наша
 * ссылка?»), затем наличие токена, затем его форма. Обратный порядок сообщал бы
 * «нет токена» про ссылку на чужой экран, где токена и не должно быть.
 *
 * Функция чистая: тот же вход даёт тот же результат, сети и состояния нет.
 */
export function parseInvitationLink(
  input: InvitationLinkInput,
): InvitationLinkResult {
  const path = input.path;

  // Массив путей (`?` или повторный слэш в некоторых клиентах) — не путь, а
  // мусор: разбирать первый элемент значило бы выбрать за пользователя.
  if (typeof path !== 'string' || path !== INVITATION_LINK_PATH) {
    return { kind: 'invalid', code: 'INVITATION_LINK_UNKNOWN_PATH' };
  }

  const params = input.queryParams;

  if (params === null || params === undefined) {
    return { kind: 'invalid', code: 'INVITATION_LINK_NO_TOKEN' };
  }

  const raw = params['token'];

  if (raw === null || raw === undefined) {
    return { kind: 'invalid', code: 'INVITATION_LINK_NO_TOKEN' };
  }

  // Массив (`?token=a&token=b`) отвергается целиком: два токена в одной ссылке
  // не дают выбрать один молча (AC1).
  if (typeof raw !== 'string') {
    return { kind: 'invalid', code: 'INVITATION_LINK_INVALID_TOKEN' };
  }

  // Значение не обрезается и не нормализуется: проверяется ровно длина.
  if (invitationTokenIssue(raw) !== null) {
    return { kind: 'invalid', code: 'INVITATION_LINK_INVALID_TOKEN' };
  }

  return { kind: 'token', token: raw };
}

/** Готовый к показу итог разбора: что попало в поле и чего не хватает (AC1). */
export interface InvitationLinkNotice {
  /** Значение для поля ввода; пустая строка — ссылка не дала токена. */
  readonly token: string;
  /** Отказ разбора с готовым текстом; `null` — ссылка подошла. */
  readonly issue: { readonly code: InvitationLinkCode; readonly text: string } | null;
}

/**
 * Единственная точка, где разбор ссылки превращается в состояние экрана (AC1).
 *
 * Зачем отдельная функция. Маршрут получает `{path, queryParams}` от нативного
 * разбора и передаёт их странице; страница обязана и заполнить поле, и объяснить
 * отказ, не принимая решений в разметке. Здесь это одно чистое решение: токен
 * для поля и типизированный отказ с текстом — или ничего, если ссылки не было.
 */
export function invitationLinkNotice(
  input: InvitationLinkInput | null,
): InvitationLinkNotice {
  if (input === null) return { token: '', issue: null };

  const parsed = parseInvitationLink(input);

  if (parsed.kind === 'token') {
    return { token: parsed.token, issue: null };
  }

  return {
    token: '',
    issue: { code: parsed.code, text: invitationLinkText(parsed.code) },
  };
}
