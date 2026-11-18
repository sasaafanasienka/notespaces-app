/**
 * Действие строки календаря: «Пропустить» / «Вернуть» (E7-S7, AC1, AC2, AC5;
 * AD-24, AD-31, AD-46, AD-49, AD-52).
 *
 * Компонент показывает ровно то, что решила чистая функция
 * (`skipOccurrenceState`): пометку «пропущено», пометку «не подтверждено»,
 * объяснение конфликта/отказа/недоступности и одну кнопку. Ни одного решения о
 * состоянии здесь нет, поэтому экран проверяется тестом без рендера.
 *
 * Действие — одна команда через движок E7-S4. Резолюция конфликта не ставится
 * здесь: она принадлежит существующей двери E6-S6, и компонент только сообщает,
 * что она доступна (`onResolve`).
 *
 * `testID` приходят пропсами: словарь ведёт страница (AC5), второй список в
 * срезе разошёлся бы с проверкой разметки.
 */

import { useCallback, useState } from 'react';

import { COPY } from '@/shared/config';
import { Box, Button, Text } from '@/shared/ui';

import {
  skipOccurrenceAction,
  SKIP_OCCURRENCE_TEXTS,
  type SkipOccurrenceView,
} from '../model/skipOccurrenceState';

export type SkipOccurrenceButtonProps = {
  /** Серверный `occurrence.id`: клиент его не собирает (AD-14). */
  readonly occurrenceId: string;
  /** Готовое решение строки. */
  readonly view: SkipOccurrenceView;
  /** `testID` кнопки «Пропустить». */
  readonly skipTestID: string;
  /** `testID` кнопки «Вернуть». */
  readonly restoreTestID: string;
  /** `testID` пометки «пропущено». */
  readonly skippedTestID: string;
  /** `testID` пометки «пропуск не подтверждён». */
  readonly unsavedTestID: string;
  /** `testID` кнопки резолюции конфликта; `null` — не показывать её. */
  readonly resolveTestID?: string;
  /** Экран перечитывает строки после постановки команды. */
  readonly onChanged?: () => void;
  /** Резолюция конфликта против `currentVersion` ветки occurrence (AD-31). */
  readonly onResolve?: (occurrenceId: string) => void;
};

export function SkipOccurrenceButton({
  occurrenceId,
  view,
  skipTestID,
  restoreTestID,
  skippedTestID,
  unsavedTestID,
  resolveTestID,
  onChanged,
  onResolve,
}: SkipOccurrenceButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const press = useCallback(() => {
    if (busy || view.target === null) return;

    setBusy(true);
    setError(null);

    void skipOccurrenceAction(occurrenceId, view.target).then(
      () => {
        setBusy(false);
        // Строка перечитывается: намерение видно отдельно от подтверждённого
        // (AD-24), а «пропуск не подтверждён» появляется только из снимка.
        onChanged?.();
      },
      () => {
        setBusy(false);
        setError(COPY.schedule.skip.changeFailed);
      },
    );
  }, [busy, occurrenceId, onChanged, view.target]);

  const resolve = useCallback(() => {
    if (busy || onResolve === undefined) return;

    onResolve(occurrenceId);
  }, [busy, occurrenceId, onResolve]);

  return (
    <Box gap="sm">
      {view.skipped ? (
        <Text variant="caption" tone="muted" testID={skippedTestID}>
          {SKIP_OCCURRENCE_TEXTS.skipped}
        </Text>
      ) : null}

      {view.showUnsaved ? (
        <Text variant="caption" tone="accent" testID={unsavedTestID}>
          {view.statusText}
        </Text>
      ) : null}

      {error === null ? (
        // Пометка «не подтверждено» уже объяснила состояние: второй текст о том
        // же был бы шумом. Конфликт, отказ и недоступность показываются здесь.
        view.showUnsaved ? null : (
          <Text variant="caption" tone="muted">
            {view.statusText}
          </Text>
        )
      ) : (
        <Text variant="caption" tone="danger">
          {error}
        </Text>
      )}

      <Box className="flex-row items-center" gap="sm">
        {view.showResolve && resolveTestID !== undefined ? (
          <Button
            size="sm"
            onPress={resolve}
            isDisabled={busy}
            testID={resolveTestID}
            accessibilityLabel={COPY.schedule.skip.resolveA11y}
          >
            {SKIP_OCCURRENCE_TEXTS.resolve}
          </Button>
        ) : null}

        {view.showSkip ? (
          <Button
            size="sm"
            onPress={press}
            isDisabled={busy || !view.canAct}
            testID={skipTestID}
            accessibilityLabel={COPY.schedule.skip.skipA11y}
          >
            {busy ? COPY.schedule.skip.skipping : view.actionLabel}
          </Button>
        ) : null}

        {view.showRestore ? (
          <Button
            size="sm"
            onPress={press}
            isDisabled={busy || !view.canAct}
            testID={restoreTestID}
            accessibilityLabel={COPY.schedule.skip.restoreA11y}
          >
            {busy ? COPY.schedule.skip.restoring : view.actionLabel}
          </Button>
        ) : null}
      </Box>
    </Box>
  );
}
