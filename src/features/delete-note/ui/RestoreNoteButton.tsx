import { useCallback, useState } from 'react';

import { COPY } from '@/shared/config';
import { Box, Button, Text } from '@/shared/ui';

import {
  PURGE_ACTION_LABEL,
  RESTORE_ACTION_LABEL,
  purgeNoteAction,
  restoreNoteAction,
  type TrashItemView,
} from '../model/deleteNoteState';

/**
 * Действия строки корзины: «Восстановить» и явное «Удалить навсегда»
 * (E6-S8, AC4–AC6; AD-46).
 *
 * Восстановление доступно только `TOMBSTONED`, очистка — только по явному
 * нажатию: серверный сигнал `PURGING` обрабатывает движок, а своего таймера у
 * клиента нет. Кнопки живут в срезе действия, поэтому страница не импортирует
 * движок (AD-50). `testID` приходят пропсами: разметка — контракт страницы, и
 * второй словарь идентификаторов в срезе разошёлся бы с ним (AC6).
 */
export type RestoreNoteButtonProps = {
  /** Вид строки корзины, посчитанный чистой моделью (AC6). */
  readonly view: TrashItemView;
  /** Список перечитывается после действия. */
  readonly onChanged?: () => void;
  /** `testID` кнопки восстановления. */
  readonly restoreTestID: string;
  /** `testID` кнопки явной очистки. */
  readonly purgeTestID: string;
};

export function RestoreNoteButton({
  view,
  onChanged,
  restoreTestID,
  purgeTestID,
}: RestoreNoteButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const restore = useCallback(() => {
    if (busy) return;

    setBusy(true);
    setError(null);

    void restoreNoteAction(view.noteId).then(
      () => {
        setBusy(false);
        onChanged?.();
      },
      () => {
        setBusy(false);
        setError(COPY.notes.restoreFailed);
      },
    );
  }, [busy, onChanged, view.noteId]);

  const purge = useCallback(() => {
    if (busy) return;

    setBusy(true);
    setError(null);

    void purgeNoteAction(view.noteId).then(
      () => {
        setBusy(false);
        onChanged?.();
      },
      () => {
        setBusy(false);
        setError(COPY.notes.purgeFailed);
      },
    );
  }, [busy, onChanged, view.noteId]);

  return (
    <Box gap="sm" align="end">
      <Box className="flex-row" gap="sm">
        {view.canPurge ? (
          <Button
            size="sm"
            variant="danger"
            onPress={purge}
            isDisabled={busy}
            testID={purgeTestID}
            accessibilityLabel={PURGE_ACTION_LABEL}
          >
            {PURGE_ACTION_LABEL}
          </Button>
        ) : null}
        {view.canRestore ? (
          <Button
            size="sm"
            onPress={restore}
            isDisabled={busy}
            testID={restoreTestID}
            accessibilityLabel={RESTORE_ACTION_LABEL}
          >
            {busy ? COPY.notes.restoringNote : RESTORE_ACTION_LABEL}
          </Button>
        ) : null}
      </Box>
      {view.actionLabel === '' || view.canRestore ? null : (
        <Text variant="caption" tone="muted">
          {view.actionLabel}
        </Text>
      )}
      {error === null ? null : (
        <Text variant="caption" tone="danger">
          {error}
        </Text>
      )}
    </Box>
  );
}
