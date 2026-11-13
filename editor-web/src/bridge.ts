/**
 * Зеркальный клиент моста внутри бандла редактора (E4-S2; AD-27, AD-33, AD-43).
 *
 * Что делает. Держит локальный `Y.Doc` как зеркало нативного документа: просит
 * состояние сообщением `ready`, собирает `document`-чанки, применяет их, а после
 * каждой локальной транзакции сразу отправляет апдейт нативной стороне —
 * отдельной последовательностью `update` + `end`, без батчинга (AD-27). Ни
 * персиста, ни соединений здесь нет: канал — только `postMessage`.
 *
 * Почему протокол берётся из `src/shared/lib/content/bridge`, а не пишется
 * заново. Конверт, чанк 262 144 Б исходных байт и канонический base64 обязаны
 * совпадать с нативной стороной байт-в-байт, а второго кодировщика base64 в
 * проекте быть не должно (AC1, AD-42). Импорт относительный: бандл редактора
 * собирается vite'ом без алиасов, и это единственная зависимость от `src/`,
 * которую он получает, — чистые модули без React Native и Expo.
 *
 * Почему `clientID` приходит снаружи. В конверте три поля, и `clientID` в него
 * не помещается; совпадение с нативным идентификатором смешало бы структуры
 * (риск R6). Нативная сторона назначает идентификатор зеркалу и внедряет его
 * перед загрузкой контента, а здесь он только валидируется: не `1`, целое,
 * не отрицательное. Без внедрения (страница открыта напрямую) берётся случайный
 * не `1` — запасное поведение, а не основной путь.
 */

import * as Y from 'yjs';

import { EDITOR_MIRROR_ORIGIN } from '../../src/shared/config/editor';
import {
  allocateMirrorClientId,
  createEditorBridgeSession,
  encodeBridgeEnvelope,
  isReservedClientId,
} from '../../src/shared/lib/content/bridge';

/** Куда уходят сообщения зеркала: `ReactNativeWebView.postMessage` в WebView. */
export type MirrorPost = (raw: string) => void;

/** Параметры зеркала. */
export interface MirrorBridgeOptions {
  /** Локальный документ зеркала: владелец — эта страница, не нативный слой. */
  readonly doc: Y.Doc;
  /** Канал в нативную сторону. */
  readonly post: MirrorPost;
  /** Значение, внедрённое нативной стороной (`injectedJavaScriptBeforeContentLoaded`). */
  readonly injectedClientId?: unknown;
  /** Вызывается после применения первой последовательности `document`. */
  readonly onDocumentApplied?: (doc: Y.Doc) => void;
  /** Источник случайности для запасного `clientID` (тест). */
  readonly random?: () => number;
}

/** Публичный контракт зеркала. */
export interface MirrorBridge {
  /** `clientID` этого зеркала: не 1 (AD-43). */
  readonly clientId: number;
  /** Одно сообщение из нативного слоя. */
  handle(raw: unknown): void;
  /** Отписывает наблюдателя; после вызова зеркало не отправляет сообщений. */
  dispose(): void;
}

/**
 * Валидирует внедрённый `clientID`.
 *
 * Принимается только целое неотрицательное число, не равное `1`; всё остальное
 * (строка, `NaN`, отрицательное, отсутствие) — повод взять случайный. Так
 * зеркало никогда не окажется «первым» писателем контрактных фикстур (AR2).
 */
export function readInjectedMirrorClientId(
  injected: unknown,
  random: () => number = Math.random,
): number {
  if (
    typeof injected === 'number' &&
    Number.isInteger(injected) &&
    injected >= 0 &&
    !isReservedClientId(injected)
  ) {
    return injected;
  }

  return allocateMirrorClientId(Number.NaN, random);
}

/** Пустое тело конверта для сообщений без байтов (`ready`, `end`). */
const EMPTY_BYTES = new Uint8Array(0);

/**
 * Создаёт зеркало и сразу просит состояние.
 *
 * `ready` отправляется после установки наблюдателя: иначе первая же нативная
 * последовательность могла бы прийти в момент, когда обрабатывать её ещё некому.
 */
export function createMirrorBridge(options: MirrorBridgeOptions): MirrorBridge {
  const { doc, post } = options;
  const clientId = readInjectedMirrorClientId(options.injectedClientId, options.random);

  // Идентификатор ставится до первой локальной правки: после неё структуры уже
  // подписаны старым, и менять его нельзя.
  doc.clientID = clientId;

  let documentApplied = false;
  let disposed = false;

  const session = createEditorBridgeSession({
    direction: 'mirror',
    clientId,
    readState: () => Y.encodeStateAsUpdate(doc),
    applyState: (bytes, kind) => {
      Y.applyUpdate(doc, bytes, EDITOR_MIRROR_ORIGIN);

      if (kind === 'document' && !documentApplied) {
        documentApplied = true;
        options.onDocumentApplied?.(doc);
      }
    },
  });

  const onUpdate = (update: Uint8Array, origin: unknown): void => {
    // Апдейт, пришедший из нативного слоя, не возвращается обратно (AD-27:
    // зеркало отправляет свои транзакции, а не чужое эхо).
    if (origin === EDITOR_MIRROR_ORIGIN) return;

    for (const message of session.encodeUpdate(update)) post(message);
  };

  doc.on('update', onUpdate);
  post(encodeBridgeEnvelope('ready', EMPTY_BYTES));

  return {
    clientId,

    handle(raw: unknown): void {
      if (disposed) return;

      // Исход разбора не логируется и не показывает пользователю: отказ
      // типизирован, документ не меняется, зеркало продолжает работать (AC2).
      session.receive(raw);
    },

    dispose(): void {
      disposed = true;
      doc.off('update', onUpdate);
      session.reset();
    },
  };
}
