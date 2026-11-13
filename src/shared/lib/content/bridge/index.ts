/**
 * Публичный API моста «нативный `Y.Doc` ↔ зеркало WebView» (E4-S2; AD-27, AD-50).
 *
 * Наружу уходит только протокол: конверт, чанки, сторона моста, `clientID` и
 * типизированные отказы. Ни `Y.Doc`, ни `postMessage`, ни React здесь нет —
 * поэтому этот модуль можно собрать и в нативный бандл, и в бандл редактора
 * (`editor-web/src/bridge.ts` импортирует его относительным путём), и второго
 * кодировщика base64 при этом не появляется (AC1, AD-42).
 *
 * Чего здесь нет: персиста и отправки кадров (S3), соединений (AD-33) и записи
 * в базу. Мост отдаёт собранный апдейт порту `applyState`; что с ним делать,
 * решает контентный слой.
 */

export {
  encodeBridgeEnvelope,
  isEditorBridgeMessageType,
  parseBridgeMessage,
  type EditorBridgeEnvelope,
  type EditorBridgeParseResult,
  type EditorBridgeRejectionCode,
} from './envelope';
export {
  createBridgeSequence,
  encodeBridgeSequence,
  splitIntoChunks,
  type EditorBridgeSequence,
  type EditorBridgeSequenceType,
} from './chunking';
export {
  createEditorBridgeSession,
  type EditorBridgeDirection,
  type EditorBridgeReceive,
  type EditorBridgeSession,
  type EditorBridgeSessionOptions,
} from './session';
export {
  allocateMirrorClientId,
  ensureNonReservedClientId,
  isReservedClientId,
  RESERVED_CLIENT_ID,
  type ClientIdCarrier,
} from './clientId';
