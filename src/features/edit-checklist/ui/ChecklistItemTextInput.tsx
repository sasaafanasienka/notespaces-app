/**
 * Поле ввода текста пункта (E9-S2, AC3, AC6; AD-41, AD-50, AD-52).
 *
 * Почему подтверждение, а не запись на каждый символ. Текст пункта — живой
 * `Y.Text`, и правка одного символа в середине не заменяет весь текст
 * (`setItemText`, S1). Но каждая запись — это строка `yjs_updates` и кадр, поэтому
 * подтверждением считается конец ввода (`onBlur`/`onSubmitEditing`), а не каждая
 * буква: сто символов не должны дать сто строк хвоста. Незатронутые участки при
 * этом не переписываются, а `id`/`checked` и сам объект `Y.Text` сохраняются.
 *
 * Почему ввод локальный. Пока пользователь печатает, экран показывает черновик;
 * документ меняется только подтверждённым значением. Если текст не изменился,
 * правки нет вовсе: дверь увидела бы пустой апдейт и вернула бы `seq: null`.
 *
 * Чего здесь нет: `Y.Doc`, порта и базы. `onCommit` приходит пропсом из страницы,
 * `testID` — из словаря (AC6), кита наружу нет: только `shared/ui`.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import type { ChecklistEditorState, NoteChecklistMutationResult } from '@/entities/note';
import { Box, Input, Text } from '@/shared/ui';

import {
  canRunChecklistAction,
  checklistActionStatus,
  resolveChecklistActionState,
  type ChecklistActionStatus,
} from '../model/checklistActionState';

export type ChecklistItemTextInputProps = {
  /** `testID` поля: словарь ведёт страница (AC6). */
  readonly testID: string;
  /** Текст пункта из документа (источник значения). */
  readonly value: string;
  /** Готовое состояние экрана: оно решает, доступен ли ввод (AC3, AC5). */
  readonly editor: ChecklistEditorState;
  /** Подтверждает текст через порт сессии (AC3). */
  readonly onCommit: (text: string) => Promise<NoteChecklistMutationResult>;
};

export function ChecklistItemTextInput({
  testID,
  value,
  editor,
  onCommit,
}: ChecklistItemTextInputProps) {
  const [draft, setDraft] = useState(value);
  const [status, setStatus] = useState<ChecklistActionStatus>('idle');
  const [code, setCode] = useState<string | null>(null);
  const inFlight = useRef(false);

  // Документ — источник значения: пришла чужая правка (или применилась наша) —
  // черновик выравнивается. Во время ввода документ этой строки не меняется,
  // потому что запись идёт только подтверждением.
  useEffect(() => {
    setDraft(value);
  }, [value]);

  const plan = resolveChecklistActionState({ action: 'editText', status, code, editor });

  const commit = useCallback(() => {
    if (inFlight.current || !canRunChecklistAction(editor, 'editText')) {
      return;
    }

    // Не изменилось — не правка: строка хвоста без изменений не пишется (S1).
    if (draft === value) {
      return;
    }

    inFlight.current = true;
    setStatus('pending');
    setCode(null);

    void onCommit(draft).then(
      (result) => {
        const next = checklistActionStatus(result);
        inFlight.current = false;
        setStatus(next.status);
        setCode(next.code);
      },
      () => {
        inFlight.current = false;
        setStatus('failed');
        setCode(null);
      },
    );
  }, [draft, editor, onCommit, value]);

  return (
    <Box gap="sm">
      <Input
        testID={testID}
        value={draft}
        onChangeText={setDraft}
        size="sm"
        editable={plan.enabled}
        // Подтверждение — конец ввода: клавиатура «готово» и потеря фокуса.
        onSubmitEditing={commit}
        onBlur={commit}
        accessibilityLabel={plan.label}
      />
      {plan.failureText === null ? null : (
        <Text variant="caption" tone="danger">
          {plan.failureText}
        </Text>
      )}
    </Box>
  );
}
