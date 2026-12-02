/**
 * Протокол моста «нативный `Y.Doc` ↔ зеркало WebView» (E4-S2; AD-27, AD-43).
 *
 * Почему числа и словарь типов живут здесь, а не по месту. Обе стороны обмена —
 * нативный слой (`shared/lib/content/bridge`) и бандл редактора
 * (`editor-web/src/bridge.ts`) — обязаны говорить одно и то же: версия конверта,
 * размер чанка и закрытый список `type`. Второй литерал в потребителе пережил бы
 * изменение протокола и превратился бы в дефект, который видно только на
 * устройстве. Поэтому значения объявлены один раз, а потребители импортируют их.
 *
 * Источник значений — AD-27 и Приложение A `epics.md`:
 * - версия конверта `1` (`{v: 1, type, b64}`), полей сверх трёх нет;
 * - чанк моста `262 144` Б = 256 KiB **исходных** байт апдейта (не base64-длины);
 * - `type` — закрытый список: `ready`, `document`, `update`, `end`.
 *
 * `EDITOR_MIRROR_ORIGIN` — метка транзакции, которой нативный документ отличает
 * собственные правки от применённого апдейта зеркала: без неё мост пересылал бы
 * зеркалу его же правку обратно.
 */

/** Версия конверта моста (AD-27): ровно `1`. */
export const EDITOR_BRIDGE_VERSION = 1;

/**
 * Размер чанка моста, байт исходных данных (AD-27, Приложение A).
 *
 * Считаются байты апдейта до base64: `postMessage` принимает строку, но лимит
 * задан для бинарного апдейта, иначе полезная нагрузка была бы на треть меньше.
 */
export const EDITOR_BRIDGE_CHUNK_BYTES = 262_144;

/**
 * Закрытый список типов сообщений моста (AC2).
 *
 * `ready` — зеркало смонтировалось и просит состояние; `document` — чанк полного
 * состояния нативного документа; `update` — чанк инкрементального апдейта;
 * `end` — конец последовательности отдельным сообщением того же конверта.
 * Неизвестный `type` отвергается как `Unsupported` (AD-38), а не «похожий».
 */
export const EDITOR_BRIDGE_MESSAGE_TYPES = ['ready', 'document', 'update', 'end'] as const;

/** Тип сообщения моста. */
export type EditorBridgeMessageType = (typeof EDITOR_BRIDGE_MESSAGE_TYPES)[number];

/**
 * Метка транзакции для апдейта, пришедшего из зеркала (AD-27).
 *
 * Нативный документ подписывается на свои обновления, чтобы отдавать их зеркалу
 * живыми. Апдейт зеркала применён с этой меткой, и наблюдатель его пропускает:
 * иначе каждая правка возвращалась бы в WebView, откуда пришла.
 */
export const EDITOR_MIRROR_ORIGIN = 'notespaces-editor-mirror';

/**
 * Имя глобальной переменной, в которую нативная сторона кладёт `clientID` зеркала.
 *
 * В конверте три поля, и `clientID` в него не помещается, а совпадение с
 * нативным идентификатором смешало бы структуры двух писателей. Поэтому
 * идентификатор внедряется в страницу до загрузки контента
 * (`injectedJavaScriptBeforeContentLoaded`), а имя переменной объявлено один раз:
 * инъекция в `widgets/editor-host` и чтение в `editor-web/src/main.ts` не могут
 * разойтись молча.
 */
export const EDITOR_MIRROR_CLIENT_ID_GLOBAL = '__NOTESPACES_MIRROR_CLIENT_ID__';

/**
 * Тип UI-сообщения зеркала: жест пользователя, а не содержимое документа (CAP-5).
 *
 * Почему не четвёртый/пятый `type` контентного конверта. Конверт `{v, type, b64}`
 * закрыт тремя полями и четырьмя типами (AD-27); сообщение с другим набором
 * полей сессия моста отвергла бы как `MALFORMED`, а расширение списка типов
 * изменило бы контентный протокол, который эта стори не трогает. Поэтому жест
 * идёт отдельным сообщением с двумя полями и собственным закрытым списком
 * действий: документ по нему не меняется ни на байт.
 */
export const EDITOR_UI_MESSAGE_TYPE = 'editor-ui';

/**
 * Закрытый список UI-действий зеркала.
 *
 * `open-schedule` — нажатие кнопки даты в панели форматирования: страница
 * открывает существующий маршрут расписания. Новое действие появляется здесь
 * явно, а не «похожей» строкой (AD-38).
 */
export const EDITOR_UI_ACTIONS = ['open-schedule'] as const;

/** UI-действие зеркала. */
export type EditorUiAction = (typeof EDITOR_UI_ACTIONS)[number];

/** Форма UI-сообщения: ровно два поля, без версии и без base64. */
export interface EditorUiMessage {
  readonly type: typeof EDITOR_UI_MESSAGE_TYPE;
  readonly action: EditorUiAction;
}

/** Поля UI-сообщения: ни одного сверх этого списка. */
const UI_MESSAGE_FIELDS = ['type', 'action'] as const;

/**
 * Тип UI-сообщения в том виде, в каком он лежит в JSON.
 *
 * Дешёвая отсечка до `JSON.parse`: контентные апдейты приходят на каждую правку
 * документа и бывают до `EDITOR_BRIDGE_CHUNK_BYTES`, а UI-сообщение всегда несёт
 * свой тип строкой. Без отсечки нативная сторона разбирала бы каждый апдейт
 * дважды — второй раз ради того, чтобы убедиться, что это не жест.
 */
const UI_MESSAGE_TYPE_TOKEN = `"${EDITOR_UI_MESSAGE_TYPE}"`;

/** Собирает UI-сообщение зеркала для `postMessage`. */
export function encodeEditorUiMessage(action: EditorUiAction): string {
  return JSON.stringify({
    type: EDITOR_UI_MESSAGE_TYPE,
    action,
  } satisfies EditorUiMessage);
}

/**
 * Разбирает сообщение зеркала как UI-действие; `null` — это не UI-сообщение.
 *
 * Проверки те же, что у контентного конверта: строка, объект, ровно два поля,
 * закрытые значения. Всё остальное возвращается вызывающему как «не UI» — он
 * отдаёт сообщение контентному мосту, и тот отвечает своим типизированным
 * отказом, а не исключением (AD-38).
 */
export function parseEditorUiMessage(raw: unknown): EditorUiAction | null {
  if (typeof raw !== 'string') return null;
  if (!raw.includes(UI_MESSAGE_TYPE_TOKEN)) return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;
  const fields = Object.keys(record);

  if (fields.length !== UI_MESSAGE_FIELDS.length) return null;
  if (!UI_MESSAGE_FIELDS.every((field) => fields.includes(field))) return null;
  if (record.type !== EDITOR_UI_MESSAGE_TYPE) return null;
  if (
    typeof record.action !== 'string' ||
    !(EDITOR_UI_ACTIONS as readonly string[]).includes(record.action)
  ) {
    return null;
  }

  return record.action as EditorUiAction;
}
