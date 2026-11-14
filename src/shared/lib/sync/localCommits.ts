/**
 * Событие «локальный коммит» (E6-S7; AD-30).
 *
 * Отдельный модуль, а не часть `triggers.ts`, по одной причине: писать о
 * коммите должен слой, который коммитит (`outbox`, конфликты, контент), а
 * подписываться — контроллер триггеров. Если бы событие жило в `triggers.ts`
 * (он импортирует движок сессии), то `outbox → triggers → session → outbox`
 * образовал бы цикл импортов на уровне модулей. Здесь нет ни одной зависимости:
 * только множество слушателей и две функции.
 *
 * Событие — не транзакция и не подтверждение записи: оно значит ровно «строка
 * уже записана, сессии есть что отправить». Слушатель, который бросает, не
 * отменяет коммит — поэтому ошибка глотается.
 */

/** Вид локального коммита: команда в очереди либо правка контента. */
export const LOCAL_COMMIT_KINDS = ['outbox', 'content'] as const;

/** Вид локального коммита. */
export type LocalCommitKind = (typeof LOCAL_COMMIT_KINDS)[number];

type LocalCommitListener = (kind: LocalCommitKind) => void;

const listeners = new Set<LocalCommitListener>();

/** Сообщает о локальном коммите после фактической записи (AC3). */
export function notifyLocalCommit(kind: LocalCommitKind): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(kind);
    } catch {
      // Слушатель не часть транзакции: его отказ не отменяет уже сделанный коммит.
    }
  }
}

/** Подписка на локальные коммиты; отписка идемпотентна. */
export function subscribeLocalCommit(listener: LocalCommitListener): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/** Полная отписка слушателей: только тесты. */
export function resetLocalCommitListeners(): void {
  listeners.clear();
}
