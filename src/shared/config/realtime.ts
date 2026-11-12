/**
 * Realtime-константы приложения (AD-5, AD-42).
 *
 * Числа лимитов живут ровно в одном месте — `src/protocol/limits.ts`: их
 * проверяет кодек, а не UI и не движок. Этот модуль только реэкспортирует
 * значения публичного API протокола, чтобы потребители слоёв `shared/lib`
 * (`realtime`, `content`) не тянули внутренние пути кодека. Остальные
 * realtime-константы (backoff, ping-интервал) появятся в S2/S3 вместе со своими
 * потребителями.
 */

export { PROTOCOL_LIMITS, type ProtocolLimitName } from '../../protocol/limits';
export { REALTIME_SUBPROTOCOL, SUB_PROTOCOL } from '../../protocol/frames';
