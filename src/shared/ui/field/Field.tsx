import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Text } from '../text';

/**
 * Field — подпись, поле и сообщение об ошибке как одна единица формы (AD-52).
 *
 * Зачем отдельный примитив. До него каждая форма собирала `label + Input + error`
 * вручную через `Box gap="sm"`, и ошибка, появляясь, **двигала** вёрстку: соседние
 * поля уезжали вниз. Здесь ошибка позиционируется абсолютно, а её место
 * зарезервировано постоянным `pb-7`, поэтому появление текста не меняет ни одну
 * соседнюю строку.
 *
 * Почему ошибка прижата к низу, а не к полю. `bottom-0` отсчитывается от низа
 * зарезервированной полосы, поэтому сообщение любой высоты остаётся внутри своего
 * слота и не наезжает на следующее поле. Зазор до поля — это `pb-7` минус высота
 * строки ошибки (≈8), то есть тот же порядок, что зазор подписи (6).
 *
 * Почему гэп 6 (`gap-1.5`). Подпись и поле больше не разъезжаются на 8: по
 * решению дизайна зазор между ними — 6.
 */
export type FieldProps = {
  /** Подпись над полем; пустая строка скрывает строку целиком. */
  readonly label: string;
  /** Текст ошибки; `undefined` — ошибки нет, но место под неё всё равно занято. */
  readonly error?: string;
  /** `testID` сообщения об ошибке (у поля — свой `testID`). */
  readonly errorTestID?: string;
  readonly testID?: string;
  readonly children?: ReactNode;
  readonly className?: string;
};

export function Field({ label, error, errorTestID, testID, children, className }: FieldProps) {
  return (
    <View className={`relative gap-1.5 pb-8 ${className ?? ''}`} testID={testID}>
      {label.length === 0 ? null : (
        <Text variant="label" tone="muted">
          {label}
        </Text>
      )}

      {children}

      {error === undefined ? null : (
        <Text
          variant="caption"
          tone="danger"
          className="absolute bottom-1 left-0 right-0"
          testID={errorTestID}
        >
          {error}
        </Text>
      )}
    </View>
  );
}
