import { BlurView } from 'expo-blur';
import { useCallback, useState, type ReactNode } from 'react';
import { Modal, Pressable, View } from 'react-native';

import { COPY } from '@/shared/config';
import { Box, Icon, Text, useAppBlurTarget, type IconName } from '@/shared/ui';

import {
  type CreateOption,
  type CreateOptionKey,
} from '../model/createOptions';

/**
 * AppTabBar — нижний таб-бар приложения (AD-50: виджет, не страница).
 *
 * Почему виджет. Ряд действий живёт над списком и не знает ни про SQLite, ни
 * про сессию: страница передаёт готовые обработчики и пункты меню, а бар
 * отвечает только за раскладку, состояние «меню открыто» и доступность.
 *
 * Почему `Modal` для меню. Пункты «что создать» и пункты бургера всплывают над
 * баром, и тап вне панели обязан их закрывать. `Modal` даёт это без абсолютных
 * слоёв на весь экран и без нового пакета; панель — обычная карточка на
 * семантике (`surface`, `border`).
 *
 * Почему «+» отдельным блоком. Создание — главное действие, его не смешиваем
 * с навигацией: слева frosted pill (BlurView) с calendar/areas/trash/menu,
 * справа отдельная accent-кнопка. Два блока, не одна полоса.
 *
 * Почему без «назад». Возврат на Android даёт системная кнопка и жесты, а второй
 * способ выйти из экрана только путал бы: пункт «назад» снят, и на его месте стоит
 * «календарь» (CAP-1). Остальные пункты не меняются.
 */
export type AppTabBarItem = {
  readonly key: string;
  readonly label: string;
  readonly icon: IconName;
  /** Уточнение под подписью: «Текст», «скоро». */
  readonly hint?: string;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
};

export type AppTabBarTestIDs = {
  readonly bar?: string;
  readonly calendar?: string;
  readonly workspaces?: string;
  readonly create?: string;
  readonly trash?: string;
  readonly menu?: string;
  readonly createMenu?: string;
  readonly burgerMenu?: string;
};

export type AppTabBarProps = {
  readonly onCalendar: () => void;
  /** Экран календаря открыт: пункт подсвечен, как «корзина» на своём экране. */
  readonly calendarActive: boolean;
  readonly onWorkspaces: () => void;
  /**
   * Пункты меню «+»: что именно создать.
   *
   * Тип пунктов — модель, а не общий `AppTabBarItem`: ключ пункта объявлен
   * объединением, поэтому бар не может отдать хосту ключ, которого тот не знает.
   */
  readonly createOptions: readonly CreateOption[];
  readonly onCreate: (key: CreateOptionKey) => void;
  /**
   * Показывать ли кнопку создания (E8-S7, AC5).
   *
   * `false` — на экране, где создавать некуда (корзина): кнопка не «мертвеет», а
   * отсутствует вовсе, потому что подсказка «нажми и ничего не будет» хуже, чем
   * её отсутствие. По умолчанию показывается: экраны без корзины её не прячут.
   */
  readonly showCreate?: boolean;
  readonly trashActive: boolean;
  readonly onTrash: () => void;
  /** Пункты бургера: синхронизация, настройки области и т. п. */
  readonly menu: readonly AppTabBarItem[];
  /**
   * Действие внизу бургер-меню (например, «Выйти»). Живёт отдельно от пунктов,
   * потому что это не навигация, а действие со своим подтверждением.
   */
  readonly menuFooter?: ReactNode;
  readonly testIDs?: AppTabBarTestIDs;
};

type MenuKind = 'create' | 'burger' | null;

/**
 * Пункт навигации в pill.
 *
 * Состояния два, а не три: пункт либо ведёт на свой экран, либо нет. Признака
 * «недоступен» здесь больше нет — он существовал ровно для «назад» на корневом
 * экране, а этот пункт снят (CAP-1); подсветка осталась одна — «где мы сейчас».
 */
function TabButton({
  icon,
  label,
  active = false,
  onPress,
  testID,
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly active?: boolean;
  readonly onPress: () => void;
  readonly testID?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      className="items-center justify-center px-3 py-3"
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
    >
      <Icon name={icon} size={24} tone={active ? 'accent' : 'default'} />
    </Pressable>
  );
}

function MenuRow({
  item,
  onPress,
  testID,
}: {
  readonly item: AppTabBarItem;
  readonly onPress: () => void;
  readonly testID?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={item.disabled === true}
      className="flex-row items-center gap-3 rounded-xl px-3 py-3"
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={item.label}
      accessibilityState={{ disabled: item.disabled === true }}
    >
      <Icon name={item.icon} size={22} tone={item.disabled === true ? 'muted' : 'default'} />
      <Box className="flex-1">
        <Text variant="body" tone={item.disabled === true ? 'muted' : 'default'}>
          {item.label}
        </Text>
        {item.hint === undefined ? null : (
          <Text variant="hint" tone="muted">
            {item.hint}
          </Text>
        )}
      </Box>
    </Pressable>
  );
}

export function AppTabBar({
  onCalendar,
  calendarActive,
  onWorkspaces,
  createOptions,
  onCreate,
  showCreate = true,
  trashActive,
  onTrash,
  menu,
  menuFooter,
  testIDs,
}: AppTabBarProps) {
  const [open, setOpen] = useState<MenuKind>(null);
  const blurTarget = useAppBlurTarget();

  const close = useCallback(() => setOpen(null), []);

  const chooseCreate = useCallback(
    (item: CreateOption) => {
      setOpen(null);
      if (item.disabled) return;
      onCreate(item.key);
    },
    [onCreate],
  );

  const chooseMenu = useCallback((item: AppTabBarItem) => {
    setOpen(null);
    if (item.disabled === true) return;
    item.onPress?.();
  }, []);

  return (
    <>
      <Box className="mx-4 flex-row items-stretch gap-2" testID={testIDs?.bar ?? 'app-tab-bar'}>
        <BlurView
          intensity={55}
          tint="systemUltraThinMaterialLight"
          blurMethod="dimezisBlurViewSdk31Plus"
          blurTarget={blurTarget}
          style={{
            flex: 1,
            minWidth: 0,
            overflow: 'hidden',
            borderRadius: 16,
          }}
          className="border border-border"
        >
          <Box className="flex-row items-center justify-between bg-surface-glass px-2 py-1">
            <TabButton
              icon="calendar-outline"
              label={COPY.calendar.tab}
              active={calendarActive}
              onPress={onCalendar}
              testID={testIDs?.calendar}
            />
            <TabButton
              icon="albums-outline"
              label={COPY.workspaces.title}
              onPress={onWorkspaces}
              testID={testIDs?.workspaces}
            />
            <TabButton
              icon="trash-outline"
              label={COPY.notes.trashTitle}
              active={trashActive}
              onPress={onTrash}
              testID={testIDs?.trash}
            />
            <TabButton
              icon="menu"
              label={COPY.common.menu}
              onPress={() => setOpen('burger')}
              testID={testIDs?.menu ?? 'app-tab-bar-menu'}
            />
          </Box>
        </BlurView>

        {showCreate ? (
          <Pressable
            onPress={() => setOpen('create')}
            className="aspect-square items-center justify-center rounded-2xl bg-accent"
            testID={testIDs?.create ?? 'app-tab-bar-create'}
            accessibilityRole="button"
            accessibilityLabel={COPY.common.create}
          >
            <Icon name="add" size={28} tone="on-accent" />
          </Pressable>
        ) : null}
      </Box>

      <Modal
        transparent
        visible={open !== null}
        animationType="fade"
        onRequestClose={close}
        statusBarTranslucent
      >
        <View className="flex-1 justify-end">
          <Pressable className="absolute inset-0" onPress={close} accessibilityLabel={COPY.common.close} />

          <BlurView
            intensity={55}
            tint="systemUltraThinMaterialLight"
            blurMethod="dimezisBlurViewSdk31Plus"
            blurTarget={blurTarget}
            style={{
              marginHorizontal: 16,
              marginBottom: 96,
              overflow: 'hidden',
              borderRadius: 16,
            }}
            className="border border-border"
            testID={open === 'create' ? testIDs?.createMenu : testIDs?.burgerMenu}
          >
            <Box className="gap-1 bg-surface-glass p-2">
              {/* Два вида пунктов — два типа ключей: «создать» отдаёт ключ модели,
                  бургер — своё действие. Общий `item.key` смешал бы их. */}
              {open === 'create'
                ? createOptions.map((item) => (
                    <MenuRow
                      key={item.key}
                      item={item}
                      onPress={() => chooseCreate(item)}
                      testID={item.key}
                    />
                  ))
                : menu.map((item) => (
                    <MenuRow
                      key={item.key}
                      item={item}
                      onPress={() => chooseMenu(item)}
                      testID={item.key}
                    />
                  ))}

              {open === 'burger' && menuFooter !== undefined ? (
                <Box className="mt-1 gap-1 border-t border-border pt-2">{menuFooter}</Box>
              ) : null}
            </Box>
          </BlurView>
        </View>
      </Modal>
    </>
  );
}
