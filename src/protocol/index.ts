/**
 * Публичный API кодека `notespaces-yjs-v1` (AD-42, AD-50).
 *
 * Модуль чистый: без `react`, `react-native`, `expo`, без `@/`-алиасов, без
 * сетевых и логгерных глобальных API. Всё, что нужно потребителю, приходит
 * отсюда или из конкретного модуля; внутренние детали (varUint, разбор длины)
 * не экспортируются, чтобы их нельзя было обойти.
 */

export * from './awareness';
export * from './closeCodes';
export * from './durableStateVector';
export * from './frames';
export * from './limits';
export * from './ping';
export * from './protocolError';
export * from './sync';
