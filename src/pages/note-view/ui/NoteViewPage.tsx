/**
 * Экран открытой заметки (E3-S6, AC1–AC5).
 *
 * Композиция трёх срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов одного слоя (AD-50):
 * - `entities/session` даёт состояние сессии и доступ к токену;
 * - `entities/note` открывает заметку по id, отдаёт документ, статус соединения
 *   и защиту от вытеснения;
 * - `shared/ui` — единственная дверь к элементам интерфейса (AD-52).
 *
 * Что решает страница, а что — ядра: «какой экран показать» решает
 * `resolveNoteView` (чистая функция, AC2/AC5), «что в документе» — `entities/note`
 * (AC3/AC4). Здесь остаётся только выбор компонента по готовому решению, поэтому
 * ни одного `if` про сеть, сессию или заголовок в JSX нет.
 *
 * Экран не пишет ни в документ, ни в сокет, ни в базу (AD-27): всё, что он
 * делает, — читает снимок и зовёт `retry` по кнопке.
 */

import { useRouter } from 'expo-router';
import { ScrollView } from 'react-native';
import { useEffect, useRef } from 'react';

import {
  EDITOR_WEB_HTML,
  NoteBody,
  NoteConnectionBadge,
  NoteTitle,
  useOpenNote,
} from '@/entities/note';
import { sessionAuth, useSession } from '@/entities/session';
import { Box, Button, Screen, Text } from '@/shared/ui';
import { EditorHost } from '@/widgets/editor-host';

import { logNoteConnection, logNoteViewOpened } from '../model/noteViewDiagnostics';
import { resolveNoteView } from '../model/noteViewState';
import { NoteViewError } from './NoteViewError';
import { NoteViewLoading } from './NoteViewLoading';
import { NoteViewUnavailable } from './NoteViewUnavailable';

export type NoteViewPageProps = {
  /** Заметка из маршрута `note/[noteId]` — открытие по id, а не по позиции (AC1). */
  readonly noteId: string;
};

/**
 * Открытая заметка: индикатор соединения, заголовок и тело (AC3, AC4, AC5).
 *
 * `ScrollView` — потому что документ длиннее экрана: без прокрутки последние
 * блоки были бы недоступны, а «read-only» не значит «нельзя прочитать».
 */
export function NoteViewPage({ noteId }: NoteViewPageProps) {
  const session = useSession();
  const router = useRouter();

  const note = useOpenNote({
    noteId,
    userId: session.userId,
    epoch: session.epoch,
    sessionState: session.state,
    auth: sessionAuth,
  });

  const view = resolveNoteView({
    restoring: session.restoring,
    sessionState: session.state,
    phase: note.phase,
    hasDocument: note.hasDocument,
    hasTitle: note.title.trim() !== '',
    connection: note.connection,
    unavailableReason: note.unavailableReason,
    error: note.error,
    documentLimit: note.documentLimit,
    // Правка включена ровно по решению контентного слоя (E4-S4, AC4): признак
    // приходит в снимке сессии, а страница его не выводит и не переписывает
    // (AD-43, AD-50).
    editable: note.editable,
    readOnlyReason: note.readOnlyReason,
    hasBlocks: note.blocks.length > 0,
  });

  /**
   * Замеры AC11: один лог на открытие и по строке на смену соединения.
   *
   * Штамп монтирования — начало отсчёта «тап → первый блок»: экран монтируется
   * сразу после навигации, поэтому разница с моментом тапа на устройстве —
   * время самой навигации. Значения печатаются, а не хранятся: числа живут в
   * `measurements.md`.
   */
  const mountedAt = useRef(Date.now());
  const openedLogged = useRef(false);
  const previousSignal = useRef<string | null>(null);

  useEffect(() => {
    if (view.kind !== 'content' || openedLogged.current) {
      return;
    }

    openedLogged.current = true;
    logNoteViewOpened({
      mountToFirstBlockMs: Date.now() - mountedAt.current,
      blocks: note.blocks.length,
      spans: note.blocks.reduce((total, block) => total + block.spans.length, 0),
      documentBytes: note.documentBytes,
    });
  }, [view.kind, note.blocks, note.documentBytes]);

  useEffect(() => {
    const signal = `${note.connection}|${note.connectionCode ?? ''}`;

    // Первый снимок логируется всегда: иначе «соединение не открылось вовсе» и
    // «открылось и сразу упало» выглядели бы в logcat одинаково — тишиной.
    if (previousSignal.current === signal) {
      return;
    }

    previousSignal.current = signal;
    logNoteConnection(note.connection, Date.now() - mountedAt.current, note.connectionCode);
  }, [note.connection, note.connectionCode]);

  // `REJECTED`/`LOGGED_OUT`: маршрут закрыт gate'ом в `app/_layout.tsx`. Пустой
  // экран заметки здесь означал бы «контента нет», а не «нужен вход» (AC2).
  if (view.kind === 'sign-in') {
    return null;
  }

  return (
    <Screen testID="note-view-screen">
      <Box padding="md" gap="sm">
        <Box className="flex-row justify-between items-center" gap="sm">
          {/*
            Переход на расписание (E7-S5, AC6). Кнопка есть у открытой заметки, а
            не у списка: расписание принадлежит заметке, и вернуться из него нужно
            штатным `back`. Маршрут вложенный (`/note/<id>/schedule`), поэтому
            существующий `note/[noteId]` не меняется и глубокие ссылки не
            вводятся.
          */}
          <Button
            size="sm"
            onPress={() => {
              router.push('/note/' + noteId + '/schedule');
            }}
            testID="note-schedule-open"
            accessibilityLabel="Открыть расписание заметки"
          >
            Расписание
          </Button>
          <NoteConnectionBadge
            status={note.connection}
            label={view.connectionLabel}
            testID={view.connectionTestID}
          />
        </Box>
      </Box>

      {view.kind === 'loading' ? <NoteViewLoading count={view.skeletonCount} /> : null}

      {view.kind === 'unavailable' ? (
        <NoteViewUnavailable reason={view.unavailableText ?? 'причина неизвестна'} />
      ) : null}

      {view.kind === 'error' ? (
        <NoteViewError message={view.errorText ?? 'Не удалось загрузить контент заметки'} onRetry={note.retry} />
      ) : null}

      {view.kind === 'content' ? (
        note.editor === null || !note.editable ? (
          <ScrollView className="flex-1" testID="note-view-content">
            <Box padding="md" gap="md">
              {/*
                Предел документа — полоска внутри контента (E3H-S3, AC2): заголовок
                и тело остаются, вид не меняется, кнопки нет. Причина эфемерная и
                снимается первым успешно применённым апдейтом.
              */}
              {view.documentLimitText === null ? null : (
                <Box
                  padding="sm"
                  gap="sm"
                  radius="md"
                  border="subtle"
                  background="surface"
                  testID="note-view-document-too-large"
                >
                  <Text variant="caption" tone="muted">
                    {view.documentLimitText}
                  </Text>
                </Box>
              )}
              {/*
                Read-only по схеме — тот же паттерн-полоска внутри контента
                (E4-S4, AC1; UX-DR3): текст из существующего словаря причин,
                второго экрана, второй кнопки и второго текста нет. Причина
                эфемерная: в SQLite она не пишется (AD-41).
              */}
              {view.readOnlyText === null ? null : (
                <Box
                  padding="sm"
                  gap="sm"
                  radius="md"
                  border="subtle"
                  background="surface"
                  testID="note-view-editor-read-only"
                >
                  <Text variant="caption" tone="muted">
                    {view.readOnlyText}
                  </Text>
                </Box>
              )}
              {view.showTitle ? <NoteTitle title={note.title} /> : null}
              <NoteBody blocks={note.blocks} />
              {/*
                Пустое состояние решает `resolveNoteView` (E4-S3, AC5): в правке
                надписи нет — пустой документ там показывает пустой параграф с
                курсором внутри бандла редактора (UX-DR5).
              */}
              {view.showEmptyNote ? (
                <Text variant="caption" tone="muted" testID="note-view-empty">
                  Заметка пуста
                </Text>
              ) : null}
            </Box>
          </ScrollView>
        ) : (
          /*
           * Редактор (E4-S2). Условие включения решил `entities/note`
           * (`noteType === 'TEXT'` и известная схема), а с E4-S4 — предикат
           * контентного слоя в снимке сессии: `editable === false` означает, что
           * ввода быть не должно, даже если порт моста уже создан (схема
           * перестала быть известной при живом редакторе). Прокрутка внутри
           * WebView, а не снаружи: вложенный ScrollView отобрал бы у редактора
           * жесты.
           */
          <Box fill padding="md" gap="md" testID="note-view-content">
            {view.documentLimitText === null ? null : (
              <Box
                padding="sm"
                gap="sm"
                radius="md"
                border="subtle"
                background="surface"
                testID="note-view-document-too-large"
              >
                <Text variant="caption" tone="muted">
                  {view.documentLimitText}
                </Text>
              </Box>
            )}
            {/*
              Полоски read-only здесь нет намеренно: в эту ветку попадает только
              документ с разрешённой правкой, а `editable === false` уводит в
              нативный read-only выше — туда же, где стоит полоска (E4-S4, AC1).
            */}
            {/*
              Заголовок в режиме правки рисует сам редактор — поле внутри бандла
              (S1/S2). Нативный `NoteTitle` над ним давал на устройстве два
              заголовка подряд (E4-S6, отклонение 8 стори S3) и ре-рендер страницы
              на каждое нажатие в заголовке. Поэтому он остался только в fallback,
              когда WebView не поднялся (UX-DR4): там без него заголовка нет вовсе.
            */}
            <EditorHost
              bridge={note.editor}
              html={EDITOR_WEB_HTML}
              fallback={
                <>
                  {view.showTitle ? <NoteTitle title={note.title} /> : null}
                  <NoteBody blocks={note.blocks} />
                </>
              }
              testID="note-view-editor"
            />
          </Box>
        )
      ) : null}
    </Screen>
  );
}
