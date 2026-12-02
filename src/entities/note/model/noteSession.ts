/**
 * Чистый контроллер открытой заметки (E3-S6, AC6, AC7, AC8; AD-24, AD-27,
 * AD-33, AD-35, AD-41, AD-55).
 *
 * Почему вся жизненная логика здесь, а не в хуке. В сборке включён React
 * Compiler (`app.json → experiments.reactCompiler`), и он выводит ключи
 * `useMemo`/`useEffect` из потока данных: рукописный массив зависимостей не
 * гарантия того, что эффект перезапустится при смене `noteId` или `epoch`.
 * Поэтому «открыть/закрыть сокет, загрузить контент, сменить ключ» живёт в
 * объекте без React, у которого есть прямой тест-страж (AC8), а хук только
 * связывает его с монтированием.
 *
 * Что контроллер гарантирует:
 *
 * - **локальные данные раньше сети** (AD-24). Сначала читается проекция
 *   (`notes.note_generation`, `notes.type`) и локальное состояние контента.
 *   `GET` — когда снимка нет, и ровно один раз, когда отметка `EVICTED`,
 *   сессия `AUTHENTICATED` и загрузчик включён (E3H-S2, AD-55). Терминальная
 *   причина и `DEGRADED` до `GET` не доходят. Экран не ждёт сеть, чтобы
 *   показать то, что уже лежит на устройстве.
 * - **последовательная очередь портов** (AC4 S4/S5). Порты движка синхронные
 *   (`onUpdate`, `onDurableStateVector`), а `receiveRemoteUpdate` и
 *   `compactWithDurableStateVector` — асинхронные. Один промис-конвейер держит
 *   порядок кадров и не оставляет unhandled rejection: ошибка задачи попадает
 *   в состояние экрана, а не в консоль.
 * - **ровно один сокет на ключ `(userId, noteId, epoch)`** (AD-33). Смена
 *   `noteId` или `epoch` закрывает прошлую сессию и открывает новую; смена
 *   только состояния сессии (`DEGRADED → AUTHENTICATED`) сокет не пересоздаёт,
 *   а переиспользует: движок сам усыпляет и будит соединение. Это и есть
 *   «сеть вернулась → `connected` без перезапуска приложения» (AC10).
 * - **защита от вытеснения** (AD-55): `setOpenNoteId(noteId)` ставится до
 *   чтения контента и снимается при уходе с экрана.
 *
 * Чего контроллер не делает: не пишет в базу и не кодирует кадры сам (правку из
 * зеркала он отдаёт `commitLocalUpdate` контентного слоя портом), не решает,
 * компактить ли tail (это S4/S5), не показывает UI и не импортирует React или
 * React Native. Все внешние эффекты приходят зависимостями, поэтому тест
 * проверяет порядок и ключи, а не рендер.
 */

import * as Y from 'yjs';

import { COPY } from '@/shared/config';
import {
  CHECKLIST_ERROR_CODES,
  EDITOR_MIRROR_ORIGIN,
  ChecklistSchemaError,
  ContentError,
  isTerminalUnavailableReason,
  readChecklistItems,
  readChecklistItemsWithChecked,
  readDocumentSchemaVersion,
  readLocalDocumentLimit,
  resolveChecklistEditability,
  resolveNoteEditability,
  resolveNoteTitle,
  type ChecklistErrorCode,
  type ChecklistMutation,
  type ChecklistMutationRefusalCode,
  type CommitChecklistMutationResult,
  type ContentErrorCode,
  type NoteContentLoadResult,
  type NoteContentState,
  type NoteContentUnavailableReason,
  type NoteEditabilityReason,
  type ResendPendingTailOutcome,
} from '@/shared/lib/content';
import type {
  AppStateLike,
  OpenRealtimeInput,
  RealtimeConnectionStatus,
  RealtimeGenerationMeta,
  RealtimeHandle,
  RealtimeSessionState,
  RealtimeStatus,
  RealtimeTarget,
  RealtimeUpdateMeta,
  TicketProvider,
} from '@/shared/lib/realtime';

import type { ChecklistCheckReadMode, ChecklistEditorRead } from './checklistEditorState';
import { moveChecklistItemMutation } from './checklistMutations';
import {
  EMPTY_NOTE_BODY,
  NOTE_BODY_ROOT,
  readNoteBody,
  type NoteBodyBlock,
  type NoteBodyWarning,
} from './noteBody';

/** Состояние сессии в объёме, который нужен экрану (AD-36). */
export type NoteSessionState = RealtimeSessionState;

/**
 * Терминальная причина «контент не загружен» (AC2).
 *
 * Набор контентного слоя плюс `NOTE_DELETED`: удаление заметки приходит кадром
 * движка, а не `GET`-ом, и обязано привести к тому же явному состоянию, а не к
 * пустому экрану (AD-47).
 */
export type NoteSessionUnavailableReason = NoteContentUnavailableReason | 'NOTE_DELETED';

/** Фаза загрузки открытой заметки (AC2). */
export type NoteSessionPhase = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';

/**
 * Причина «правка не принята, документ стал бы слишком большим» (E3H-S3, AC2).
 *
 * Типизированный отказ контентного слоя (`rejected` + `DOCUMENT_TOO_LARGE`,
 * AD-38), а не строка SQLite: причина живёт только пока открыт экран (AD-41) и
 * снимается первым успешно применённым апдейтом. Число берётся ровно из того
 * `limitBytes`, который `receiveRemoteUpdate` положил из
 * `PROTOCOL_LIMITS.maxEncodedDocumentBytes`, — второй константы лимита нет.
 */
export interface NoteSessionDocumentLimit {
  readonly reason: 'DOCUMENT_TOO_LARGE';
  /** Предел документа из контракта, байт. */
  readonly limitBytes: number;
}

/**
 * Почему апдейт зеркала не применён (E4-S4, E4-S5, AC2; AD-38).
 *
 * Код, а не строка: мост и тест различают исход по значению, а не разбирают
 * текст. `SCHEMA_UNSUPPORTED` — документ не по схеме этой сборки (главный случай
 * AC2 S4); `NOTE_TYPE_UNSUPPORTED` — заметка не `TEXT` (порт моста для неё не
 * создаётся, отказ — вторая линия); `SESSION_CLOSED` — сессия уже закрыта, и
 * строка хвоста пережила бы документ, к которому относится;
 * `DOCUMENT_TOO_LARGE` — правка вывела бы документ за
 * `PROTOCOL_LIMITS.maxEncodedDocumentBytes` (E4-S5, AC2), и `limitBytes` несёт
 * ровно предел контракта, а не вторую константу.
 */
export type NoteMirrorRefusalCode =
  | 'SCHEMA_UNSUPPORTED'
  | 'NOTE_TYPE_UNSUPPORTED'
  | 'SESSION_CLOSED'
  | 'DOCUMENT_TOO_LARGE';

/**
 * Исход применения апдейта зеркала (E4-S4, E4-S5, AC2).
 *
 * Отказ — не исключение: путь правки вызывается из обработчика сообщения
 * WebView, и бросать оттуда значило бы менять исход на «что-то сломалось».
 * `applied: false` означает, что документ не тронут: ни структур Yjs, ни строки
 * в `yjs_updates`, ни кадра в сокете. `limitBytes` есть **только** у отказа по
 * пределу документа — это число экран показывает в существующей полоске, и
 * различать причины обязательно: у схемы и у закрытой сессии предела нет.
 */
export type NoteMirrorUpdateResult =
  | { readonly applied: true }
  | {
      readonly applied: false;
      readonly code: 'DOCUMENT_TOO_LARGE';
      /** Предел контракта из `PROTOCOL_LIMITS`, а не вторая константа (E4-S5, AC2). */
      readonly limitBytes: number;
    }
  | {
      readonly applied: false;
      readonly code: Exclude<NoteMirrorRefusalCode, 'DOCUMENT_TOO_LARGE'>;
    };

/**
 * Документ глазами моста WebView (E4-S2; AD-27, AD-43, AD-50).
 *
 * Наружу не отдаётся ни `Y.Doc`, ни подписка на транзакции: только байты полного
 * состояния, применение апдейта зеркала и метаданные гейта. Иначе страница или
 * виджет получили бы владельца контента, а он один — контентный слой (AD-27).
 *
 * `subscribeUpdates` отдаёт обновления **нативного** документа (входящие из сети
 * и локальные правки), но не применённый апдейт зеркала: иначе мост возвращал бы
 * WebView его же правку.
 */
export interface NoteSessionEditorDocument {
  /** `notes.type`: редактор включается только для `TEXT` (UX-DR4, AC5). */
  readonly noteType: string;
  /** `meta.schemaVersion`; `null` — документ не по схеме (AD-43). */
  readonly schemaVersion: number | null;
  /** `clientID` нативного документа: не 1 (AD-43). */
  readonly clientId: number;
  /** Полное состояние нативного документа (`Y.encodeStateAsUpdate`). */
  readState(): Uint8Array;
  /**
   * Апдейт зеркала → нативный `Y.Doc`, а затем строка в `yjs_updates` и
   * `sendUpdate` (E4-S3; AD-5, AD-26, AD-34).
   *
   * Применение синхронное (владелец контента — документ, AD-27), персист и
   * отправка идут очередью портов: мост остаётся без базы и без сокета.
   *
   * Отказ по схеме стоит **до** применения (E4-S4, AC2; AD-43): неизвестная
   * `meta.schemaVersion` или документ вне v1 возвращают код, а `Y.Doc` остаётся
   * байт-в-байт прежним — правка не «применена и не сохранена», а не применена.
   * Сразу за ним, тоже до применения, стоит предел документа (E4-S5, AC2):
   * правка, после которой документ стал бы больше
   * `PROTOCOL_LIMITS.maxEncodedDocumentBytes`, возвращает `DOCUMENT_TOO_LARGE` с
   * `limitBytes` и не оставляет ни строки в `yjs_updates`, ни кадра. Порядок
   * «схема → предел → запись» — часть контракта, а не стиль.
   */
  applyMirrorUpdate(update: Uint8Array): NoteMirrorUpdateResult;
  /** Подписка на живые обновления нативного документа; результат — отписка. */
  subscribeUpdates(listener: (update: Uint8Array) => void): () => void;
}

/**
 * Почему правка пунктов не записана (E9-S2, AC5; AD-38).
 *
 * Ровно словари двух слоёв, которые уже существуют: коды двери записи
 * (`ChecklistMutationRefusalCode`) и коды контентного отказа (`ContentErrorCode`,
 * бросается fence'ом и персистом), плюс `SESSION_CLOSED` — сессия закрыта, и
 * строка хвоста пережила бы документ, к которому относится. Новых кодов нет:
 * неизвестное не превращается в известное (AD-38).
 */
export type NoteChecklistRefusalCode =
  | ChecklistMutationRefusalCode
  | ContentErrorCode
  | 'SESSION_CLOSED';

/** Исход записи пункта через порт чек-листа (AC2–AC4; AD-38). */
export type NoteChecklistMutationResult =
  | {
      readonly ok: true;
      /** Номер строки `yjs_updates`; `null` — документ не изменился. */
      readonly seq: number | null;
      /** `true` — кадр принят сокетом; `false` — строка ждёт соединения. */
      readonly sent: boolean;
      /** Идентификаторы живых пунктов после действия (без текста, AD-39). */
      readonly itemIds: readonly string[];
      /** Число живых пунктов. */
      readonly itemCount: number;
      /** Размер апдейта, байт (0 — правки не было). */
      readonly bytes: number;
    }
  | {
      readonly ok: false;
      readonly code: NoteChecklistRefusalCode;
      /** Предел контракта, который был бы превышен (`DOCUMENT_TOO_LARGE`). */
      readonly limitBytes?: number;
      /** Размер документа, каким он стал бы после правки. */
      readonly documentBytes?: number;
    };

/**
 * Код коллизии документа (E10-S4, AC4; AD-38).
 *
 * Ровно словарь читателя чек-листа плюс контрактный `DOCUMENT_SCHEMA_INVALID`:
 * это те коды, которыми входящий путь называет отвергнутую форму. Второго
 * словаря нет — код приходит из контентного слоя как есть.
 */
export type NoteSessionChecklistCollisionCode = ChecklistErrorCode | 'DOCUMENT_SCHEMA_INVALID';

/** Известен ли код: только словарь читателя и контрактный отказ формы (AD-38). */
const CHECKLIST_COLLISION_CODES: readonly string[] = Object.values(CHECKLIST_ERROR_CODES);

function isChecklistCollisionCode(code: string): code is NoteSessionChecklistCollisionCode {
  return CHECKLIST_COLLISION_CODES.includes(code) || code === 'DOCUMENT_SCHEMA_INVALID';
}

/** Вход записи пунктов: контроллер сам знает `noteId`, поколение и документ. */
export interface NoteSessionChecklistCommit {
  readonly noteId: string;
  readonly generation: number;
  readonly doc: Y.Doc;
  readonly mutation: ChecklistMutation;
  /**
   * Правка — перестановка: число чужих клиентов на момент двери (E10-S3, AC3).
   *
   * Необязательно и только у перестановки: без поля дверь работает как в E9, с
   * ним — сначала политика варианта A (`REORDER_BLOCKED_PEER`), и только потом
   * схема, поколение, предел и запись.
   */
  readonly reorder?: { readonly peerCount: number };
  readonly send: (update: Uint8Array) => boolean;
}

/**
 * Документ глазами чек-листа (E9-S2; AD-27, AD-38, AD-43, AD-50).
 *
 * Почему объект, а не `Y.Doc`. Экрану нужно ровно два действия — прочитать пункты
 * и поправить их, — а запись обязана пройти ту же дверь, что у всего контента
 * (S1). Наружу не уходит ни `Y.Doc`, ни `Y.applyUpdate`: иначе у правки пункта
 * появился бы второй путь, который обошёл бы схему, предел, durable-before-send и
 * очередь кадров (AD-5, AD-25, AD-27).
 *
 * `readItems` — единственное чтение экрана: он отдаёт `{ id, text, checked }` в
 * порядке документа и типизированный отказ кодом (AD-38), но не чинит документ
 * (AD-43). Какой режим авторитета у `checked` — решает S3; здесь строка только
 * показывает то, что вернул ридер.
 */
export interface NoteSessionChecklistDocument {
  /** `notes.type` документа; порт создаётся только для `CHECKLIST`. */
  readonly noteType: string;
  /** `meta.schemaVersion`; `null` — документ вне схемы (AD-43). */
  readonly schemaVersion: number | null;
  /**
   * Вид подтверждённого расписания (E9-S3, AC3, AC4; AD-20, AD-49).
   *
   * `'ONE_TIME'`/`'RECURRING'` — расписание есть, `null` — его нет, `'UNKNOWN'` —
   * ответа не поняли. Значение — данные, а не режим: режим авторитета `checked`
   * выводит чистая функция `checklistCheckAction` (`features/edit-checklist`), и
   * второго резолвера здесь нет.
   */
  readonly scheduleKind: string | null;
  /**
   * Пункты в порядке документа или типизированный отказ чтения (AC1, AC5).
   *
   * Режим передаётся аргументом, а не выводится здесь: в режиме `overlay` `checked`
   * документа не читается вовсе (AD-20), и выбор виден в одном месте — у того, кто
   * решил режим. Без аргумента — режим `document`, поведение S2.
   */
  readItems(mode?: ChecklistCheckReadMode): ChecklistEditorRead;
  /**
   * Одна правка пунктов: схема → поколение → предел → `applyUpdate` →
   * `commitLocalUpdate` (AC2–AC4; AD-5, AD-34, AD-43).
   *
   * Отказ типизирован кодом и не оставляет ни строки `yjs_updates`, ни кадра, а
   * документ остаётся байт-в-байт прежним. Заголовок не пересчитывается: его
   * правило и единственный писатель — S4.
   *
   * При активной коллизии входящего апдейта (E10-S4, AC5) правка отвергается
   * **до** двери кодом коллизии: свой документ валиден, но обмен приостановлен, и
   * второй правки в расходящийся документ не появляется.
   */
  applyChecklistMutation(mutation: ChecklistMutation): Promise<NoteChecklistMutationResult>;
  /**
   * Перестановка пункта на другую позицию (E10-S3, AC2, AC3, AC5; AD-4, AD-38).
   *
   * Отдельный порт, а не мутация в `applyChecklistMutation`: политика варианта A
   * («сессия не видит других клиентов и документ валиден») применяется только на
   * этом пути и **до** мутации. Число видимых клиентов контроллер читает сам, в
   * момент двери, из эфемерного снимка awareness (`handle.getAwareness()`);
   * сокета нет — `0`, как в E9, и это названо, а не спрятано.
   *
   * Исход — тот же контракт, что у остальных правок: `REORDER_BLOCKED_PEER`,
   * `DOCUMENT_SCHEMA_INVALID`, `CHECKLIST_MOVE_OUT_OF_BOUNDS`,
   * `CHECKLIST_UNSUPPORTED_ITEM`, `SESSION_CLOSED`; успех — одна строка
   * `yjs_updates` и один кадр существующим `send` (durable-before-send не
   * переставлен). При активной коллизии входящего апдейта (E10-S4, AC5) —
   * отказ её кодом до двери.
   */
  reorderChecklistItem(itemId: string, toIndex: number): Promise<NoteChecklistMutationResult>;
}

/**
 * Локальная правка: что персистится и чем отправляется (E4-S3, AC1).
 *
 * Порядок «сначала база, потом сокет» задан не здесь, а в `commitLocalUpdate`
 * контентного слоя: контроллер передаёт байты, документ и точку отправки и не
 * повторяет ни проверку лимитов кадра и апдейта, ни планирование заголовка —
 * второго пути правки не появляется (AD-5, AD-26, AD-34).
 */
export interface NoteSessionLocalEdit {
  readonly noteId: string;
  /**
   * Поколение открытого документа: строка хвоста скоупится по
   * `(note_id, generation, seq)`, и `openNoteDocument` открывает документ
   * поколением из проекции (AD-34, AD-35).
   */
  readonly generation: number;
  /** Байты Yjs-апдейта, уже применённого к `Y.Doc` (AD-27). */
  readonly update: Uint8Array;
  /** Документ-владелец: из него единственный писатель читает `notes.title` (AD-26). */
  readonly doc: Y.Doc;
  /**
   * `RealtimeHandle.sendUpdate`: `false` — кадр не ушёл, строка остаётся
   * `acked = 0` и не удаляется (AC2).
   */
  readonly send: (update: Uint8Array) => boolean;
}

/** Что именно показывает экран открытой заметки (AC2, AC3, AC4, AC5). */
export interface NoteSessionView {
  readonly phase: NoteSessionPhase;
  /** Заголовок из `Y.Text('title')`; пустая строка — заголовка нет (AC3). */
  readonly title: string;
  /** Блоки тела из `Y.XmlFragment('body')` (AC4). */
  readonly blocks: readonly NoteBodyBlock[];
  /** Типизированные предупреждения разбора: непонятые узлы, без `throw` (AC4). */
  readonly warnings: readonly NoteBodyWarning[];
  /** Документ открыт: экран может показывать контент. */
  readonly hasDocument: boolean;
  /**
   * Размер отрендеренного документа в байтах (NFR6, AC11).
   *
   * Считается один раз при открытии документа (`Y.encodeStateAsUpdate`) и не
   * пересчитывается на каждый апдейт: это замер, а не состояние экрана, и
   * кодировать полдокумента на каждый кадр было бы дороже пользы.
   */
  readonly documentBytes: number;
  /** Состояние контента для текущей generation (AC2, AC7). */
  readonly contentState: NoteContentState;
  /** Причина `unavailable`; `null` — причины нет (AC2). */
  readonly unavailableReason: NoteSessionUnavailableReason | null;
  /** Последний отказ; `null` — отказов не было. */
  readonly error: string | null;
  /**
   * Отказ по пределу документа; `null` — отказа нет (E3H-S3, AC2).
   *
   * Эфемерное состояние экрана: в SQLite не пишется (AD-41). Заголовок и тело
   * остаются на месте, документа это состояние не отбирает.
   */
  readonly documentLimit: NoteSessionDocumentLimit | null;
  /**
   * Правка доступна: документ открыт, заметка `TEXT` и схема известна
   * (E4-S4, AC1, AC4; AD-43).
   *
   * Решение принимает предикат контентного слоя (`resolveNoteEditability`), а не
   * страница: `meta.schemaVersion` читается из документа, а не из вёрстки
   * (AD-50). Пересчитывается на каждом изменении документа, поэтому чужой
   * апдейт, сменивший схему, выключает правку без перезагрузки экрана.
   */
  readonly editable: boolean;
  /**
   * Почему правка выключена; `null` — правка доступна либо объяснять нечего
   * (E4-S4, AC1, AC3; UX-DR3, UX-DR4).
   *
   * `SCHEMA_UNSUPPORTED` — документ не по схеме этой сборки: экран показывает
   * полоску read-only с текстом из существующего словаря причин. Чек-лист даёт
   * `NOTE_TYPE_UNSUPPORTED`, и полоски у него нет: это штатный нативный
   * read-only, а не поломка. Причина эфемерная и в SQLite не пишется (AD-41).
   */
  readonly readOnlyReason: NoteEditabilityReason | null;
  /** `notes.type` документа: чек-лист рисуется своей веткой экрана (E9-S2, AC1). */
  readonly noteType: string;
  /**
   * `notes.workspace_id` открытой заметки (CAP-2; AD-24, AD-50).
   *
   * Папка, в которую возвращает «назад» без истории: экран открытой заметки
   * обязан уметь построить адрес списка своей папки, а параметры маршрута
   * второго источника не заводят. Значение приходит из уже прочитанной строки
   * проекции (`NoteRow.workspace_id`), а не из нового запроса и не из документа:
   * поле схемы не появляется (AD-43).
   *
   * `null` — строки `notes` ещё нет: черновик живёт в outbox, и его workspace
   * известен только команде `CREATE_NOTE`. Тогда fallback экрана — корень
   * приложения, а не «назад без fallback» (CAP-2).
   */
  readonly workspaceId: string | null;
  /**
   * `notes.updated_at` открытой заметки (CAP-4; AD-24).
   *
   * Дата мета-строки заметки: существующая дата строки проекции, а не новое
   * поле схемы и не дата документа. У черновика строки нет — `null`.
   */
  readonly updatedAt: string | null;
  /**
   * Счётчик изменений документа у чек-листа (E9-S2, AC1).
   *
   * Единственный признак, по которому экран перечитывает пункты: тело `TEXT`
   * меняется ссылкой блоков, а у чек-листа блоков нет. Растёт только у
   * `CHECKLIST`; у `TEXT` остаётся нулём, чтобы лишних публикаций не было.
   */
  readonly checklistRevision: number;
  /**
   * Почему правка пунктов выключена; `null` — доступна (E9-S2, AC5).
   *
   * `SCHEMA_UNSUPPORTED` — та же причина и та же полоска, что у `TEXT`-редактора
   * (второго словаря нет). `NOTE_TYPE_UNSUPPORTED` — заметка не чек-лист.
   */
  readonly checklistReadOnlyReason: NoteEditabilityReason | null;
  /** Состояние realtime-соединения: ровно четыре значения (AC5). */
  readonly connection: RealtimeConnectionStatus;
  /**
   * Код последней диагностики соединения (AD-39: только код, без контента и
   * секретов).
   *
   * Нужен для замера и проверки на устройстве: по индикатору видно состояние, а
   * по коду — почему оно такое. На экран не выводится.
   */
  readonly connectionCode: string | null;
  /** Доступ отозван (`ACCESS_REVOKED`, AD-32): read-only, повторов нет. */
  readonly accessRevoked: boolean;
  /**
   * Есть правка, которую сокет ещё не принял (E9-S5, AC1; AD-5, AD-34).
   *
   * `true` — известно, что хотя бы один локальный коммит не доехал
   * (`sent === false`) либо переотправка на `connected` оставила строки
   * (`remaining > 0`). Снимается доказательством: `remaining === 0` после
   * переотправки. Одной успешной отправки мало — она не говорит, что доехало всё,
   * что лежало в хвосте. Новая сессия (другая пара или `epoch`) начинает с
   * `false`: чужой хвост к ней не относится.
   *
   * Числа строк здесь нет намеренно: точное число знает только чтение хвоста, а
   * после отказа `send` оно неизвестно, и «1» было бы догадкой. Экран показывает
   * это состояние как «сохранено, ждёт отправки», а не как потерю (AD-47).
   */
  readonly pendingSend: boolean;
  /**
   * Сколько **чужих** клиентов видит сессия в этой заметке (E10-S2, AC4).
   *
   * `0` — единственный признак «в заметке один клиент»: собственное присутствие
   * в снимок не входит, поэтому ноль означает «никого, кроме меня». Число
   * приходит из подписки на awareness движка и сбрасывается в `0` при закрытии
   * сессии — второго поля и второго источника у продукта нет.
   *
   * Это **сигнал**, а не доказательство: awareness эфемерен и может теряться
   * (AD-33, контракт 1.1.0 `awarenessPersisted: false`). На экране присутствие не
   * показывается: R7 — про сходимость, а не про присутствие (`ARCHITECTURE-SPINE`
   * `:515`).
   */
  readonly checklistPeers: number;
  /**
   * Код коллизии документа; `null` — коллизии нет (E10-S4, AC4–AC6; AD-43).
   *
   * Значение — «входящий апдейт отвергнут по форме, наша копия документа осталась
   * прежней». Пока код не `null`, правка пунктов приостановлена: чужая правка не
   * применилась, и продолжать писать в документ, который вторая сторона считает
   * другим, значило бы углублять расхождение. Строки пунктов при этом видны —
   * read-only не значит «пусто».
   *
   * Снимается тремя названными путями: сигнал awareness пуст (`checklistPeers`
   * стало `0`), пришёл входящий апдейт, который применяется чисто, или сессия
   * закрыта (вместе с документом). Поле эфемерное: в SQLite не пишется (AD-41), в
   * логи не попадает (AD-39).
   */
  readonly checklistCollisionCode: NoteSessionChecklistCollisionCode | null;
}

/** Исходное состояние: заметка ещё не открыта. Ссылка стабильна. */
export const INITIAL_NOTE_SESSION_VIEW: NoteSessionView = {
  phase: 'idle',
  title: '',
  blocks: [],
  warnings: [],
  hasDocument: false,
  documentBytes: 0,
  contentState: 'missing',
  unavailableReason: null,
  error: null,
  documentLimit: null,
  editable: false,
  readOnlyReason: null,
  noteType: 'TEXT',
  workspaceId: null,
  updatedAt: null,
  checklistRevision: 0,
  checklistReadOnlyReason: null,
  connection: 'offline',
  connectionCode: null,
  accessRevoked: false,
  pendingSend: false,
  checklistPeers: 0,
  checklistCollisionCode: null,
};

/** Заметка глазами экрана: только то, что нужно открытию (AD-26). */
export interface NoteSessionNote {
  readonly noteId: string;
  /** `notes.type` из проекции: от него зависит корень контента (AD-43). */
  readonly noteType: string;
  /** `notes.note_generation` из проекции (AD-35). */
  readonly generation: number;
  /**
   * Вид подтверждённого расписания (E9-S3, AC3, AC4; AD-20, AD-49).
   *
   * `'ONE_TIME'`/`'RECURRING'` — расписание есть, `null` — его нет, `'UNKNOWN'` —
   * ответа не поняли (тогда авторитет `checked` не выводится и экран read-only).
   * Поле необязательно: черновик и старые харнессы его не передают, и отсутствие
   * означает «расписания нет» — ровно то же, что `null`.
   */
  readonly scheduleKind?: string | null;
  /**
   * Документ ещё не подтверждён сервером (E6-S8, AC2; AD-28).
   *
   * `true` — строки `notes` нет, есть только `CREATE_NOTE` и локальный снапшот.
   * Тогда контент не скачивается (скачивать нечего: серверной заметки ещё нет) и
   * сокет не открывается: тикет до `READY` не запрашивается. Документ при этом
   * полноценно редактируется — правки ложатся в `yjs_updates` и уходят, когда
   * заметка станет `READY` и соединение откроется.
   */
  readonly draft?: boolean;
  /**
   * `notes.workspace_id` строки проекции (CAP-2).
   *
   * Необязательно по той же причине, что `scheduleKind`: черновик и старые
   * харнессы его не передают, и отсутствие означает «папка неизвестна» — ровно
   * то же, что `null`. Нового чтения поле не заводит: строка `notes` уже
   * прочитана (`listByIds`), и колонка у неё есть.
   */
  readonly workspaceId?: string | null;
  /** `notes.updated_at` строки проекции; `undefined` — как `null` (CAP-4). */
  readonly updatedAt?: string | null;
}

/** Локальное состояние контента вместе с причиной недоступности (AC2). */
export type NoteSessionAvailability =
  | { readonly state: 'loaded'; readonly reason: null }
  | { readonly state: 'missing'; readonly reason: null }
  | { readonly state: 'unavailable'; readonly reason: NoteContentUnavailableReason };

/** Входные данные открытия: ключ сессии и её состояние (AC6, AC8). */
export interface NoteSessionActivation {
  /** Пользователь; `null` — сессии нет, сокет не открывается. */
  readonly userId: string | null;
  readonly noteId: string;
  /** Поколение сессии: его смена закрывает прошлый сокет (AD-36). */
  readonly epoch: number;
  readonly sessionState: NoteSessionState;
}

/** Порты движка realtime: инъекция ради теста-стража (AC8). */
export interface NoteSessionRealtimePort {
  /** Открывает (или обновляет) соединение пары; идемпотентно (AD-33). */
  open(input: OpenRealtimeInput): RealtimeHandle;
  /** Закрывает соединение пары; для отсутствующего — no-op. */
  close(target: RealtimeTarget): void;
}

/**
 * Зависимости контроллера.
 *
 * Всё, что тест обязан подменить, приходит сюда: чтение проекции и состояния
 * контента, открытие документа, `GET`, приём апдейта, компакция, движок
 * соединений, тикет, `AppState` и часы поколения. Ни одного импорта этих
 * движков внутри: контроллер не «второй композиционный корень», а чистое ядро
 * (AD-41).
 */
export interface NoteSessionDeps {
  readonly readNote: (noteId: string) => Promise<NoteSessionNote | null>;
  readonly readAvailability: (note: NoteSessionNote) => Promise<NoteSessionAvailability>;
  readonly openDocument: (note: NoteSessionNote) => Promise<Y.Doc>;
  /** Скачивание контента; `undefined` — только локальные данные (тест/офлайн). */
  readonly downloadContent?: (note: NoteSessionNote) => Promise<NoteContentLoadResult>;
  readonly receiveUpdate: (input: {
    readonly noteId: string;
    readonly generation: number;
    readonly update: Uint8Array;
    readonly doc: Y.Doc;
  }) => Promise<unknown>;
  /**
   * Durable state vector пары (E6-S7; AD-30, AD-34).
   *
   * Порт, а не вызов компакции: порядок «тикеты → Yjs-обмен → компакция» держит
   * оркестратор сессии, и компакция выполняется один раз по DV **этого** прогона.
   * Контроллер только запоминает последний DV (свежий покрывает предыдущие),
   * чтобы не открыть второй путь компакции.
   */
  readonly recordDurableStateVector: (input: {
    readonly noteId: string;
    readonly generation: number;
    readonly durableStateVector: Uint8Array;
  }) => void;
  /**
   * Локальный коммит правки (E6-S7, AC3).
   *
   * Зовётся после того, как `commitLocalUpdate` записал строку в `yjs_updates` и
   * отправил кадр: сессии синхронизации есть что синхронизировать, и она
   * просыпается событием среза, а не таймером.
   */
  readonly onLocalCommit?: () => void;
  /**
   * «Сначала база, потом сокет» для правки из зеркала (E4-S3, AC1).
   *
   * Порт, а не импорт: контроллер не открывает базу сам, а тест подменяет
   * координатор фейковой базой и фейковым сокетом. В приложении сюда приходит
   * `commitLocalUpdate` контентного слоя — он же проверяет лимиты кадра и
   * апдейта до записи и планирует пересчёт заголовка (AD-5, AD-26, AD-34).
   */
  readonly commitLocalUpdate: (input: NoteSessionLocalEdit) => Promise<unknown>;
  /**
   * Дверь записи пунктов чек-листа (E9-S2; AD-5, AD-25, AD-43).
   *
   * Порт, а не импорт: контроллер не открывает базу сам (AD-50), а тест
   * подменяет дверь настоящей SQLite. В приложении сюда приходит
   * `commitChecklistMutation` контентного слоя — она же проверяет схему, предел и
   * пишет строку `yjs_updates` до отправки. Без этого порта чек-лист остаётся
   * read-only: `readChecklistDocument()` возвращает `null`, и второй путь записи
   * не появляется.
   */
  readonly commitChecklistMutation?: (
    input: NoteSessionChecklistCommit,
  ) => Promise<CommitChecklistMutationResult>;
  /**
   * Переотправка неподтверждённого хвоста на `connected` (E9-S5, AC1, AC2;
   * AD-5, AD-30, AD-34, AD-35).
   *
   * Порт, а не импорт: контроллер не открывает базу и не читает `yjs_updates`
   * (AD-50), а тест подменяет переотправку счётчиком. В приложении сюда приходит
   * `resendPendingTail` контентного слоя: она читает `readTail` по паре
   * `(noteId, generation)`, шлёт байты существующим `sendUpdate` и ничего не
   * пишет — `acked` ставит только компакция (AD-34 + Q1).
   *
   * Необязателен по той же причине, что и дверь чек-листа: без порта поведение
   * прежнее (хвост не переотправляется), и второй путь отправки не появляется.
   * Триггер один и он существующий — переход статуса в `connected`; ни таймера,
   * ни шага сессии, ни второго оркестратора здесь нет.
   */
  readonly resendPendingTail?: (input: {
    readonly noteId: string;
    readonly generation: number;
    readonly send: (update: Uint8Array) => boolean;
  }) => Promise<ResendPendingTailOutcome>;
  readonly realtime: NoteSessionRealtimePort;
  readonly ticketProvider: TicketProvider;
  readonly appState?: AppStateLike;
  /** Текущее поколение сессии — читается в момент вызова (AD-36). */
  readonly getEpoch: () => number;
  /** Guard бюджета: открытая заметка не вытесняется (AD-55). */
  readonly setOpenNoteId: (noteId: string | null) => void;
  /**
   * Тот же повтор сессии, пока `userId` пуст.
   *
   * Своего интервала у заметки нет: таймер один и живёт в контроллере сессии.
   */
  readonly recoverPrincipal?: () => Promise<void>;
}

/** Публичный контроллер открытой заметки (AC8). */
export interface NoteSessionController {
  getView(): NoteSessionView;
  subscribe(listener: () => void): () => void;
  /** Открывает заметку для ключа; смена ключа = одно закрытие и одно открытие. */
  activate(input: NoteSessionActivation): Promise<void>;
  /** Закрывает сессию и снимает защиту от вытеснения. */
  deactivate(): void;
  /** Повтор загрузки; терминальный `unavailable` не повторяется (AC2). */
  retry(): Promise<void>;
  /**
   * Документ для моста WebView или `null`, если моста быть не должно (E4-S2).
   *
   * Владелец документа остаётся здесь: наружу уходят байты состояния, применение
   * апдейта и подписка, а не сам `Y.Doc` (AD-27, AD-50).
   */
  readEditorDocument(): NoteSessionEditorDocument | null;
  /**
   * Документ для экрана чек-листа или `null` (E9-S2, AC1–AC5).
   *
   * `null` — документа нет, заметка не `CHECKLIST` или запись не подключена:
   * тогда чек-лист рисуется read-only, и ни одного действия не существует.
   * Владелец документа остаётся здесь (AD-27, AD-50).
   */
  readChecklistDocument(): NoteSessionChecklistDocument | null;
  /** Дожидается обработки очереди портов (тесты и диагностика). */
  settle(): Promise<void>;
  /** Отписывает подписчиков; после вызова контроллер не работает. */
  dispose(): void;
}

interface ActiveSession {
  readonly key: string;
  readonly userId: string | null;
  readonly noteId: string;
  readonly epoch: number;
  sessionState: NoteSessionState;
  noteType: string;
  generation: number;
  /**
   * Вид подтверждённого расписания (E9-S3, AC3, AC4).
   *
   * Читается один раз при открытии из `raw_json` строки проекции: `null` —
   * расписания нет, `'UNKNOWN'` — ответа не поняли. Авторитет `checked` по нему
   * решает чистая функция `checklistCheckAction`, а не контроллер (AD-20, AD-49).
   */
  scheduleKind: string | null;
  /**
   * Папка и дата строки проекции (CAP-2, CAP-4).
   *
   * Читаются один раз при открытии из той же строки `notes`, что и `noteType`:
   * второго запроса и второго источника нет. Черновик строки не имеет — оба
   * поля `null`.
   */
  workspaceId: string | null;
  updatedAt: string | null;
  /** Счётчик изменений документа у чек-листа (E9-S2, AC1). */
  checklistRevision: number;
  doc: Y.Doc | null;
  handle: RealtimeHandle | null;
  unsubscribeStatus: (() => void) | null;
  /**
   * Отписка от числа видимых клиентов (E10-S2, AC4).
   *
   * Одна на сессию, как и подписка на статус: повторный `openRealtime` для той
   * же пары возвращает тот же handle, и вторая подписка удвоила бы слушателей.
   */
  unsubscribeAwareness: (() => void) | null;
  detachDocument: (() => void) | null;
  /** Очередь портов: кадры обрабатываются строго по одному (AC4). */
  queue: Promise<void>;
  /** Идёт загрузка: повторный `activate`/`retry` не запускает вторую. */
  busy: boolean;
  /** Сессия закрыта: результаты запаздывающих промисов отбрасываются. */
  closing: boolean;
  /**
   * Статус соединения, который сессия уже видела (E9-S5, AC1).
   *
   * Нужен ровно для одного: отличить **переход** в `connected` от повторного
   * уведомления с тем же статусом. Переотправка хвоста вешается на переход, а не
   * на «статус равен `connected`»: иначе каждое уведомление движка об изменении
   * кода ошибки при живом соединении слало бы кадры, а это новая частота
   * отправки, которой никто не просил (AD-30).
   */
  connectionStatus: RealtimeConnectionStatus;
}

function sessionKey(input: NoteSessionActivation): string {
  return `${input.userId ?? ''}\u0000${input.noteId}\u0000${input.epoch}`;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : COPY.errors.noteContentLoad;
}

/** Та же причина: сравнение по значению, иначе `publish` эмитит на каждый кадр. */
function sameDocumentLimit(
  left: NoteSessionDocumentLimit | null,
  right: NoteSessionDocumentLimit | null,
): boolean {
  if (left === null || right === null) return left === right;

  return left.reason === right.reason && left.limitBytes === right.limitBytes;
}

/**
 * Читает исход приёма апдейта в объёме, который нужен экрану (E3H-S3, AC2).
 *
 * `deps.receiveUpdate` типизирован как `Promise<unknown>`: очередь не обязана
 * знать форму контентного слоя (AD-50), а мок теста может вернуть что угодно.
 * Поэтому отказ распознаётся по контракту `DOCUMENT_TOO_LARGE` (AD-38), а не
 * приведением типа: неизвестный `reason` не становится причиной предела.
 *
 * Три исхода: отказ ставит причину, успешное применение её снимает (`null`), а
 * карантин или пустой ответ не трогают (`undefined`): причина снимается только
 * тем апдейтом, который действительно применён.
 */
function readDocumentLimit(result: unknown): NoteSessionDocumentLimit | null | undefined {
  if (typeof result !== 'object' || result === null) return undefined;

  const candidate = result as {
    readonly applied?: unknown;
    readonly rejected?: unknown;
    readonly reason?: unknown;
    readonly limitBytes?: unknown;
  };

  if (candidate.rejected === true && candidate.reason === 'DOCUMENT_TOO_LARGE') {
    return typeof candidate.limitBytes === 'number'
      ? { reason: 'DOCUMENT_TOO_LARGE', limitBytes: candidate.limitBytes }
      : undefined;
  }

  return candidate.applied === true ? null : undefined;
}

/**
 * Читает исход приёма апдейта в объёме коллизии (E10-S4, AC4–AC6; AD-38, AD-43).
 *
 * `deps.receiveUpdate` типизирован как `Promise<unknown>`: очередь не обязана
 * знать форму контентного слоя (AD-50), а мок теста может вернуть что угодно.
 * Поэтому отказ распознаётся по контракту `DOCUMENT_SCHEMA_INVALID`, а код
 * принимается только из существующего словаря; неизвестный код не превращается в
 * известный, а заменяется контрактной причиной, которую этот исход и называет.
 *
 * Три исхода, как у предела: отказ по форме ставит код, успешное применение его
 * снимает (`null` — пришёл чистый апдейт), а карантин и пустой ответ не трогают
 * (`undefined`): карантин — не «применено» и не «документ плох по форме».
 */
function readChecklistCollision(
  result: unknown,
): NoteSessionChecklistCollisionCode | null | undefined {
  if (typeof result !== 'object' || result === null) return undefined;

  const candidate = result as {
    readonly applied?: unknown;
    readonly rejected?: unknown;
    readonly reason?: unknown;
    readonly code?: unknown;
  };

  if (candidate.rejected === true && candidate.reason === 'DOCUMENT_SCHEMA_INVALID') {
    return typeof candidate.code === 'string' && isChecklistCollisionCode(candidate.code)
      ? candidate.code
      : 'DOCUMENT_SCHEMA_INVALID';
  }

  return candidate.applied === true ? null : undefined;
}

/**
 * Читает исход отправки локального коммита (E9-S5, AC1; AD-5).
 *
 * `deps.commitLocalUpdate` типизирован как `Promise<unknown>`: очередь не обязана
 * знать форму контентного слоя (AD-50), а мок теста может вернуть что угодно.
 * Поэтому `sent` распознаётся по контракту `CommitLocalUpdateResult`, а не
 * приведением: без числа исход неизвестен, и состояние «не передано» не
 * выдумывается.
 */
function readSent(result: unknown): boolean | undefined {
  if (typeof result !== 'object' || result === null) return undefined;

  const sent = (result as { readonly sent?: unknown }).sent;

  return typeof sent === 'boolean' ? sent : undefined;
}

/** Соединения нет и не будет: `REJECTED`/`LOGGED_OUT` — read-only (AC5). */
function connectionForSession(state: NoteSessionState): RealtimeConnectionStatus {
  return state === 'REJECTED' || state === 'LOGGED_OUT' ? 'read-only' : 'offline';
}

/**
 * Читает пункты, не давая типизированному отказу стать исключением (E9-S2, AC5).
 *
 * Отказ формы (`ChecklistSchemaError`: строковый `text`, лишнее поле, дубликат
 * `id`) уходит наружу **своим кодом** — экран показывает его как есть, а не
 * выдумывает текст (AD-38). Всё остальное здесь — документ вне схемы v1: корень
 * `items`, созданный другим типом Yjs, читается исключением, и это тот же
 * `DOCUMENT_SCHEMA_INVALID`, которым отвечает дверь записи (AD-43). Документ не
 * «чинится» ни при каком исходе: функция только читает.
 */
function readChecklistDocumentItems(
  doc: Y.Doc,
  mode: ChecklistCheckReadMode = 'document',
): ChecklistEditorRead {
  try {
    // `checked` документа читается **только** в режиме `document` (AD-20, AD-49):
    // и при `overlay`, и при `unsupported` авторитет у него не тот, и «прочитать,
    // чтобы выбросить» не появляется даже как привычка.
    return {
      ok: true,
      items:
        mode === 'document'
          ? readChecklistItemsWithChecked(doc)
          : readChecklistItems(doc).map((item) => ({ ...item, checked: false })),
    };
  } catch (error) {
    if (error instanceof ChecklistSchemaError) {
      return { ok: false, code: error.code };
    }

    return { ok: false, code: 'DOCUMENT_SCHEMA_INVALID' };
  }
}

/** Отказ двери записи, брошенный исключением, — тем же кодом (AD-38). */
function refusalFromThrow(error: unknown): NoteChecklistMutationResult {
  if (error instanceof ContentError) {
    return { ok: false, code: error.code };
  }

  throw error;
}

/**
 * Создаёт контроллер открытой заметки.
 *
 * Один экземпляр на экран: он держит документ, сокет и очередь кадров, поэтому
 * второй контроллер на тот же `noteId` означал бы второй документ и второй
 * набор подписок (AD-27).
 */
export function createNoteSession(deps: NoteSessionDeps): NoteSessionController {
  const listeners = new Set<() => void>();
  let view: NoteSessionView = INITIAL_NOTE_SESSION_VIEW;
  let active: ActiveSession | null = null;
  let disposed = false;
  /**
   * Очередь правок пунктов (E9-S2, AC2–AC4).
   *
   * Дверь записи считает апдейт от состояния документа, поэтому две правки,
   * начатые одновременно, посчитались бы от одного состояния и вторая потеряла
   * бы первую. Здесь они выполняются строго по одной — как кадры в `session.queue`
   * у входящего пути, — а документ по-прежнему остаётся один (AD-27).
   */
  let checklistQueue: Promise<unknown> = Promise.resolve();

  function emit(): void {
    for (const listener of Array.from(listeners)) listener();
  }

  function publish(patch: Partial<NoteSessionView>): void {
    const next: NoteSessionView = { ...view, ...patch };

    if (
      next.phase === view.phase &&
      next.title === view.title &&
      next.blocks === view.blocks &&
      next.warnings === view.warnings &&
      next.hasDocument === view.hasDocument &&
      next.documentBytes === view.documentBytes &&
      next.contentState === view.contentState &&
      next.unavailableReason === view.unavailableReason &&
      next.error === view.error &&
      sameDocumentLimit(next.documentLimit, view.documentLimit) &&
      next.editable === view.editable &&
      next.readOnlyReason === view.readOnlyReason &&
      next.noteType === view.noteType &&
      next.workspaceId === view.workspaceId &&
      next.updatedAt === view.updatedAt &&
      next.checklistRevision === view.checklistRevision &&
      next.checklistReadOnlyReason === view.checklistReadOnlyReason &&
      next.connection === view.connection &&
      next.connectionCode === view.connectionCode &&
      next.accessRevoked === view.accessRevoked &&
      next.pendingSend === view.pendingSend &&
      next.checklistPeers === view.checklistPeers &&
      next.checklistCollisionCode === view.checklistCollisionCode
    ) {
      return;
    }

    view = next;
    emit();
  }

  /** Публикация в рамках сессии: результат запаздывающего промиса не воскрешает экран. */
  function publishFor(session: ActiveSession, patch: Partial<NoteSessionView>): void {
    if (disposed || session.closing || active !== session) return;
    publish(patch);
  }

  /** Документ изменился (локальный апдейт из очереди или применение снапшота). */
  function refreshDocument(session: ActiveSession): void {
    const doc = session.doc;
    if (doc === null) return;

    // Корень `body` материализуется только у `TEXT`: у чек-листа контент живёт
    // в `items` (AD-43), и создавать ему чужой корень значило бы испортить
    // документ, который потом проверит guard схемы.
    const body =
      session.noteType === 'TEXT' ? readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT)) : EMPTY_NOTE_BODY;

    // Схема проверяется на каждом изменении документа, а не один раз при
    // открытии (E4-S4, AC1, AC5; AD-43): чужой апдейт, сменивший
    // `meta.schemaVersion`, обязан выключить правку до следующей транзакции.
    const schemaVersion = readDocumentSchemaVersion(doc);
    const editability = resolveNoteEditability({
      noteType: session.noteType,
      schemaVersion,
    });

    // Второй предикат — для пунктов (E9-S2, AC1, AC5): тот же вход, тот же
    // словарь причин, но другой ответ. `TEXT`-редактор им не ослабляется.
    const checklist = resolveChecklistEditability({
      noteType: session.noteType,
      schemaVersion,
    });

    // Пункты перечитываются по счётчику: у чек-листа нет блоков, и без него
    // экран не узнал бы, что добавили строку, пока не сменится что-то ещё.
    if (session.noteType === 'CHECKLIST') {
      session.checklistRevision += 1;
    }

    publishFor(session, {
      // Заголовок — по единому правилу контентного слоя (E9-S4): у `TEXT` это
      // `Y.Text('title')`, у `CHECKLIST` — ручной заголовок или первый непустой
      // пункт. Экран читает документ, а не колонку `notes.title`, поэтому не
      // ждёт дебаунса и не «мигает» (AD-26). Пустой ответ (нет заголовка или
      // документ вне схемы) — пустая строка: решение «показать плейсхолдер»
      // принимает вид экрана.
      title: resolveNoteTitle(doc) ?? '',
      blocks: body.blocks,
      warnings: body.warnings,
      editable: editability.editable,
      readOnlyReason: editability.reason,
      noteType: session.noteType,
      checklistRevision: session.checklistRevision,
      checklistReadOnlyReason: checklist.reason,
    });
  }

  function attachDocument(session: ActiveSession, doc: Y.Doc): void {
    session.doc = doc;

    const onUpdate = (): void => {
      refreshDocument(session);
    };

    doc.on('update', onUpdate);
    session.detachDocument = () => {
      doc.off('update', onUpdate);
    };

    // Размер отрендеренного документа — один замер на открытие (AC11).
    let documentBytes = 0;

    try {
      documentBytes = Y.encodeStateAsUpdate(doc).length;
    } catch {
      // Нечитаемый документ уже отвергнут guard'ом контентного слоя; здесь
      // замер не имеет права уронить открытие.
      documentBytes = 0;
    }

    publishFor(session, { documentBytes });
  }

  /** Очередь портов: ошибка задачи попадает в состояние, а не в консоль (AC4). */
  function enqueue(session: ActiveSession, task: () => Promise<unknown>): void {
    session.queue = session.queue.then(async () => {
      if (session.closing || active !== session) return;

      try {
        await task();
      } catch (error) {
        if (session.closing || active !== session) return;
        publish({ error: toErrorMessage(error) });
      }
    });
  }

  function openRealtime(session: ActiveSession): void {
    if (session.userId === null) {
      publishFor(session, { connection: connectionForSession(session.sessionState) });
      // Сокет без `userId` не открывается (AD-33). Повтор — тот же, что у
      // сессии, не второй интервал.
      void Promise.resolve()
        .then(() => deps.recoverPrincipal?.())
        .catch(() => {
          // Отказ повтора не логируется: в нём может быть тело ответа (AD-39).
        });

      return;
    }

    const userId = session.userId;

    // Движок открывает соединение асинхронно и не бросает на сетевых отказах, но
    // бросающий порт (дефект сборки URL, испорченный state vector) не имеет права
    // превратиться в unhandled rejection: экран обязан остаться живым.
    let handle: RealtimeHandle;

    try {
      handle = deps.realtime.open({
      userId,
      noteId: session.noteId,
      // Сокет открывается только в `AUTHENTICATED`: в `DEGRADED` токен не
      // обновлён (AD-36), в `REJECTED` заметка read-only (AC6).
      enabled: session.sessionState === 'AUTHENTICATED',
      sessionState: session.sessionState,
      ticketProvider: deps.ticketProvider,
      appState: deps.appState,
      getEpoch: () => deps.getEpoch(),
      getStateVector: () =>
        session.doc === null ? new Uint8Array() : Y.encodeStateVector(session.doc),
      onUpdate: (bytes: Uint8Array, meta: RealtimeUpdateMeta) => {
        const doc = session.doc;
        if (doc === null) return;

        // Порядок «persist → apply» внутри `receiveRemoteUpdate` (S4); экран не
        // применяет апдейты сам и не дублирует эту последовательность.
        // Результат читается (E3H-S3, AC2): отказ по пределу документа обязан
        // дойти до экрана, иначе пользователь не узнает, что правка не принята.
        enqueue(session, async () => {
          const result = await deps.receiveUpdate({
            noteId: session.noteId,
            generation: meta.generation,
            update: bytes,
            doc,
          });
          const documentLimit = readDocumentLimit(result);

          if (documentLimit !== undefined) {
            publishFor(session, { documentLimit });
          }

          // Коллизия формы (E10-S4, AC4, AC6): отказ по форме публикует код,
          // чистый апдейт его снимает. Карантин не трогает ни то, ни другое —
          // он не «применено» и не «документ отвергнут по форме».
          const collision = readChecklistCollision(result);

          if (collision !== undefined) {
            publishFor(session, { checklistCollisionCode: collision });
          }
        });
      },
      onDurableStateVector: (bytes: Uint8Array, meta: RealtimeGenerationMeta) => {
        // Порядок очереди сохраняется: DV запоминается после применения
        // апдейтов, поэтому компакция увидит документ, к которому он относится.
        enqueue(session, async () => {
          deps.recordDurableStateVector({
            noteId: session.noteId,
            generation: meta.generation,
            durableStateVector: bytes,
          });
        });
      },
      onAccessRevoked: () => {
        revokeAccess(session);
      },
      onNoteDeleted: () => {
        markDeleted(session);
      },
      });
    } catch (error) {
      publishFor(session, {
        connection: 'offline',
        connectionCode: 'SOCKET_FAILED',
        error: toErrorMessage(error),
      });

      return;
    }

    session.handle = handle;

    // Число видимых клиентов (E10-S2, AC4): единственная подписка на awareness и
    // единственное поле продукта. Гвард тот же, что у статуса: повторный
    // `openRealtime` по той же паре возвращает тот же handle.
    if (session.unsubscribeAwareness === null) {
      session.unsubscribeAwareness = handle.subscribeAwareness((peers: number) => {
        publishFor(session, {
          checklistPeers: peers,
          // «Другого клиента больше не видно» — названное правило снятия коллизии
          // (E10-S4, AC6): сигнал пуст, правка снова доступна. Пока клиент виден,
          // код остаётся: чужая правка всё ещё не применена, и второй писатель в
          // заметке есть. Это не «забыли сбросить», а единственное условие снятия
          // по сигналу (второе — чистый входящий апдейт).
          ...(peers > 0 ? {} : { checklistCollisionCode: null }),
        });
      });
    }

    // Повторный `openRealtime` для той же пары возвращает тот же handle: вторая
    // подписка удвоила бы слушателей и утекла бы при закрытии.
    if (session.unsubscribeStatus === null) {
      session.unsubscribeStatus = handle.subscribeStatus((status: RealtimeStatus) => {
        // Переход, а не «статус равен `connected`» (E9-S5): движок уведомляет и
        // об изменении кода ошибки, не меняя статус, и переотправка хвоста на
        // каждое такое уведомление была бы новой частотой кадров.
        const previous = session.connectionStatus;
        session.connectionStatus = status.status;

        publishFor(session, {
          connection: status.status,
          connectionCode: status.lastError?.code ?? null,
        });

        if (status.status === 'connected' && previous !== 'connected') {
          resendTail(session);
        }
      });
    }

    const status = handle.getStatus();
    // Первое чтение статуса — не переход: соединения в этой сессии ещё не было,
    // и переотправку запускает только уведомление подписки. Повторный
    // `openRealtime` по той же паре при уже живом сокете тоже не переход: хвост
    // уже переотправлялся на своём `connected`.
    session.connectionStatus = status.status;

    publishFor(session, {
      connection: status.status,
      connectionCode: status.lastError?.code ?? null,
      // Текущее число чужих клиентов: подписка уведомляет только об изменениях,
      // а экран мог открыться при уже применённом чужом awareness.
      checklistPeers: handle.getAwareness().size,
    });
  }

  /**
   * Переотправляет неподтверждённый хвост пары на переходе в `connected`
   * (E9-S5, AC1, AC2; AD-5, AD-30, AD-34, AD-35, AD-36).
   *
   * Почему задача идёт в существующую очередь портов. Очередь держит порядок
   * кадров и порядок применения входящих апдейтов (AC4); переотправка — такое же
   * действие над документом/сокетом, и отдельная очередь дала бы второй порядок.
   *
   * Почему гварды перепроверяются внутри. Пока задача ждала очереди, сессию могли
   * закрыть (`closing`, `doc.destroy()`, handle обнулён) или сменить `epoch`
   * (logout/новый пользователь): отправлять байты прошлого поколения нельзя
   * (AD-36). Гварды — те же, что у порта чек-листа.
   *
   * Почему `send` читает handle в момент вызова. Сокет мог закрыться посреди
   * прохода; `?? false` останавливает очередь на первой строке, и оставшиеся
   * строки ждут следующего `connected` — без цикла, таймера и повторов.
   */
  function resendTail(session: ActiveSession): void {
    const resend = deps.resendPendingTail;

    if (resend === undefined) return;

    enqueue(session, async () => {
      if (session.closing || active !== session || deps.getEpoch() !== session.epoch) return;

      // Поколение — то же, что у открытого документа и у правок: строки хвоста
      // скоупятся парой `(note_id, generation)`, и чужая generation не
      // отправляется (AD-35).
      const outcome = await resend({
        noteId: session.noteId,
        generation: session.generation,
        send: (bytes: Uint8Array) => session.handle?.sendUpdate(bytes) ?? false,
      });

      if (session.closing || active !== session || deps.getEpoch() !== session.epoch) return;

      // Отказ чтения оставляет состояние «не передано» как есть: прохода не было,
      // и объявлять «всё отправлено» нечем. Успешный проход снимает флаг только
      // при `remaining === 0` — одной принятой строки для этого мало (AD-5).
      if (!outcome.ok) return;

      publishFor(session, { pendingSend: outcome.remaining > 0 });
    });
  }

  /** `ACCESS_REVOKED`: закрыть сокет, read-only, без переподключений (AD-32). */
  function revokeAccess(session: ActiveSession): void {
    session.unsubscribeStatus?.();
    session.unsubscribeStatus = null;
    session.handle = null;

    if (session.userId !== null) {
      deps.realtime.close({ userId: session.userId, noteId: session.noteId });
    }

    publishFor(session, { connection: 'read-only', accessRevoked: true, error: null });
  }

  /** `NOTE_DELETED`: соединение закрывается, экран показывает явное состояние. */
  function markDeleted(session: ActiveSession): void {
    session.unsubscribeStatus?.();
    session.unsubscribeStatus = null;
    session.handle = null;

    if (session.userId !== null) {
      deps.realtime.close({ userId: session.userId, noteId: session.noteId });
    }

    publishFor(session, {
      phase: 'unavailable',
      unavailableReason: 'NOTE_DELETED',
      contentState: 'unavailable',
      connection: 'offline',
    });
  }

  /**
   * Открытие контента: локальные данные → (если их нет) сеть → документ → сокет.
   *
   * Повторный вход (retry) не пересоздаёт документ и не сбрасывает показанный
   * контент: при открытом документе задача сводится к повторному открытию
   * соединения (AC2).
   */
  async function start(session: ActiveSession): Promise<void> {
    if (session.busy || session.closing || disposed) return;

    session.busy = true;

    try {
      const note = await deps.readNote(session.noteId);

      if (session.closing || active !== session) return;

      if (note === null) {
        // Проекции нет — это не терминальная причина, а неудачное чтение:
        // повтор осмыслен (AC2 различает `error` и `unavailable`).
        publishFor(session, {
          phase: 'error',
          error: COPY.errors.noteMissingLocal,
          hasDocument: false,
        });

        return;
      }

      session.noteType = note.noteType;
      session.generation = note.generation;
      session.scheduleKind = note.scheduleKind ?? null;
      session.workspaceId = note.workspaceId ?? null;
      session.updatedAt = note.updatedAt ?? null;

      // Папка и дата — из той же строки проекции, что тип и поколение (CAP-2,
      // CAP-4). Публикуются сразу: экран строит fallback «назад» и мета-строку
      // независимо от того, скачается ли контент.
      publishFor(session, {
        workspaceId: session.workspaceId,
        updatedAt: session.updatedAt,
      });

      // Черновик (E6-S8, AC2): локальный документ есть, а строки `notes` нет.
      // Скачивать нечего — серверной заметки ещё не существует, — и сокет до
      // `READY` не открывается: тикет на несуществующую заметку был бы отказом,
      // выглядящим как поломка (AD-28). Правки при этом durable: они ложатся в
      // `yjs_updates` и остаются `acked = 0` до появления соединения (AD-5).
      const draft = note.draft === true;

      if (session.doc === null && !draft) {
        const availability = await deps.readAvailability(note);

        if (session.closing || active !== session) return;

        // «Можно скачать» — живая сессия и включённый загрузчик, не NetInfo.
        // `EVICTED` — единственная нетерминальная причина: список причин здесь
        // не копируется, признак один — `isTerminalUnavailableReason`.
        const recoverEvicted =
          availability.state === 'unavailable' &&
          !isTerminalUnavailableReason(availability.reason) &&
          session.sessionState === 'AUTHENTICATED' &&
          deps.downloadContent !== undefined;

        if (availability.state === 'unavailable' && !recoverEvicted) {
          // Терминальная причина, `DEGRADED` или выключенный загрузчик:
          // до `GET` не доходим. `EVICTED` без возможности скачать — тот же
          // экран `unavailable`, не `error` с повтором.
          publishFor(session, {
            phase: 'unavailable',
            unavailableReason: availability.reason,
            contentState: 'unavailable',
            hasDocument: false,
            error: null,
          });

          return;
        }

        if (availability.state === 'missing' || recoverEvicted) {
          if (deps.downloadContent === undefined) {
            publishFor(session, {
              phase: 'error',
              error: COPY.noteView.loadContentFailed,
              hasDocument: false,
            });

            return;
          }

          publishFor(session, { phase: 'loading', error: null, unavailableReason: null });

          const result = await deps.downloadContent(note);

          if (session.closing || active !== session) return;

          if (result.kind === 'unavailable') {
            publishFor(session, {
              phase: 'unavailable',
              unavailableReason: result.reason,
              contentState: 'unavailable',
              hasDocument: false,
            });

            return;
          }
        }

        const doc = await deps.openDocument(note);

        if (session.closing || active !== session) {
          doc.destroy();

          return;
        }

        attachDocument(session, doc);
      } else if (session.doc === null) {
        // Документ черновика уже на диске: его создала транзакция `CREATE_NOTE`
        // (E6-S8, AC1), поэтому открытие — обычный `snapshot + tail`, без сети.
        const doc = await deps.openDocument(note);

        if (session.closing || active !== session) {
          doc.destroy();

          return;
        }

        attachDocument(session, doc);
      }

      publishFor(session, {
        phase: 'ready',
        hasDocument: true,
        contentState: 'loaded',
        unavailableReason: null,
        error: null,
        // Та же единая точка, что у писателя и у `refreshDocument` (E9-S4).
        title: session.doc === null ? '' : resolveNoteTitle(session.doc) ?? '',
      });
      refreshDocument(session);

      // Сокет — только у подтверждённой заметки (E6-S8, AC2; AD-28). Черновик
      // остаётся `offline`: его правки уже durable, а соединение появится, когда
      // заметка станет `READY` и экран откроется снова.
      if (draft) {
        publishFor(session, { connection: 'offline' });
      } else {
        openRealtime(session);
      }
    } catch (error) {
      publishFor(session, {
        // Уже показанный контент не теряется: ошибка дописывается к `ready`.
        phase: session.doc === null ? 'error' : 'ready',
        hasDocument: session.doc !== null,
        error: toErrorMessage(error),
      });
    } finally {
      session.busy = false;
    }
  }

  function closeSession(session: ActiveSession): void {
    session.closing = true;
    session.unsubscribeStatus?.();
    session.unsubscribeStatus = null;
    session.unsubscribeAwareness?.();
    session.unsubscribeAwareness = null;
    session.handle = null;

    // Число видимых клиентов — свойство соединения: закрыли сессию — ноль
    // (E10-S2, AC5). Сброс явный, а не «следствие новой сессии»: экран не
    // должен показывать чужих клиентов после закрытия заметки. При `dispose`
    // публиковать некому — контроллер уже снят с экрана. Коллизия — тоже
    // свойство сессии: без документа и сигнала её нечем подтвердить, поэтому она
    // снимается тем же закрытием (E10-S4, AC6).
    if (!disposed) publish({ checklistPeers: 0, checklistCollisionCode: null });

    if (session.userId !== null) {
      deps.realtime.close({ userId: session.userId, noteId: session.noteId });
    }

    session.detachDocument?.();
    session.detachDocument = null;

    if (session.doc !== null) {
      session.doc.destroy();
      session.doc = null;
    }

    if (active === session) {
      active = null;
    }

    // Защита от вытеснения снимается ровно вместе с документом (AC7).
    deps.setOpenNoteId(null);
  }

  /** Приводит view к состоянию сессии без документа: idle/read-only (AC6). */
  function idleView(state: NoteSessionState): NoteSessionView {
    return {
      ...INITIAL_NOTE_SESSION_VIEW,
      connection: connectionForSession(state),
    };
  }

  const controller: NoteSessionController = {
    getView(): NoteSessionView {
      return view;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    async activate(input: NoteSessionActivation): Promise<void> {
      if (disposed) return;

      const key = sessionKey(input);
      const current = active;

      if (current !== null && current.key === key) {
        if (current.sessionState === input.sessionState) return;

        // Ключ тот же, состояние сессии другое: сокет не пересоздаётся, движок
        // сам усыпит или разбудит его (AC10: сеть вернулась → `connected`).
        current.sessionState = input.sessionState;

        if (current.doc !== null) {
          openRealtime(current);
        } else {
          publish({ connection: connectionForSession(input.sessionState) });
        }

        return;
      }

      if (current !== null) {
        closeSession(current);
        publish(idleView(input.sessionState));
      }

      const session: ActiveSession = {
        key,
        userId: input.userId,
        noteId: input.noteId,
        epoch: input.epoch,
        sessionState: input.sessionState,
        noteType: 'TEXT',
        generation: 0,
        scheduleKind: null,
        workspaceId: null,
        updatedAt: null,
        checklistRevision: 0,
        doc: null,
        handle: null,
        unsubscribeStatus: null,
        unsubscribeAwareness: null,
        detachDocument: null,
        queue: Promise.resolve(),
        busy: false,
        closing: false,
        connectionStatus: 'offline',
      };

      active = session;
      // Защита ставится до чтения контента: вытеснение не должно забрать
      // заметку в момент открытия (AD-55).
      deps.setOpenNoteId(session.noteId);
      publish(idleView(input.sessionState));

      await start(session);
    },

    deactivate(): void {
      const session = active;

      if (session !== null) {
        closeSession(session);
      }

      publish(INITIAL_NOTE_SESSION_VIEW);
    },

    async retry(): Promise<void> {
      const session = active;

      if (session === null || disposed) return;
      // Терминальное состояние не повторяется само (AC2): у `unavailable`
      // причина либо требует сети иного уровня (вытеснение), либо терминальна.
      if (session.closing || view.phase === 'unavailable') return;

      await start(session);
    },

    settle(): Promise<void> {
      return active?.queue ?? Promise.resolve();
    },

    /**
     * Документ для моста (E4-S2, AC6).
     *
     * Почему объект, а не методы контроллера. Мосту нужны ровно четыре вещи, и
     * все они про документ: полное состояние, применение апдейта, подписка и
     * метаданные гейта. Один объект не даёт странице вызвать что-то ещё, а сам
     * `Y.Doc` остаётся внутри контроллера — его владелец не меняется (AD-27).
     */
    readEditorDocument(): NoteSessionEditorDocument | null {
      const session = active;
      const doc = session?.doc ?? null;

      if (session === null || doc === null) return null;

      return {
        noteType: session.noteType,
        schemaVersion: readDocumentSchemaVersion(doc),
        clientId: doc.clientID,
        readState: () => Y.encodeStateAsUpdate(doc),
        applyMirrorUpdate: (update: Uint8Array): NoteMirrorUpdateResult => {
          // Сессия уже закрыта: апдейт не применяется и не персистится, иначе
          // строка хвоста пережила бы документ, к которому относится.
          if (session.closing || active !== session) {
            return { applied: false, code: 'SESSION_CLOSED' };
          }

          // Схема на границе (E4-S4, AC2; AD-43): неизвестная `meta.schemaVersion`
          // переводит заметку в read-only до миграции, поэтому апдейт зеркала
          // отвергается **до** применения. Порядок — суть AC: после
          // `Y.applyUpdate` правка была бы «применена и не сохранена», а в
          // `yjs_updates` успела бы появиться строка. Здесь не появляется ни
          // строки, ни кадра, а документ остаётся байт-в-байт прежним.
          const editability = resolveNoteEditability({
            noteType: session.noteType,
            schemaVersion: readDocumentSchemaVersion(doc),
          });

          if (!editability.editable) {
            return { applied: false, code: editability.reason };
          }

          // Предел документа (E4-S5, AC2; AD-5, AD-34): та же проверка, что у
          // входящего апдейта, и то же единственное измерение. Стоит **до**
          // `Y.applyUpdate` и до `commitLocalUpdate`, поэтому отказ не оставляет
          // ни строки в `yjs_updates`, ни кадра, а документ остаётся
          // байт-в-байт прежним — правка не «применена и не сохранена».
          const limit = readLocalDocumentLimit(doc, update);

          if (limit.exceeded) {
            const documentLimit: NoteSessionDocumentLimit = {
              reason: 'DOCUMENT_TOO_LARGE',
              limitBytes: limit.limitBytes,
            };

            // Причина — эфемерное состояние экрана (AD-41): существующая
            // полоска `note-view-document-too-large` рисует её число, второй
            // полоски и второго текста не заводится (UX-DR2).
            publishFor(session, { documentLimit });

            return {
              applied: false,
              code: 'DOCUMENT_TOO_LARGE',
              limitBytes: limit.limitBytes,
            };
          }

          // Владелец контента — нативный документ (AD-27): апдейт зеркала
          // применяется как любая транзакция, но с меткой, чтобы наблюдатель не
          // вернул его зеркалу тем же путём.
          Y.applyUpdate(doc, update, EDITOR_MIRROR_ORIGIN);

          // Успешное применение снимает причину — как и у входящего апдейта:
          // полоска живёт, пока документ не принял ни одной правки.
          publishFor(session, { documentLimit: null });

          // Правка персистится и уходит в сокет тем же путём, что входящая
          // (AD-5, AD-34): `commitLocalUpdate` пишет строку в `yjs_updates` и
          // только после успешной записи зовёт `send`. Проверки лимитов и
          // дебаунс заголовка живут там же — второго пути правки нет (AC1).
          enqueue(session, async () => {
            const committed = await deps.commitLocalUpdate({
              noteId: session.noteId,
              generation: session.generation,
              update,
              doc,
              // Сокет читается в момент отправки, а не применения: он мог ещё не
              // открыться (`false` — строка остаётся `acked = 0`, AC2), мог быть
              // закрыт или принадлежать чужому `epoch` — движок вернёт `false`
              // сам (AD-33, AD-36). Бросать отсюда нельзя: это путь правки.
              send: (bytes: Uint8Array) => session.handle?.sendUpdate(bytes) ?? false,
            });

            // Строка уже в базе — это и есть локальный коммит (E6-S7, AC3).
            deps.onLocalCommit?.();

            // Кадр мог не уйти (`send === false`): правка durable, но ещё не
            // передана. Экран видит это состоянием, а не потерей (E9-S5, AC1);
            // снять флаг может только переотправка с `remaining === 0`.
            if (readSent(committed) === false) {
              publishFor(session, { pendingSend: true });
            }

            return committed;
          });

          return { applied: true };
        },
        subscribeUpdates: (listener: (update: Uint8Array) => void) => {
          const handler = (update: Uint8Array, origin: unknown): void => {
            if (origin === EDITOR_MIRROR_ORIGIN) return;

            listener(update);
          };

          doc.on('update', handler);

          return () => {
            doc.off('update', handler);
          };
        },
      };
    },

    /**
     * Документ для экрана чек-листа (E9-S2, AC1–AC5; AD-27, AD-38, AD-43).
     *
     * Почему этот порт вообще есть. Экран не имеет права ни импортировать движок
     * (AD-50), ни держать `Y.Doc` (AD-27), а дверь записи пунктов уже существует
     * (S1). Порт соединяет их: читает пункты и отдаёт одну правку в **ту же**
     * дверь — со схемой, пределом, durable-before-send и очередью документов
     * (AD-5, AD-34). Второго пути записи нет: здесь нет ни `Y.applyUpdate`, ни
     * `appendUpdate`, ни SQL.
     *
     * `null` — документа нет, заметка не `CHECKLIST` или дверь не подключена:
     * тогда экран рисует read-only пунктов, и ни одного действия не существует.
     */
    readChecklistDocument(): NoteSessionChecklistDocument | null {
      const session = active;
      const doc = session?.doc ?? null;
      const commit = deps.commitChecklistMutation;

      if (session === null || doc === null) return null;
      if (session.noteType !== 'CHECKLIST' || commit === undefined) return null;

      /**
       * Одна правка пунктов через дверь: гейты сессии, очередь и публикации
       * (E9-S2, E9-S5, E10-S3; AD-5, AD-27, AD-36, AD-43).
       *
       * `build` вызывается **внутри** очереди, а не в момент постановки: так
       * перестановка читает число видимых клиентов в тот момент, когда дверь
       * действительно принимает решение, а не когда пользователь нажал кнопку
       * (сосед мог появиться или уйти, пока задача ждала очереди). Для add/text/
       * remove/check это ничего не меняет — построитель чистый.
       *
       * Почему общая функция, а не второй путь записи: все правки пунктов идут
       * одной дверью и одной очередью, поэтому флаг `pendingSend`, полоска
       * предела и уведомление о локальном коммите считаются один раз (AD-5, AD-30).
       */
      const runChecklistCommit = async (
        build: () => {
          readonly mutation: ChecklistMutation;
          readonly reorder?: { readonly peerCount: number };
        },
      ): Promise<NoteChecklistMutationResult> => {
        // Сессия закрыта или поколение сменилось: правка отбрасывается **до**
        // применения (AD-36), и строка хвоста не переживёт документ.
        if (session.closing || active !== session || deps.getEpoch() !== session.epoch) {
          return { ok: false, code: 'SESSION_CLOSED' };
        }

        const run = async (): Promise<NoteChecklistMutationResult> => {
          // Гейт перепроверяется и здесь: пока правка ждала очереди, сессию
          // могли закрыть (`doc.destroy()`), а правка в уничтоженный документ
          // уже не «применена и не сохранена», а просто не правка (AD-36).
          if (session.closing || active !== session || deps.getEpoch() !== session.epoch) {
            return { ok: false, code: 'SESSION_CLOSED' };
          }

          // Коллизия входящего апдейта (E10-S4, AC5): пока чужая правка отвергнута
          // по форме, собственный документ и документ второй стороны разошлись.
          // Правка приостановлена до снятия сигнала, и дверь не зовётся вовсе —
          // поэтому ни строки `yjs_updates`, ни кадра, ни байта изменения. Код
          // отказа — код коллизии (AD-38), а не «документ вне схемы»: свой
          // документ как раз валиден, приостановлен обмен.
          const collision = view.checklistCollisionCode;

          if (collision !== null) {
            return { ok: false, code: collision };
          }

          const input = build();

          try {
            return await commit({
              noteId: session.noteId,
              generation: session.generation,
              doc,
              mutation: input.mutation,
              // Политика перестановки — только у перестановки (E10-S3): дверь
              // получает число чужих клиентов, снятое прямо перед записью, и
              // отказывает до мутации при `peerCount > 0`.
              ...(input.reorder === undefined ? {} : { reorder: input.reorder }),
              // Сокет читается в момент отправки: он мог ещё не открыться
              // (`false` — строка остаётся `acked = 0`), мог быть закрыт или
              // принадлежать чужому `epoch` — движок вернёт `false` сам
              // (AD-33, AD-36). Бросать отсюда нельзя: это путь правки.
              send: (bytes: Uint8Array) => session.handle?.sendUpdate(bytes) ?? false,
            });
          } catch (error) {
            return refusalFromThrow(error);
          }
        };

        // Правки пунктов идут строго по одной (см. `checklistQueue`).
        const next = checklistQueue.then(run, run);
        checklistQueue = next.catch(() => undefined);

        const result = await next;

        if (!session.closing && active === session) {
          // Отказ по пределу документа обязан дойти до экрана (E9-S5, AC3):
          // полоска `note-view-document-too-large` — существующая, и путь
          // пунктов показывает её так же, как зеркальный путь и входящий
          // апдейт. Вторая полоска, второй текст и вторая кнопка не заводятся.
          if (
            !result.ok &&
            result.code === 'DOCUMENT_TOO_LARGE' &&
            typeof result.limitBytes === 'number'
          ) {
            publishFor(session, {
              documentLimit: {
                reason: 'DOCUMENT_TOO_LARGE',
                limitBytes: result.limitBytes,
              },
            });
          }

          if (result.ok && result.seq !== null) {
            // Документ изменился и записан — причина предела снимается: полоска
            // живёт, пока документ не принял ни одной правки (как у зеркала).
            publishFor(session, { documentLimit: null });

            // Кадр мог не уйти (`send === false`): правка durable, но ещё не
            // передана, и экран обязан показать это состоянием, а не потерей
            // (E9-S5, AC1; AD-5, AD-47). Снять флаг может только переотправка
            // с `remaining === 0`.
            if (!result.sent) {
              publishFor(session, { pendingSend: true });
            }
          }
        }

        // Строка уже в базе — это локальный коммит (E6-S7, AC3). Уведомление
        // шлётся только живой сессии: закрытой синхронизировать нечего.
        if (result.ok && result.seq !== null && !session.closing && active === session) {
          deps.onLocalCommit?.();
        }

        // Результат двери возвращается как есть: если сессия закрылась уже
        // после персиста, честный ответ — «записано», а не «отказ».
        return result;
      };

      return {
        noteType: session.noteType,
        schemaVersion: readDocumentSchemaVersion(doc),
        scheduleKind: session.scheduleKind,
        readItems: (mode?: ChecklistCheckReadMode) => readChecklistDocumentItems(doc, mode),
        applyChecklistMutation: (mutation: ChecklistMutation) =>
          runChecklistCommit(() => ({ mutation })),
        /**
         * Единственный порт перестановки (E10-S3, AC3, AC5).
         *
         * Отдельный метод, а не мутация в общем порту: политику нельзя обойти,
         * передав `moveChecklistItemMutation` «как обычную правку» — дверь видит
         * `reorder` только здесь. Построитель перестановки остаётся один
         * (`checklistMutations.ts`), и `moveItem` зовётся только из него.
         */
        reorderChecklistItem: (itemId: string, toIndex: number) =>
          runChecklistCommit(() => ({
            mutation: moveChecklistItemMutation(itemId, toIndex),
            // Снимок читается в момент двери: сокета нет (офлайн, закрытая
            // сессия) — `0`, и это названо: без сокета других клиентов не видно
            // вовсе, и перестановка остаётся доступной, как в E9.
            reorder: { peerCount: session.handle?.getAwareness().size ?? 0 },
          })),
      };
    },

    dispose(): void {
      disposed = true;
      const session = active;

      if (session !== null) {
        closeSession(session);
      }

      listeners.clear();
    },
  };

  return controller;
}
