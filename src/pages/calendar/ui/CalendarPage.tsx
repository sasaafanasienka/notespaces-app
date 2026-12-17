/**
 * Экран календаря: полосы дней с заметками и пустое окно (CAP-1, CAP-3, CAP-5;
 * AD-24, AD-36, AD-40, AD-50, AD-52, AD-53).
 *
 * Композиция срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов (AD-50):
 * - `entities/occurrence` даёт ленту (`useCalendarFeed`) вместе с ростом окна и
 *   догрузкой дат — сеть живёт в сущности, страница её не касается;
 * - `entities/session` — доступ к сессии: от её имени сущность спрашивает даты;
 * - `shared/config` — адрес заметки и тексты;
 * - `shared/ui` — единственная дверь к разметке (AD-52).
 *
 * Что решает страница, а что — модель: фильтр дней с заметками, подпись дня,
 * пометка «сегодня», признак выходного, заголовок строки, текст пустого окна,
 * текст состояния догрузки, доступность ссылок роста и `testID` приходят из
 * `calendarScreenState`. В JSX не остаётся ни одного сравнения даты или состояния,
 * а границы окна страница не сдвигает — это делает модель окна. Пустой день
 * отфильтрован моделью, поэтому полоса рисуется только для дня с заметками.
 *
 * Чего здесь нет:
 * - **сети** — ни запроса, ни клиента, ни `fetch`: догрузку делает сущность, а
 *   страница только передаёт ей доступ к сессии (AD-50);
 * - **своего верха страницы** — заголовок и «назад» рисует общая `PageHeader`
 *   (CAP-1), а правило «история или fallback» для возврата живёт в `usePageBack`
 *   (CAP-2): второй верх и второй способ выйти не появляются;
 * - **арифметики дат** — рост окна приходит готовым вызовом `feed.growEarlier` /
 *   `feed.growLater`; `addDays` и границы окна в разметке не считаются;
 * - **кэша ленты** — закрыл экран, лента забыта; следующий вход читает проекцию
 *   заново (AD-51).
 */

import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef } from 'react';
import { Pressable, ScrollView } from 'react-native';

import { useCalendarFeed } from '@/entities/occurrence';
import { sessionAuth } from '@/entities/session';
import { NOTE_ROUTE, ROUTES } from '@/shared/config';
import {
  Box,
  Button,
  EmptyState,
  PageHeader,
  Screen,
  Skeleton,
  Text,
  useAppScrollPaddingBottom,
  usePageBack,
} from '@/shared/ui';

import {
  CALENDAR_SCREEN_TEST_IDS as IDS,
  CALENDAR_SCREEN_TEXTS as TEXTS,
  calendarScreenState,
} from '../model/calendarScreenState';
import type { CalendarScreenDay, CalendarScreenNote } from '../model/calendarScreenState';

/** Сколько заглушек показывает первая загрузка: неделя «не пуста на глаз». */
const LOADING_SKELETON_COUNT = 7;

/**
 * Экран календаря.
 *
 * `revision` не передаётся: своего источника роста версии проекции у экрана нет —
 * он читает ленту при открытии, при возврате с заметки и по кнопке «Повторить».
 * Каждый такой проход заново догружает даты окна: повтор — это тот же проход, а не
 * второй механизм.
 */
export function CalendarPage() {
  const router = useRouter();
  const feed = useCalendarFeed({ auth: sessionAuth });
  const reload = feed.reload;
  const growEarlier = feed.growEarlier;
  const growLater = feed.growLater;

  const view = calendarScreenState({ feed });
  const scrollBottomPad = useAppScrollPaddingBottom();

  /**
   * Возврат с открытой заметки: лента перечитывается из проекции.
   *
   * Пока заметка открыта, окно `GET /notes/{id}/occurrences` могло дописать даты в
   * `occurrences` — иначе календарь показывал бы состояние до открытия заметки.
   * Первый фокус пропускается: начальное чтение уже делает хук, и второй проход на
   * монтировании только мигал бы скелетонами (тот же приём, что у списка заметок).
   */
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;

        return;
      }

      reload();
    }, [reload]),
  );

  const openNote = (note: CalendarScreenNote) => {
    router.push({ pathname: NOTE_ROUTE, params: { noteId: note.noteId } });
  };

  /**
   * «Назад» календаря (CAP-2; header-contract.md).
   *
   * Родитель места — области: календарь открывается из нижнего бара, а не из
   * папки, поэтому без истории возврат идёт в корень приложения. Правило
   * «история или fallback» живёт в хуке, а не в разметке.
   */
  const goBack = usePageBack({ fallback: ROUTES.workspaces });

  return (
    <Screen testID={IDS.screen}>
      {/* Шапка вне прокрутки (CAP-1): лента дней прокручивается под ней. */}
      <PageHeader title={view.title} onBack={goBack} />

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingBottom: scrollBottomPad }}
      >
        <Box gap="md" paddingY="md">

          {view.kind === 'loading' ? (
            <Box paddingX="md" gap="sm">
              {Array.from({ length: LOADING_SKELETON_COUNT }, (_, index) => (
                <Skeleton key={`calendar-skeleton-${index + 1}`} className="h-12 w-full" />
              ))}
            </Box>
          ) : null}

          {view.errorText === null ? null : (
            // Отказ — состояние экрана, а не пустая лента: выдавать «не прочитали»
            // за «заметок нет» значило бы врать о проекции. Уже прочитанные дни при
            // этом не исчезают — отказ перечитывания не отменяет того, что видно.
            <Box padding="lg" paddingX="md" gap="sm" align="center" testID={IDS.error}>
              <Text variant="caption" tone="muted">
                {view.errorText}
              </Text>
              <Button
                size="sm"
                onPress={reload}
                testID={IDS.errorRetry}
                accessibilityLabel={TEXTS.retry}
              >
                {TEXTS.retry}
              </Button>
            </Box>
          )}

          {view.autoloadText === null ? null : (
            // Состояние догрузки — отдельная строка, а не замена ленты: пока она
            // идёт, дни уже видны, а после отказа остаются на месте (CAP-5).
            <Box paddingX="md" testID={IDS.autoload}>
              <Text variant="caption" tone={view.autoloadTone}>
                {view.autoloadText}
              </Text>
            </Box>
          )}

          {view.canGrowEarlier ? (
            // Рост окна сверху: добавляет ровно предыдущую неделю (CAP-3).
            // Отступ `py-3` — часть цели нажатия: строка акцентного текста без
            // отступа была бы слишком мелкой мишенью.
            <Box paddingX="md">
              <Pressable
                onPress={growEarlier}
                className="py-3"
                testID={IDS.growEarlier}
                accessibilityRole="button"
                accessibilityLabel={TEXTS.loadEarlier}
              >
                <Text variant="label" tone="accent">
                  {TEXTS.loadEarlier}
                </Text>
              </Pressable>
            </Box>
          ) : null}

          {view.emptyText === null ? null : (
            // Пустое окно — состояние, а не отказ и не загрузка (EMPTY_WINDOW):
            // текст уже посчитан моделью по числу недель, а ссылки роста ниже
            // остаются на месте — именно они дают выйти за границы окна.
            <EmptyState title={view.emptyText} testID={IDS.emptyState} />
          )}

          {view.days.length === 0 ? null : (
            <Box testID={IDS.list}>
              {view.days.map((day: CalendarScreenDay) => (
                // Полоса даты — во всю ширину: у дня нет горизонтального отступа,
                // он живёт внутри полосы. Выходной получает акцентный фон, будни —
                // `surface`; `border-b` между днями больше нет. Список заметок
                // лежит под полосой на фоне экрана, а не внутри её фона.
                <Box key={day.date} testID={day.testID}>
                  <Box
                    background={day.isWeekend ? 'accent' : 'surface'}
                    paddingX="md"
                    paddingY="sm"
                  >
                    <Box className="flex-row items-center" gap="sm">
                      <Text
                        variant="hint"
                        tone={day.isWeekend ? 'on-accent' : 'default'}
                        testID={day.dateTestID}
                      >
                        {day.label}
                      </Text>
                      {day.isToday ? (
                        <Text
                          variant="caption"
                          tone={day.isWeekend ? 'on-accent' : 'accent'}
                          testID={IDS.dayToday}
                        >
                          {TEXTS.today}
                        </Text>
                      ) : null}
                    </Box>
                  </Box>

                  <Box gap="xs" paddingX="md" paddingY="sm">
                    {day.notes.map((note) => (
                      <Pressable
                        key={note.noteId}
                        onPress={() => {
                          openNote(note);
                        }}
                        // Отступ — часть цели нажатия: строка текста ростом в
                        // строку была бы слишком мелкой мишенью.
                        className="py-2"
                        testID={note.testID}
                        accessibilityRole="button"
                        accessibilityLabel={note.accessibilityLabel}
                      >
                        <Text variant="body" testID={IDS.noteTitle}>
                          {note.title}
                        </Text>
                      </Pressable>
                    ))}
                  </Box>
                </Box>
              ))}
            </Box>
          )}

          {view.canGrowLater ? (
            // Рост окна снизу: добавляет ровно следующую неделю (CAP-3). Ссылка
            // стоит под лентой, потому что «позже» — это вниз по времени.
            <Box paddingX="md">
              <Pressable
                onPress={growLater}
                className="py-3"
                testID={IDS.growLater}
                accessibilityRole="button"
                accessibilityLabel={TEXTS.loadLater}
              >
                <Text variant="label" tone="accent">
                  {TEXTS.loadLater}
                </Text>
              </Pressable>
            </Box>
          ) : null}
        </Box>
      </ScrollView>
    </Screen>
  );
}
