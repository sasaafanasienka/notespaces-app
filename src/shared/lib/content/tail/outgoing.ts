/**
 * Координатор локальной правки: «сначала база, потом сокет» (E3-S4, AC3;
 * AD-5, AD-27).
 *
 * Порядок — не деталь реализации, а требование: `appendUpdate` пишет байты в
 * `yjs_updates`, и только после успешного коммита вызывается `send` (в
 * приложении — `RealtimeHandle.sendUpdate`, S3). Если вставка упала, `send` не
 * вызывается вовсе: правка не «почти сохранена», а не сохранена, и `Y.Doc` не
 * считается durable. Если `send` вернул `false` (сокет закрыт, чужой `epoch`,
 * превышен лимит), строка остаётся `acked = 0` и не удаляется: отправим при
 * следующем подключении или компактим только по DV (S5).
 *
 * Почему лимиты проверяются до записи. Апдейт, который физически не может уехать
 * в кадре (≥ 900 KiB) или который не влезает в кадр (≥ 1 MiB), не персистится:
 * строка, которую никогда не отправить, только засорила бы tail и выглядела бы
 * как «неотправленная правка навсегда». Кадр при этом кодируется кодеком S1
 * (`encodeSyncUpdate` + `encodeClientFrame`), а не считается «на глазок», и в
 * сокет не уходит ни байта.
 *
 * Предел документа (E4-S5, AC2). Локальная правка обязана упираться в тот же
 * предел, что и входящая: правка, после которой документ стал бы больше
 * `PROTOCOL_LIMITS.maxEncodedDocumentBytes`, не применяется и не пишется, иначе
 * `Y.Doc` разошёлся бы с лимитом, а пользователь не узнал бы причину. Проверка
 * стоит **до** `Y.applyUpdate` и до `appendUpdate` — поэтому она не внутри
 * `commitLocalUpdate`: к моменту его вызова документ уже изменён, а откат
 * означал бы «применили и передумали». Один вызов `readLocalDocumentLimit` перед
 * применением закрывает это требование; измерение — общее
 * (`document/measure.ts`), второго нет.
 */

import type * as Y from 'yjs';

import { PROTOCOL_LIMITS } from '../../../config';
import { ProtocolFrameError } from '../../../../protocol/protocolError';
import { encodeSyncUpdate } from '../../../../protocol/sync';
import { openAppDatabase, type Db } from '../../storage';
import { isNoteFenced } from '../access/fence';
import { ContentError } from '../bootstrap';
import { measureDocumentWithUpdate } from '../document/measure';
import { getTitleWriter, type TitleWriter } from '../title/titleWriter';
import { appendUpdate } from './tailRepository';

/** Вход коммита локальной правки (AC3). */
export interface CommitLocalUpdateInput {
  readonly noteId: string;
  /** Поколение из тикета/открытого документа; в кадре его нет (AD-35). */
  readonly generation: number;
  /** Байты Yjs-апдейта, уже применённого к `Y.Doc` редактором. */
  readonly update: Uint8Array;
  /**
   * Документ, из которого после персиста пересчитывается `notes.title`
   * (AD-26). Необязателен: тестовый/сервисный вход может не иметь документа.
   */
  readonly doc?: Y.Doc;
  /**
   * Игнорируется в контракте 2.0.0 (AD-59): локальная правка больше не
   * публикуется SYNC-кадром. Поле оставлено только для совместимости сигнатур
   * вызывающих до S4; `commitLocalUpdate` его не вызывает.
   */
  readonly send?: (update: Uint8Array) => boolean;
  /**
   * `true` — правка явного офлайн-черновика (E11-S7): durable-строка
   * помечается `draft = 1` и не попадает в обычный save-пакет.
   */
  readonly draft?: boolean;
}

/** Зависимости коммита: всё, что тесту нужно подменить. */
export interface CommitLocalUpdateOptions {
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
  /** Писатель заголовка; по умолчанию — общий на процесс (`getTitleWriter`). */
  readonly titleWriter?: TitleWriter;
}

/** Итог коммита: номер строки и факт отправки (не подтверждение, AD-5). */
export interface CommitLocalUpdateResult {
  readonly seq: number;
  /** `true` — кадр принят сокетом; `false` — строка ждёт следующего соединения. */
  readonly sent: boolean;
}

/**
 * Чем кончилась проверка предела для ещё не применённой локальной правки (AC2).
 *
 * `documentBytes === null` — байты не применяются (испорченный апдейт): это не
 * отказ по размеру, и решение остаётся за вызывающим (на пути моста апдейт
 * просто не применится). `exceeded` — документ после апдейта стал бы больше
 * `limitBytes`, и правку нельзя ни применять, ни писать.
 */
export interface LocalDocumentLimit {
  /** Размер документа после апдейта; `null` — байты не применяются. */
  readonly documentBytes: number | null;
  /** Предел контракта: `PROTOCOL_LIMITS.maxEncodedDocumentBytes`, второй константы нет. */
  readonly limitBytes: number;
  /** `true` — апдейт вывел бы документ за предел. */
  readonly exceeded: boolean;
}

/**
 * Проверяет предел документа для локальной правки **до** её применения (AC2).
 *
 * Это единственное измерение размера: функция общая с входящим путём
 * (`document/measure.ts`), а не вторая реализация. Сравнение с лимитом живёт
 * здесь, а не в `entities`: лимит — понятие контентного слоя, и число берётся из
 * `PROTOCOL_LIMITS`, а не подставляется вызывающим.
 */
export function readLocalDocumentLimit(doc: Y.Doc, update: Uint8Array): LocalDocumentLimit {
  const documentBytes = measureDocumentWithUpdate(doc, update);
  const limitBytes = PROTOCOL_LIMITS.maxEncodedDocumentBytes;

  return {
    documentBytes,
    limitBytes,
    exceeded: documentBytes !== null && documentBytes > limitBytes,
  };
}

/**
 * Кодирует кадр и проверяет оба лимита до записи в базу (AC3).
 *
 * `encodeSyncUpdate` отвергает апдейт ≥ 900 KiB, `encodeClientFrame` — кадр
 * ≥ 1 MiB. Ошибки кодека типизированы (`ProtocolFrameError`), но наружу уходит
 * `ContentError` с кодом `MESSAGE_TOO_LARGE`: контентный слой — граница, на
 * которой вызывающий узнаёт «этот апдейт нельзя отправить», не разбирая кодек.
 */
function assertSendableFrame(update: Uint8Array): void {
  try {
    // Проверяется только контрактный предел Yjs-апдейта (900 KiB). Никакой
    // кадр не собирается: в 2.0.0 запись идёт save-пакетом S4, а не SYNC.
    encodeSyncUpdate(update);
  } catch (error) {
    if (error instanceof ProtocolFrameError && error.code === 'MESSAGE_TOO_LARGE') {
      throw new ContentError('MESSAGE_TOO_LARGE', error.message);
    }

    if (error instanceof ProtocolFrameError) {
      throw new ContentError('INVALID_CONTENT_BODY', error.message);
    }

    throw error;
  }
}

/**
 * Персистит локальную правку и отправляет её (AC3).
 *
 * Падение вставки оборачивается в `ContentError('TAIL_PERSIST_FAILED')`, чтобы
 * вызывающий отличал «база не записала» от «сокет не отправил»: первое — потеря
 * контента до `Y.Doc`, второе — нормальное состояние ожидания соединения.
 */
export async function commitLocalUpdate(
  input: CommitLocalUpdateInput,
  options: CommitLocalUpdateOptions = {},
): Promise<CommitLocalUpdateResult> {
  // Первая строка, а не «где-то перед вставкой»: отозванный доступ обязан
  // отвергнуть правку до кодирования кадра, до открытия базы и до `appendUpdate`,
  // иначе строка `yjs_updates` успела бы появиться у заметки, которую purge уже
  // вычистил или вычищает (E6-S5, AC2). Отказ типизированный (`ACCESS_REVOKED`),
  // потому что вызывающий (контроллер открытой заметки, путь моста редактора)
  // обязан отличать отзыв от лимита и от отказа базы.
  if (isNoteFenced(input.noteId)) {
    throw new ContentError(
      'ACCESS_REVOKED',
      `note ${input.noteId} belongs to a revoked workspace`,
    );
  }

  assertSendableFrame(input.update);

  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();

  let seq: number;
  try {
    seq = await appendUpdate(db.driver, {
      noteId: input.noteId,
      generation: input.generation,
      update: input.update,
      ...(input.draft === true ? { draft: true } : {}),
    });
  } catch (error) {
    throw new ContentError(
      'TAIL_PERSIST_FAILED',
      error instanceof Error ? error.message : String(error),
    );
  }

  // Заголовок — производная от уже durable документа (AD-26): дебаунс склеит
  // несколько правок в одну запись, а `send` ниже уже не влияет на контент.
  if (input.doc !== undefined) {
    (options.titleWriter ?? getTitleWriter()).schedule(input.noteId, input.doc);
  }

  // Контракт 2.0.0: локальная правка durable и НЕ публикуется по одной.
  // Публикация — save-пакет S4; `send` намеренно не вызывается.
  return { seq, sent: false };
}
