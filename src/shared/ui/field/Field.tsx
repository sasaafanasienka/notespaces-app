import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Text } from '../text';

/**
 * Field — подпись, поле и сообщение об ошибке как одна единица формы (AD-52).
 *
 * Зачем отдельный примитив. До него каждая форма собирала `label + Input + error`
 * вручную через `Box gap="sm"`, и ошибка, появляясь, **двигала** вёрстку: соседние
 * поля уезжали вниз. Здесь ошибка позиционируется абсолютно, а её место
 * зарезервировано постоянной полосой, поэтому появление текста не меняет ни одну
 * соседнюю строку.
 *
 * Почему зазор 6 с обеих сторон. Подпись и поле, как и поле и ошибка, разделены
 * одним и тем же `6`: `gap-1.5` для подписи и `pb-6` минус `bottom-0.5` и строка
 * ошибки `leading-4` для сообщения. Раньше подпись отстояла на 8, а ошибка — на
 * случайную величину от высоты строки; теперь оба зазора равны по построению.
 *
 * Почему ошибка прижата к низу полосы. `bottom-0.5` отсчитывается от низа
 * зарезервированных 24 px, поэтому сообщение остаётся внутри своего слота и не
 * наезжает на следующее поле.
 *
 * Почему `hint` (12) для подписи и ошибки. По решению дизайна они на ступень
 * меньше основного текста: 14 → 12 (≈ в 1.25 раза), и это отдельная роль
 * типографики, а не `label` карточек, который остаётся 14.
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
    <View className={`relative gap-1.5 pb-6 ${className ?? ''}`} testID={testID}>
      {label.length === 0 ? null : (
        <Text variant="hint" weight="medium" tone="muted">
          {label}
        </Text>
      )}

      {children}

      {error === undefined ? null : (
        <Text
          variant="hint"
          tone="danger"
          className="absolute bottom-0.5 left-0 right-0 leading-4"
          testID={errorTestID}
        >
          {error}
        </Text>
      )}
    </View>
  );
}
