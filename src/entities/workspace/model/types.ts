/**
 * Типы среза `entities/workspace` (E2-S3, AC5; AD-41, AD-50).
 *
 * Срез отвечает на один вопрос: «в каком workspace живут заметки этого
 * пользователя и можно ли их уже читать». Данные для ответа даёт движок
 * `shared/lib/sync`, а состояние сессии приходит аргументом от страницы:
 * `entities/workspace` не импортирует `entities/session` — кросс-импорт между
 * срезами одного слоя запрещён, композиция живёт на слое выше (AD-50).
 *
 * Никакого глобального стора здесь нет: снимок обновления читается подпиской
 * на движок (AD-41).
 */

import type { HttpTransport } from '@/shared/api';
import type { AppStateLike, WorkspaceErrorCode, WorkspaceSource } from '@/shared/lib/sync';
import type { Db } from '@/shared/lib/storage';

/** Состояния экрана до того, как workspace известен (AC5). */
export type PersonalWorkspaceStatus = 'resolving' | 'ready' | 'missing' | 'error';

/**
 * Публичный вид личной папки из проекции (AC5).
 *
 * `status` — то, что показывает экран; `workspaceId` — единственный вход
 * `useNotesList`. `error` — текст последнего **отказа обновления** (AC7): он не
 * переводит список в пустое состояние, а показывается рядом с данными, потому
 * что прочитанные строки остались в SQLite.
 */
export interface PersonalWorkspaceView {
  readonly status: PersonalWorkspaceStatus;
  /** Идентификатор личной папки; `null`, пока она не найдена. */
  readonly workspaceId: string | null;
  /** Текст отказа обновления (сеть, контракт); `null` — отказов не было. */
  readonly error: string | null;
  /** Код семантического отказа резолва (`WORKSPACE_MISSING`/`AMBIGUOUS`). */
  readonly workspaceError: WorkspaceErrorCode | null;
  /** Версия локальной проекции: рост означает «данные изменились, перечитай». */
  readonly revision: number;
  /** Обновление идёт прямо сейчас (индикатор, а не блокировка экрана). */
  readonly isRefreshing: boolean;
  /**
   * Откуда известен workspace (AD-24).
   *
   * `local` — id восстановлен из локальной проекции, потому что сети нет или
   * резолв не удался: строки читаются из SQLite, экран не пустой.
   */
  readonly workspaceSource: WorkspaceSource | null;
}

/**
 * Доступ к сессии, нужный движку проекции.
 *
 * Структурный тип, а не импорт `entities/session`: срез остаётся
 * независимым, а совместимость обеспечивает форма объекта — `sessionAuth` из
 * `entities/session` подходит сюда без приведения типов.
 */
export interface PersonalWorkspaceAuth {
  /** Access-токен для заголовка `Authorization`; наружу не сохраняется. */
  getAccessToken(): string | null;
  /** Single-flight обновление пары по `401` (AD-36). */
  refreshAccess(): Promise<void>;
  /** Поколение сессии: при смене ответы прошлой сессии не применяются. */
  getEpoch(): number;
}

/** Параметры хука `usePersonalWorkspace` (AC5, AC6). */
export interface UsePersonalWorkspaceOptions {
  /** Состояние сессии как строка: `AUTHENTICATED` — единственное разрешающее (AC6). */
  readonly sessionState: string;
  /**
   * Поколение сессии (`SessionSnapshot.epoch`), приходит от страницы.
   *
   * Нужно триггеру обновления: явный logout увеличивает поколение, и следующий
   * вход обязан выгрузить проекцию заново, даже если состояние сессии успело
   * снова стать `AUTHENTICATED` между двумя рендерами. Это примитив, а не
   * объект: такие зависимости эффекта переживают React Compiler (см.
   * `usePersonalWorkspace.ts`).
   */
  readonly sessionEpoch: number;
  /** Доступ к сессии; в приложении — `sessionAuth` из `entities/session`. */
  readonly auth: PersonalWorkspaceAuth;
  /** Адаптер `AppState`; по умолчанию — настоящий из `react-native` (AC6). */
  readonly appState?: AppStateLike;
  /** Транспорт для тестов и подмены; по умолчанию — `fetch` (AD-45). */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Db>;
}

/** Результат хука: вид плюс явный повтор обновления (AC7). */
export interface PersonalWorkspaceResult extends PersonalWorkspaceView {
  /** Повторяет обновление тем же путём, что и триггеры AC6. */
  refresh: () => void;
}
