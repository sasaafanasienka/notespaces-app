/**
 * Кнопки расписания (E7-S5, AC3, AC5; AD-24, AD-29, AD-50, AD-52).
 *
 * Три жеста и два из них — команды: «Назначить»/«Изменить» только раскрывают
 * форму (решает страница), «Сохранить» и «Убрать расписание» ставят в очередь
 * ровно одну команду через срез действия. Своего состояния у команд нет:
 * `insignificant-slice`-разрез держит сама страница, а кнопка получает готовое
 * значение расписания — поэтому второй сборки `PutScheduleValue` здесь не
 * появляется.
 *
 * Почему занятость — локальное состояние, а не «вторая команда». Пока действие в
 * полёте, кнопка недоступна: два нажатия подряд дали бы две строки в outbox или
 * замену по устаревшей версии. Саму замену неотправленного намерения делает
 * движок E7-S3 одной транзакцией (AC4 там же).
 *
 * Чего здесь нет: текста ошибки в разметке. Отказ действия уходит наверх
 * (`onFailed`) и показывается одной строкой `schedule-error` страницы — иначе на
 * экране оказались бы две конкурирующие ошибки об одном жесте (AD-38).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import type { ScheduleValue } from '@/shared/api';
import { COPY } from '@/shared/config';
import { Box, Button } from '@/shared/ui';

import {
  createAppEditScheduleController,
  EDIT_SCHEDULE_TEST_IDS,
  isEditScheduleBusy,
  type EditScheduleState,
} from '../model/editScheduleState';

export type EditScheduleButtonProps = {
  /** `create` — «Назначить» в пустом состоянии, `edit` — «Изменить» у готового. */
  readonly mode: 'create' | 'edit';
  /** Раскрывает форму; сама навигация и состояние — у страницы. */
  readonly onPress: () => void;
  /** Ввод недоступен: заметка не `READY` либо идёт сохранение. */
  readonly isDisabled?: boolean;
};

/**
 * Кнопка раскрытия формы.
 *
 * `testID` берётся из модели (`schedule-create` / `schedule-edit`): разметку
 * проверяет статический страж, и второй литерал в JSX разошёлся бы с ним.
 */
export function EditScheduleButton({ mode, onPress, isDisabled = false }: EditScheduleButtonProps) {
  return (
    <Button
      size="sm"
      onPress={onPress}
      isDisabled={isDisabled}
      testID={mode === 'create' ? EDIT_SCHEDULE_TEST_IDS.create : EDIT_SCHEDULE_TEST_IDS.edit}
      accessibilityLabel={
        mode === 'create' ? COPY.schedule.assignSchedule : COPY.schedule.editSchedule
      }
    >
      {mode === 'create' ? COPY.schedule.assign : COPY.schedule.edit}
    </Button>
  );
}

/** Общее состояние кнопок-команд: контроллер действия и его снимок. */
function useEditSchedule(noteId: string, onChanged?: () => void) {
  const controller = useMemo(
    () => createAppEditScheduleController(onChanged === undefined ? { noteId } : { noteId, onChanged }),
    [noteId, onChanged],
  );

  const [state, setState] = useState<EditScheduleState>(controller.getState());

  useEffect(() => {
    setState(controller.getState());

    const unsubscribe = controller.subscribe(() => {
      setState(controller.getState());
    });

    return () => {
      unsubscribe();
      controller.dispose();
    };
  }, [controller]);

  return { controller, state, busy: isEditScheduleBusy(state) };
}

export type ScheduleSaveButtonProps = {
  /** Заметка, которой назначается расписание. */
  readonly noteId: string;
  /** Готовое значение расписания; `null` — форма не принята, сохранять нечего. */
  readonly value: ScheduleValue | null;
  /** Доступность из модели (`scheduleAvailability`): у неготовой заметки — нет. */
  readonly canEdit: boolean;
  /** Экран перечитывает снимок после постановки команды. */
  readonly onSaved?: () => void;
  /** Отказ действия — одной строкой наверх, в `schedule-error`. */
  readonly onFailed?: (text: string) => void;
};

/**
 * «Сохранить расписание»: ровно одна команда `PUT_SCHEDULE` (AC3).
 *
 * Значение приходит готовым (`entities/schedule` собрал его из формы), поэтому
 * кнопка не пересобирает payload: байты команды — ответственность движка
 * (AD-29). Нет значения или заметка не готова — кнопка недоступна, а не «падает
 * тихо» (AC3).
 */
export function ScheduleSaveButton({
  noteId,
  value,
  canEdit,
  onSaved,
  onFailed,
}: ScheduleSaveButtonProps) {
  const { controller, state, busy } = useEditSchedule(noteId, onSaved);

  // Отказ действия уходит на страницу ровно тогда, когда он появился: второго
  // места, где та же ошибка рисуется, нет (AD-38).
  useEffect(() => {
    if (state.error !== null) {
      onFailed?.(state.error);
    }
  }, [state.error, onFailed]);

  const press = useCallback(() => {
    if (value === null || busy) return;

    void controller.save(value).then((ok) => {
      if (ok) {
        onSaved?.();
      }
    });
  }, [busy, controller, onSaved, value]);

  return (
    <Box className="flex-row justify-end items-center" gap="sm">
      <Button
        size="sm"
        onPress={press}
        isDisabled={busy || value === null || !canEdit}
        testID={EDIT_SCHEDULE_TEST_IDS.save}
        accessibilityLabel={COPY.schedule.saveSchedule}
      >
        {busy ? COPY.schedule.saving : COPY.schedule.save}
      </Button>
    </Box>
  );
}

export type ScheduleDeleteButtonProps = {
  /** Заметка, у которой убираем расписание. */
  readonly noteId: string;
  /** Есть ли что убирать: подтверждённое расписание либо неотправленное создание. */
  readonly canRemove: boolean;
  /** Доступность из модели (`scheduleAvailability`). */
  readonly canEdit: boolean;
  /** Экран перечитывает снимок после постановки команды. */
  readonly onRemoved?: () => void;
  /** Отказ действия — одной строкой наверх, в `schedule-error`. */
  readonly onFailed?: (text: string) => void;
};

/**
 * «Убрать расписание»: `DELETE_SCHEDULE` либо снятие неотправленного создания.
 *
 * Обе ветки решает движок E7-S3 (`deleteSchedule`): кнопка не выбирает, что
 * отправить, и не ставит «фантомный» `DELETE`, когда удалять на сервере нечего
 * (AD-49, AC2 там же).
 */
export function ScheduleDeleteButton({
  noteId,
  canRemove,
  canEdit,
  onRemoved,
  onFailed,
}: ScheduleDeleteButtonProps) {
  const { controller, state, busy } = useEditSchedule(noteId, onRemoved);

  useEffect(() => {
    if (state.error !== null) {
      onFailed?.(state.error);
    }
  }, [state.error, onFailed]);

  const press = useCallback(() => {
    if (busy) return;

    void controller.remove().then((ok) => {
      if (ok) {
        onRemoved?.();
      }
    });
  }, [busy, controller, onRemoved]);

  return (
    <Button
      size="sm"
      variant="danger"
      onPress={press}
      isDisabled={busy || !canEdit || !canRemove}
      testID={EDIT_SCHEDULE_TEST_IDS.remove}
      accessibilityLabel={COPY.schedule.removeSchedule}
    >
      {busy ? COPY.schedule.removing : COPY.schedule.removeSchedule}
    </Button>
  );
}
