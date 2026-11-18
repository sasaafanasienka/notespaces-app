import { useState } from 'react';
import type { TextInputProps } from 'react-native';
import { Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Input as HeroInput } from 'heroui-native/input';
import { InputGroup } from 'heroui-native/input-group';
import { tv, type VariantProps } from 'tailwind-variants';
import { withUniwind } from 'uniwind';

import { COPY } from '@/shared/config';

/**
 * Input — поле ввода слоя `shared/ui` поверх `heroui-native/input` (AD-52).
 *
 * Почему не голый кит. Наружу не должны протекать ни типы кита, ни его
 * дефолтные цвета: наш вариант задаётся семантическими классами (AD-53), а
 * `background={null}` обязателен.
 *
 * Почему `background={null}`. Кит рисует под полем слой `Input.Background` с
 * fallback-цветом `field`, а в маппинге токенов (`tokens.generated.ts`,
 * `heroUIMap`) переменных `--field`/`--field-placeholder` нет — такой слой
 * выглядел бы пустым (прозрачным) на телефоне. Поэтому фон и рамка задаются
 * нашими классами (`bg-field`, `border-border`), а подсказка — классом
 * `text-text-muted` вместо несуществующего `field-placeholder`.
 *
 * Почему `TextInputProps` используется только для типов отдельных пропсов.
 * Пробрасывать наружу весь набор кита значило бы разрешить экрану менять
 * цвета и стили в обход токенов; здесь перечислены только нужные поля.
 *
 * Почему глазик внутри `Input`. Для `secureTextEntry` показ/скрытие — часть
 * поля, а не экрана: кит даёт `InputGroup.Suffix`, а наружу остаётся тот же
 * API. По умолчанию toggle включён для пароля; `revealable={false}` отключает.
 */

const StyledIonicons = withUniwind(Ionicons);

const input = tv({
  base: 'rounded-xl border bg-field text-text',
  variants: {
    size: {
      // Высота `md` — общая с кнопкой (`Button` рисует те же 54): поле и главное
      // действие формы совпадают по росту. `sm` остаётся компактным.
      md: 'px-3 py-3 text-base min-h-[54px]',
      sm: 'px-3 py-2 text-sm',
    },
    invalid: {
      true: 'border-danger',
      false: 'border-border',
    },
    disabled: {
      true: 'opacity-50',
      false: '',
    },
  },
  defaultVariants: {
    size: 'md',
    invalid: false,
    disabled: false,
  },
});

export type InputProps = VariantProps<typeof input> & {
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly placeholder?: string;
  /** Скрытый ввод для пароля (AC7: по умолчанию не открытым текстом). */
  readonly secureTextEntry?: boolean;
  /**
   * Кнопка «показать / скрыть» для `secureTextEntry`.
   * По умолчанию `true`, когда поле парольное.
   */
  readonly revealable?: boolean;
  readonly keyboardType?: TextInputProps['keyboardType'];
  readonly autoCapitalize?: TextInputProps['autoCapitalize'];
  readonly autoComplete?: TextInputProps['autoComplete'];
  readonly textContentType?: TextInputProps['textContentType'];
  readonly autoCorrect?: boolean;
  readonly editable?: boolean;
  readonly returnKeyType?: TextInputProps['returnKeyType'];
  readonly onSubmitEditing?: () => void;
  /**
   * Потеря фокуса (E9-S2, AC3).
   *
   * Нужен чек-листу: текст пункта подтверждается не на каждый символ (иначе
   * каждая буква была бы отдельной строкой `yjs_updates`), а когда пользователь
   * закончил, — по `onBlur` и по `onSubmitEditing`. Это проп `TextInput`, и
   * пробрасывать его — работа обёртки, а не повод открывать кит наружу.
   */
  readonly onBlur?: () => void;
  readonly testID?: string;
  readonly accessibilityLabel?: string;
  readonly className?: string;
};

type FieldProps = {
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly placeholder?: string;
  readonly secureTextEntry: boolean;
  readonly keyboardType?: TextInputProps['keyboardType'];
  readonly autoCapitalize?: TextInputProps['autoCapitalize'];
  readonly autoComplete?: TextInputProps['autoComplete'];
  readonly textContentType?: TextInputProps['textContentType'];
  readonly autoCorrect?: boolean;
  readonly editable: boolean;
  readonly returnKeyType?: TextInputProps['returnKeyType'];
  readonly onSubmitEditing?: () => void;
  readonly onBlur?: () => void;
  readonly testID?: string;
  readonly accessibilityLabel?: string;
  readonly className: string;
};

function FieldInput({
  value,
  onChangeText,
  placeholder,
  secureTextEntry,
  keyboardType,
  autoCapitalize,
  autoComplete,
  textContentType,
  autoCorrect,
  editable,
  returnKeyType,
  onSubmitEditing,
  onBlur,
  testID,
  accessibilityLabel,
  className,
}: FieldProps) {
  return (
    <HeroInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderColorClassName="text-text-muted"
      selectionColorClassName="text-accent"
      className={className}
      // Слой кита не рисуется: `--field` в токенах нет (см. комментарий модуля).
      background={null}
      secureTextEntry={secureTextEntry}
      keyboardType={keyboardType}
      autoCapitalize={autoCapitalize}
      autoComplete={autoComplete}
      textContentType={textContentType}
      autoCorrect={autoCorrect}
      editable={editable}
      returnKeyType={returnKeyType}
      onSubmitEditing={onSubmitEditing}
      onBlur={onBlur}
      testID={testID}
      accessibilityLabel={accessibilityLabel}
    />
  );
}

export function Input({
  value,
  onChangeText,
  placeholder,
  secureTextEntry = false,
  revealable,
  keyboardType,
  autoCapitalize,
  autoComplete,
  textContentType,
  autoCorrect,
  editable = true,
  returnKeyType,
  onSubmitEditing,
  onBlur,
  testID,
  accessibilityLabel,
  className,
  size = 'md',
  invalid = false,
  disabled = !editable,
}: InputProps) {
  const [revealed, setRevealed] = useState(false);
  const showReveal = secureTextEntry && (revealable ?? true);
  const fieldClassName = input({ size, invalid, disabled, className });

  const fieldProps: FieldProps = {
    value,
    onChangeText,
    placeholder,
    secureTextEntry: secureTextEntry && !revealed,
    keyboardType,
    autoCapitalize,
    autoComplete,
    textContentType,
    autoCorrect,
    editable,
    returnKeyType,
    onSubmitEditing,
    onBlur,
    testID,
    accessibilityLabel,
    className: fieldClassName,
  };

  if (!showReveal) {
    return <FieldInput {...fieldProps} />;
  }

  return (
    <InputGroup isDisabled={disabled} className="w-full">
      <InputGroup.Input
        value={fieldProps.value}
        onChangeText={fieldProps.onChangeText}
        placeholder={fieldProps.placeholder}
        placeholderColorClassName="text-text-muted"
        selectionColorClassName="text-accent"
        className={fieldProps.className}
        background={null}
        secureTextEntry={fieldProps.secureTextEntry}
        keyboardType={fieldProps.keyboardType}
        autoCapitalize={fieldProps.autoCapitalize}
        autoComplete={fieldProps.autoComplete}
        textContentType={fieldProps.textContentType}
        autoCorrect={fieldProps.autoCorrect}
        editable={fieldProps.editable}
        returnKeyType={fieldProps.returnKeyType}
        onSubmitEditing={fieldProps.onSubmitEditing}
        onBlur={fieldProps.onBlur}
        testID={fieldProps.testID}
        accessibilityLabel={fieldProps.accessibilityLabel}
      />
      <InputGroup.Suffix>
        <Pressable
          onPress={() => setRevealed((current) => !current)}
          disabled={disabled}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={
            revealed ? COPY.common.hidePassword : COPY.common.showPassword
          }
          testID={testID === undefined ? undefined : `${testID}-reveal`}
        >
          <StyledIonicons
            name={revealed ? 'eye-off-outline' : 'eye-outline'}
            size={20}
            colorClassName="accent-text-muted"
          />
        </Pressable>
      </InputGroup.Suffix>
    </InputGroup>
  );
}
