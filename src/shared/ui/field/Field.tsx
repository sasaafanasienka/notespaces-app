import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Text } from '../text';

/**
 * Field — подпись, поле и сообщение об ошибке как одна единица формы (AD-52).
 *
 * Почему ошибка в потоке, а не абсолютом. Сначала её место резервировалось
 * постоянной полосой, чтобы появление текста не двигало вёрстку. На практике
 * полоса давала «дыры» под каждым полем даже без ошибки, и дизайн выбрал
 * обратный компромисс: ошибка занимает место только когда есть, а появление
 * текста сдвигает то, что ниже. Это осознанное решение, а не регрессия.
 *
 * Почему зазор 6. Подпись и поле, как и поле и ошибка, разделены одним и тем же
 * `6` (`gap-1.5`): сообщение читается как часть поля, а не как новый блок.
 *
 * Почему `hint` (12) для подписи и ошибки. По решению дизайна они на ступень
 * меньше основного текста: 14 → 12 (≈ в 1.25 раза), и это отдельная роль
 * типографики, а не `label` карточек, который остаётся 14.
 */
export type FieldProps = {
  /** Подпись над полем; пустая строка скрывает строку целиком. */
  readonly label: string;
  /** Текст ошибки; `undefined` — ошибки нет и места под неё нет. */
  readonly error?: string;
  /** `testID` сообщения об ошибке (у поля — свой `testID`). */
  readonly errorTestID?: string;
  readonly testID?: string;
  readonly children?: ReactNode;
  readonly className?: string;
};

export function Field({ label, error, errorTestID, testID, children, className }: FieldProps) {
  return (
    <View className={`gap-1.5 ${className ?? ''}`} testID={testID}>
      {label.length === 0 ? null : (
        <Text variant="hint" weight="medium" tone="muted">
          {label}
        </Text>
      )}

      {children}

      {error === undefined ? null : (
        <Text variant="hint" tone="danger" testID={errorTestID}>
          {error}
        </Text>
      )}
    </View>
  );
}
