/**
 * Тесты чистого ядра экрана открытой заметки (E3-S6, AC2, AC3, AC5).
 *
 * Ядро тотальное, поэтому проверяется на всех комбинациях входов: 4 состояния
 * сессии × 5 фаз загрузки × 4 состояния соединения × наличие документа ×
 * наличие заголовка. Рендера нет — только функция.
 */

import { describe, expect, it } from 'vitest';

import type { NoteSessionPhase, NoteSessionUnavailableReason } from '@/entities/note';
import type { SessionState } from '@/entities/session';
import type { RealtimeConnectionStatus } from '@/entities/note';
import { COPY } from '@/shared/config';

import { PROTOCOL_LIMITS } from '../../../../protocol/limits';

import {
  CHECKLIST_COLLISION_TEXTS,
  NOTE_CONNECTION_LABELS,
  NOTE_CONNECTION_TEST_IDS,
  NOTE_VIEW_MIN_SKELETONS,
  describeChecklistCollision,
  describeDocumentLimit,
  describeUnavailableReason,
  formatByteCount,
  resolveNoteView,
  type NoteEditViewInput,
  type NoteViewInput,
} from '../noteViewState';

const SESSION_STATES: readonly SessionState[] = [
  'AUTHENTICATED',
  'DEGRADED',
  'REJECTED',
  'LOGGED_OUT',
];

const PHASES: readonly NoteSessionPhase[] = ['idle', 'loading', 'ready', 'error', 'unavailable'];

const CONNECTIONS: readonly RealtimeConnectionStatus[] = [
  'connected',
  'reconnecting',
  'offline',
  'read-only',
];

const REASONS: readonly NoteSessionUnavailableReason[] = [
  'NOT_FOUND',
  'CONFLICT',
  'SCHEMA_UNSUPPORTED',
  'DOCUMENT_SCHEMA_INVALID',
  'TYPE_MISMATCH',
  'GENERATION_MISMATCH',
  'CONTENT_TOO_LARGE',
  'INVALID_CONTENT_BODY',
  'EVICTED',
  'NOTE_DELETED',
];

/** Причины read-only по схеме (E4-S4): словарь причин и «объяснять нечего». */
const READ_ONLY_REASONS: readonly (NoteViewInput['readOnlyReason'])[] = [
  null,
  'SCHEMA_UNSUPPORTED',
  'NOTE_TYPE_UNSUPPORTED',
];

function input(overrides: Partial<NoteViewInput> = {}): NoteViewInput {
  return {
    restoring: false,
    sessionState: 'AUTHENTICATED',
    phase: 'ready',
    hasDocument: true,
    hasTitle: true,
    connection: 'connected',
    unavailableReason: null,
    error: null,
    documentLimit: null,
    editable: false,
    readOnlyReason: null,
    // По умолчанию — `TEXT`-заметка: режим чек-листа проверяется отдельной
    // группой ниже (E9-S2, AC1). Поля обязательны с E9-S2, потому что вид
    // `checklist` выбирается по типу заметки, а не по догадке страницы.
    noteType: 'TEXT',
    checklistReadOnlyReason: null,
    // E10-S4: код коллизии входящего апдейта — обязательный вход вида чек-листа.
    // По умолчанию коллизии нет; новые ожидания живут в отдельной группе ниже.
    checklistCollisionCode: null,
    hasBlocks: true,
    ...overrides,
  };
}

describe('resolveNoteView: все комбинации', () => {
  it('для каждой комбинации даёт согласованное решение', () => {
    for (const sessionState of SESSION_STATES) {
      for (const phase of PHASES) {
        for (const connection of CONNECTIONS) {
          for (const hasDocument of [true, false]) {
            for (const hasTitle of [true, false]) {
              for (const readOnlyReason of READ_ONLY_REASONS) {
                const view = resolveNoteView(
                  input({
                    sessionState,
                    phase,
                    connection,
                    hasDocument,
                    hasTitle,
                    editable: readOnlyReason === null,
                    readOnlyReason,
                  }),
                );

                // Индикатор всегда определён и соответствует состоянию (AC5).
                expect(view.connectionLabel).toBe(NOTE_CONNECTION_LABELS[connection]);
                expect(view.connectionTestID).toBe(NOTE_CONNECTION_TEST_IDS[connection]);

                // Неизвестных экранов не бывает.
                expect(['sign-in', 'loading', 'content', 'checklist', 'error', 'unavailable']).toContain(
                  view.kind,
                );

                if (sessionState === 'REJECTED' || sessionState === 'LOGGED_OUT') {
                  expect(view.kind).toBe('sign-in');
                }

                if (view.kind === 'unavailable') {
                  expect(view.canRetry).toBe(false);
                  expect(view.unavailableText).not.toBeNull();
                }

                if (view.kind === 'error') {
                  expect(view.canRetry).toBe(true);
                  expect(view.errorText).not.toBeNull();
                }

                if (view.kind === 'content') {
                  // Заголовок показывается только непустой (AC3).
                  expect(view.showTitle).toBe(hasTitle);
                  expect(view.skeletonCount).toBe(0);
                  expect(view.canRetry).toBe(false);
                  // Полоска read-only — только для чужой схемы (E4-S4, AC1).
                  expect(view.readOnlyText).toBe(
                    readOnlyReason === 'SCHEMA_UNSUPPORTED'
                      ? describeUnavailableReason('SCHEMA_UNSUPPORTED')
                      : null,
                  );
                }

                if (view.kind === 'loading') {
                  expect(view.skeletonCount).toBeGreaterThanOrEqual(NOTE_VIEW_MIN_SKELETONS);
                }
              }
            }
          }
        }
      }
    }
  });

  it('идёт от restoring: скелетоны раньше решения о сессии', () => {
    for (const sessionState of SESSION_STATES) {
      const view = resolveNoteView(input({ restoring: true, sessionState }));

      expect(view.kind).toBe('loading');
      expect(view.skeletonCount).toBe(NOTE_VIEW_MIN_SKELETONS);
      expect(view.canRetry).toBe(false);
      expect(view.showTitle).toBe(false);
    }
  });

  it('тело без заголовка — контент, а не пустая страница (AC3)', () => {
    const view = resolveNoteView(input({ hasTitle: false, hasDocument: true }));

    expect(view.kind).toBe('content');
    expect(view.showTitle).toBe(false);
  });

  it('DEGRADED с локальным контентом показывает контент и не уводит на вход', () => {
    const view = resolveNoteView(
      input({ sessionState: 'DEGRADED', connection: 'offline', hasDocument: true }),
    );

    expect(view.kind).toBe('content');
    expect(view.connectionTestID).toBe('note-connection-offline');
  });

  it('фаза ready без документа ещё не контент: скелетоны', () => {
    const view = resolveNoteView(input({ hasDocument: false }));

    expect(view.kind).toBe('loading');
    expect(view.skeletonCount).toBeGreaterThanOrEqual(NOTE_VIEW_MIN_SKELETONS);
  });
});

describe('resolveNoteView: пустое тело в правке (E4-S3, AC5; UX-DR5)', () => {
  it('в правке надписи «Заметка пуста» нет — там пустой параграф с курсором', () => {
    const view = resolveNoteView(
      input({
        hasTitle: false,
        hasBlocks: false,
        editable: true,
        // E11-S2: редактор монтируется по режиму `editing` с grant, а не по
        // старому `editable`; `interactive` — готовое решение модели права.
        edit: {
          action: null,
          pendingText: null,
          busyText: null,
          raceLostText: null,
          refusalText: null,
          interactive: true,
        },
      }),
    );

    // Вид не меняется: заголовка нет, тело пустое, но экран — контент.
    expect(view.kind).toBe('content');
    expect(view.showEmptyNote).toBe(false);
    // Полоска предела и повтор к пустому состоянию отношения не имеют.
    expect(view.canRetry).toBe(false);
    expect(view.documentLimitText).toBeNull();
  });

  it('в нативном read-only пустая заметка по-прежнему объясняется надписью (UX-DR4)', () => {
    const view = resolveNoteView(input({ hasTitle: false, hasBlocks: false, editable: false }));

    expect(view.kind).toBe('content');
    expect(view.showEmptyNote).toBe(true);
  });

  it('заголовок или непустое тело надпись не показывают ни в правке, ни в чтении', () => {
    for (const editable of [true, false]) {
      expect(resolveNoteView(input({ editable, hasBlocks: true })).showEmptyNote).toBe(false);
      expect(
        resolveNoteView(input({ editable, hasTitle: true, hasBlocks: false })).showEmptyNote,
      ).toBe(false);
    }
  });

  it('надпись живёт только у вида content: у loading/error/unavailable её нет', () => {
    for (const phase of PHASES) {
      const view = resolveNoteView(input({ phase, hasTitle: false, hasBlocks: false }));

      if (view.kind !== 'content') expect(view.showEmptyNote).toBe(false);
    }
  });
});

describe('resolveNoteView: приоритет состояний (AC2)', () => {
  it('unavailable сильнее error и наличия документа', () => {
    const view = resolveNoteView(
      input({
        phase: 'unavailable',
        hasDocument: true,
        unavailableReason: 'EVICTED',
        error: 'старая ошибка',
      }),
    );

    expect(view.kind).toBe('unavailable');
    expect(view.unavailableText).toBe(describeUnavailableReason('EVICTED'));
    expect(view.errorText).toBeNull();
  });

  it('error с повтором при пустом сообщении не оставляет пустую строку', () => {
    for (const error of [null, '', '   ']) {
      const view = resolveNoteView(input({ phase: 'error', error, hasDocument: false }));

      expect(view.kind).toBe('error');
      expect(view.canRetry).toBe(true);
      expect((view.errorText ?? '').trim().length).toBeGreaterThan(0);
    }
  });

  it('у каждого терминального состояния своя подпись причины', () => {
    const texts = REASONS.map((reason) => {
      const view = resolveNoteView(
        input({ phase: 'unavailable', hasDocument: false, unavailableReason: reason }),
      );

      expect(view.unavailableText).toBe(describeUnavailableReason(reason));
      expect((view.unavailableText ?? '').trim().length).toBeGreaterThan(0);

      return view.unavailableText;
    });

    // Подписи различимы: одно и то же слово на все причины скрыло бы причину.
    expect(new Set(texts).size).toBe(REASONS.length);
  });
});

/**
 * Два экрана отказа (E3H-S2, AC3–AC5).
 *
 * Функция не ходит в сеть: сюда приходит уже решённая фаза сессии. `unavailable`
 * не сливается с `error`, повтор есть только у `error`, документ не перекрывает
 * недоступность, `EVICTED` в `DEGRADED` не становится ошибкой с кнопкой.
 */
describe('resolveNoteView: два отказа открытой заметки (E3H-S2)', () => {
  it('успешный документ — контент, повтора нет', () => {
    const view = resolveNoteView(
      input({ sessionState: 'AUTHENTICATED', phase: 'ready', hasDocument: true }),
    );

    expect(view.kind).toBe('content');
    expect(view.canRetry).toBe(false);
  });

  it('unavailable сильнее документа и не несёт повтор, в том числе для EVICTED', () => {
    for (const sessionState of ['AUTHENTICATED', 'DEGRADED'] as const) {
      for (const reason of REASONS) {
        const view = resolveNoteView(
          input({
            sessionState,
            phase: 'unavailable',
            unavailableReason: reason,
            hasDocument: true,
            error: 'старая ошибка',
          }),
        );

        expect(view.kind).toBe('unavailable');
        expect(view.canRetry).toBe(false);
        expect(view.errorText).toBeNull();
        expect(view.unavailableText).toBe(describeUnavailableReason(reason));
      }
    }
  });

  it('EVICTED в DEGRADED — unavailable, не error', () => {
    const view = resolveNoteView(
      input({
        sessionState: 'DEGRADED',
        phase: 'unavailable',
        unavailableReason: 'EVICTED',
        hasDocument: false,
        connection: 'offline',
        error: null,
      }),
    );

    expect(view.kind).toBe('unavailable');
    expect(view.kind).not.toBe('error');
    expect(view.canRetry).toBe(false);
  });

  it('сеть без снимка и без EVICTED — error с повтором, не unavailable', () => {
    const view = resolveNoteView(
      input({
        sessionState: 'DEGRADED',
        phase: 'error',
        hasDocument: false,
        unavailableReason: null,
        connection: 'offline',
        error: 'Network request failed',
      }),
    );

    expect(view.kind).toBe('error');
    expect(view.canRetry).toBe(true);
    expect(view.errorText).toBe('Network request failed');
    expect(view.unavailableText).toBeNull();
  });

  it('нет проекции — error с повтором, не unavailable', () => {
    const view = resolveNoteView(
      input({
        phase: 'error',
        hasDocument: false,
        unavailableReason: null,
        error: 'Заметка не найдена в локальной базе',
      }),
    );

    expect(view.kind).toBe('error');
    expect(view.canRetry).toBe(true);
    expect(view.unavailableText).toBeNull();
  });

  it('терминальная причина в AUTHENTICATED — unavailable без повтора', () => {
    for (const reason of REASONS) {
      if (reason === 'EVICTED') continue;

      const view = resolveNoteView(
        input({
          sessionState: 'AUTHENTICATED',
          phase: 'unavailable',
          unavailableReason: reason,
          hasDocument: false,
        }),
      );

      expect(view.kind).toBe('unavailable');
      expect(view.canRetry).toBe(false);
    }
  });
});

describe('resolveNoteView: подписи и testID (AC5)', () => {
  it('ровно четыре различимых состояния соединения', () => {
    expect(Object.keys(NOTE_CONNECTION_LABELS)).toHaveLength(4);
    expect(Object.keys(NOTE_CONNECTION_TEST_IDS)).toHaveLength(4);

    expect(NOTE_CONNECTION_LABELS).toEqual({
      connected: COPY.noteView.connection.connected,
      reconnecting: COPY.noteView.connection.reconnecting,
      offline: COPY.noteView.connection.offline,
      'read-only': COPY.noteView.connection.readOnly,
    });
    expect(NOTE_CONNECTION_TEST_IDS).toEqual({
      connected: 'note-connection-connected',
      reconnecting: 'note-connection-reconnecting',
      offline: 'note-connection-offline',
      'read-only': 'note-connection-read-only',
    });
    expect(new Set(Object.values(NOTE_CONNECTION_TEST_IDS)).size).toBe(4);
  });

  it('неизвестное значение соединения трактуется как offline, а не «Подключено»', () => {
    const view = resolveNoteView(
      input({ connection: 'broken' as unknown as RealtimeConnectionStatus }),
    );

    expect(view.connectionTestID).toBe('note-connection-offline');
    expect(view.connectionLabel).toBe(NOTE_CONNECTION_LABELS.offline);
  });

  it('неизвестное состояние сессии требует входа (AD-38)', () => {
    const view = resolveNoteView(
      input({ sessionState: 'UNKNOWN' as unknown as SessionState }),
    );

    expect(view.kind).toBe('sign-in');
  });
});

/**
 * Предел документа (E3H-S3, AC2).
 *
 * Число на экране — ровно `PROTOCOL_LIMITS.maxEncodedDocumentBytes`: спека
 * запрещает второй литерал, поэтому ожидание строится из константы, а не из
 * строки «524288».
 */
describe('resolveNoteView: предел документа (E3H-S3, AC2)', () => {
  const limit = { reason: 'DOCUMENT_TOO_LARGE', limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes } as const;

  it('вид остаётся content: причина — текст внутри, а не другой экран', () => {
    const view = resolveNoteView(input({ documentLimit: limit }));

    expect(view.kind).toBe('content');
    expect(view.canRetry).toBe(false);
    expect(view.unavailableText).toBeNull();
    expect(view.errorText).toBeNull();
    expect(view.documentLimitText).toBe(describeDocumentLimit(limit));
  });

  it('число на экране — предел из контракта, а не второй литерал', () => {
    const view = resolveNoteView(input({ documentLimit: limit }));

    expect(view.documentLimitText).toContain(formatByteCount(PROTOCOL_LIMITS.maxEncodedDocumentBytes));
    expect(view.documentLimitText).toContain('byte');
    // КиБ — производное от того же числа, а не отдельная константа.
    expect(view.documentLimitText).toContain(
      `${String(Math.round(PROTOCOL_LIMITS.maxEncodedDocumentBytes / 1024))} KiB`,
    );
    expect(view.documentLimitText).toContain('Edit not applied');
  });

  it('пустое форматирование разрядов: 524288 → «524 288»', () => {
    expect(formatByteCount(PROTOCOL_LIMITS.maxEncodedDocumentBytes)).toBe('524\u00A0288');
  });

  it('без отказа текста нет', () => {
    expect(resolveNoteView(input()).documentLimitText).toBeNull();
  });

  it('unavailable и error причину предела не несут', () => {
    for (const phase of ['unavailable', 'error', 'loading', 'idle'] as const) {
      const view = resolveNoteView(
        input({ phase, documentLimit: limit, unavailableReason: 'NOT_FOUND', error: 'сеть' }),
      );

      expect(view.documentLimitText).toBeNull();
    }
  });

  it('причина не подменяет заголовок и тело', () => {
    const withLimit = resolveNoteView(input({ documentLimit: limit, hasTitle: true }));
    const withoutLimit = resolveNoteView(input({ hasTitle: true }));

    expect(withLimit.kind).toBe(withoutLimit.kind);
    expect(withLimit.showTitle).toBe(withoutLimit.showTitle);
    expect(withLimit.skeletonCount).toBe(withoutLimit.skeletonCount);
  });
});

/**
 * Read-only по схеме (E4-S4, AC1; UX-DR3).
 *
 * Полоска — тот же паттерн внутри контента, что у предела документа: вид не
 * меняется, кнопки повтора нет, текст — ровно словарная строка
 * `SCHEMA_UNSUPPORTED`. Второго текста и второго экрана не заводится, поэтому
 * ожидание строится из словаря, а не из литерала в тесте.
 */
describe('resolveNoteView: read-only по схеме (E4-S4, AC1; UX-DR3)', () => {
  it('вид остаётся content, повтора нет, другие тексты пусты', () => {
    const view = resolveNoteView(input({ readOnlyReason: 'SCHEMA_UNSUPPORTED' }));

    expect(view.kind).toBe('content');
    expect(view.canRetry).toBe(false);
    expect(view.unavailableText).toBeNull();
    expect(view.errorText).toBeNull();
    expect(view.documentLimitText).toBeNull();
    expect(view.readOnlyText).toBe(describeUnavailableReason('SCHEMA_UNSUPPORTED'));
  });

  it('текст берётся из существующего словаря причин, а не пишется заново', () => {
    const view = resolveNoteView(input({ readOnlyReason: 'SCHEMA_UNSUPPORTED' }));

    expect(view.readOnlyText).toBe(COPY.noteView.unavailable.schemaUnsupported);
    // Тот же словарь, что и у `unavailable`: второй текст не появился.
    expect(describeUnavailableReason('SCHEMA_UNSUPPORTED')).toBe(view.readOnlyText);
  });

  it('чек-лист и доступная правка полоски не получают (UX-DR4)', () => {
    expect(resolveNoteView(input({ readOnlyReason: 'NOTE_TYPE_UNSUPPORTED' })).readOnlyText).toBeNull();
    expect(resolveNoteView(input({ editable: true })).readOnlyText).toBeNull();
  });

  it('полоска не подменяет заголовок, тело и решение о пустом документе', () => {
    const readOnly = resolveNoteView(
      input({ readOnlyReason: 'SCHEMA_UNSUPPORTED', hasTitle: true, hasBlocks: true }),
    );
    const editable = resolveNoteView(input({ editable: true, hasTitle: true, hasBlocks: true }));

    expect(readOnly.kind).toBe(editable.kind);
    expect(readOnly.showTitle).toBe(editable.showTitle);
    expect(readOnly.skeletonCount).toBe(editable.skeletonCount);
    expect(readOnly.showEmptyNote).toBe(editable.showEmptyNote);
  });

  it('у loading/error/unavailable полоски read-only нет', () => {
    for (const phase of ['idle', 'loading', 'error', 'unavailable'] as const) {
      const view = resolveNoteView(
        input({
          phase,
          readOnlyReason: 'SCHEMA_UNSUPPORTED',
          unavailableReason: 'NOT_FOUND',
          error: 'сеть',
        }),
      );

      expect(view.readOnlyText).toBeNull();
    }
  });
});

/**
 * Режим чек-листа (E9-S2, AC1, AC5).
 *
 * Чек-лист — свой вид, а не «read-only `TEXT`»: у него строки пунктов и своё пустое
 * состояние, а полоски предела и read-only — те же самые, из того же словаря
 * причин. Ожидания строятся из словаря, а не из литералов: второй текст не
 * заводится.
 */
describe('resolveNoteView: чек-лист (E9-S2, AC1, AC5)', () => {
  it('документ чек-листа даёт вид checklist, а не content', () => {
    const view = resolveNoteView(
      input({ noteType: 'CHECKLIST', editable: false, hasBlocks: false }),
    );

    expect(view.kind).toBe('checklist');
    expect(view.canRetry).toBe(false);
    // У чек-листа своё пустое состояние «Пунктов пока нет»: текст «Заметка
    // пуста» — про тело, которого у чек-листа нет.
    expect(view.showEmptyNote).toBe(false);
  });

  it('заголовок показывается по тому же правилу: пустой скрывается', () => {
    expect(resolveNoteView(input({ noteType: 'CHECKLIST', hasTitle: true })).showTitle).toBe(true);
    expect(resolveNoteView(input({ noteType: 'CHECKLIST', hasTitle: false })).showTitle).toBe(false);
  });

  it('неизвестная схема даёт ту же полоску read-only, что у TEXT', () => {
    const view = resolveNoteView(
      input({ noteType: 'CHECKLIST', checklistReadOnlyReason: 'SCHEMA_UNSUPPORTED' }),
    );

    expect(view.kind).toBe('checklist');
    expect(view.readOnlyText).toBe(describeUnavailableReason('SCHEMA_UNSUPPORTED'));
    // Тот же словарь: второго текста нет.
    expect(view.readOnlyText).toBe(
      resolveNoteView(input({ readOnlyReason: 'SCHEMA_UNSUPPORTED' })).readOnlyText,
    );
  });

  it('известная схема полоски не даёт, а предел — та же полоска', () => {
    const limit = { reason: 'DOCUMENT_TOO_LARGE' as const, limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes };
    const view = resolveNoteView(input({ noteType: 'CHECKLIST', documentLimit: limit }));

    expect(view.readOnlyText).toBeNull();
    expect(view.documentLimitText).toBe(describeDocumentLimit(limit));
    expect(view.documentLimitText).toBe(resolveNoteView(input({ documentLimit: limit })).documentLimitText);
  });

  it('TEXT-заметка режим чек-листа не получает', () => {
    for (const noteType of ['TEXT', 'UNKNOWN']) {
      expect(resolveNoteView(input({ noteType })).kind).toBe('content');
    }
  });

  it('чек-лист без открытого документа остаётся загрузкой', () => {
    const view = resolveNoteView(input({ noteType: 'CHECKLIST', hasDocument: false }));

    expect(view.kind).toBe('loading');
    expect(view.skeletonCount).toBeGreaterThanOrEqual(NOTE_VIEW_MIN_SKELETONS);
  });
});

/*
 * Коллизия входящего апдейта (E10-S4, AC4; AD-38, AD-43). Вид остаётся
 * `checklist`: это не второй экран и не поломка схемы, а приостановленная
 * совместная правка. Текст причины даёт словарь модели экрана, поэтому ожидания
 * строятся из словаря, а не из литералов.
 */
describe('resolveNoteView: коллизия входящего апдейта (E10-S4, AC4)', () => {
  it('чек-лист получает причину из словаря, вид и полоса read-only не подменяются', () => {
    const view = resolveNoteView(
      input({
        noteType: 'CHECKLIST',
        hasBlocks: false,
        checklistCollisionCode: 'CHECKLIST_DUPLICATE_ITEM_ID',
      }),
    );

    expect(view.kind).toBe('checklist');
    expect(view.checklistCollisionText).toBe(
      describeChecklistCollision('CHECKLIST_DUPLICATE_ITEM_ID'),
    );
    // Один точный код и общий fallback: второй текст не заводится.
    expect(view.checklistCollisionText).toBe(CHECKLIST_COLLISION_TEXTS.duplicate);
    // Коллизия — не read-only по схеме: у неё своя полоса и свой `testID`.
    expect(view.readOnlyText).toBeNull();
    expect(view.documentLimitText).toBeNull();
    expect(view.showEmptyNote).toBe(false);
    expect(view.canRetry).toBe(false);
  });

  it('прочие коды коллизии дают общий текст, а не пустую строку', () => {
    const view = resolveNoteView(
      input({
        noteType: 'CHECKLIST',
        checklistCollisionCode: 'CHECKLIST_UNSUPPORTED_TEXT',
      }),
    );

    expect(view.checklistCollisionText).toBe(CHECKLIST_COLLISION_TEXTS.fallback);
    expect((view.checklistCollisionText ?? '').trim().length).toBeGreaterThan(0);
  });

  it('без кода причины нет, и `TEXT`-заметка её не показывает', () => {
    expect(resolveNoteView(input({ noteType: 'CHECKLIST' })).checklistCollisionText).toBeNull();

    const text = resolveNoteView(
      input({ noteType: 'TEXT', checklistCollisionCode: 'CHECKLIST_DUPLICATE_ITEM_ID' }),
    );

    expect(text.kind).toBe('content');
    expect(text.checklistCollisionText).toBeNull();
  });
});

describe('resolveNoteView: режим просмотра/редактирования 2.0.0 (E11-S2)', () => {
  function presentation(
    overrides: Partial<NoteEditViewInput> = {},
  ): NoteEditViewInput {
    return {
      action: null,
      pendingText: null,
      busyText: null,
      raceLostText: null,
      refusalText: null,
      interactive: false,
      ...overrides,
    };
  }

  it('by default renders a view without editor or checklist controls', () => {
    const text = resolveNoteView(input());
    expect(text.kind).toBe('content');
    expect(text.showEditor).toBe(false);
    expect(text.showChecklistControls).toBe(false);

    const checklist = resolveNoteView(input({ noteType: 'CHECKLIST' }));
    expect(checklist.kind).toBe('checklist');
    expect(checklist.showEditor).toBe(false);
    expect(checklist.showChecklistControls).toBe(false);
  });

  it('carries the honest save status from the edit presentation (E11-S4)', () => {
    const view = resolveNoteView(
      input({
        edit: presentation({
          interactive: true,
          saveStatus: {
            text: 'Saving…',
            testId: 'note-view-save-saving',
            tone: 'muted',
          },
        }),
      }),
    );

    expect(view.editSaveStatus).toEqual({
      text: 'Saving…',
      testId: 'note-view-save-saving',
      tone: 'muted',
    });
    expect(resolveNoteView(input()).editSaveStatus).toBeNull();
  });

  it('mounts the TEXT editor only with an interactive editing presentation', () => {
    const view = resolveNoteView(
      input({ edit: presentation({ interactive: true }) }),
    );

    expect(view.showEditor).toBe(true);
    expect(view.showChecklistControls).toBe(false);
    // В правке пустое тело — пустой параграф, а не надпись.
    expect(
      resolveNoteView(
        input({ hasTitle: false, hasBlocks: false, edit: presentation({ interactive: true }) }),
      ).showEmptyNote,
    ).toBe(false);
  });

  it('returns checklist controls only in interactive mode', () => {
    const editing = resolveNoteView(
      input({ noteType: 'CHECKLIST', edit: presentation({ interactive: true }) }),
    );
    expect(editing.showChecklistControls).toBe(true);
    expect(editing.showEditor).toBe(false);
  });

  it('propagates action, pending, busy, race-lost and typed refusal texts', () => {
    const view = resolveNoteView(
      input({
        edit: presentation({
          action: {
            kind: 'edit',
            copyKey: 'noteView.edit',
            testId: 'note-view-edit',
            enabled: false,
            disabledReason: { copyKey: 'noteView.busyBy', who: 'u2' },
            a11yKey: 'noteView.editUnavailableA11y',
          },
          pendingText: COPY.noteView.requestingEdit,
          busyText: COPY.noteView.busyBy('u2'),
          raceLostText: COPY.noteView.raceLost,
          refusalText: COPY.errors.actionFailedWithCode('UPGRADE_REQUIRED'),
        }),
      }),
    );

    expect(view.editAction?.testId).toBe('note-view-edit');
    expect(view.editPendingText).toBe(COPY.noteView.requestingEdit);
    expect(view.editBusyText).toBe(COPY.noteView.busyBy('u2'));
    expect(view.editRaceLostText).toBe(COPY.noteView.raceLost);
    expect(view.editRefusalText).toContain('UPGRADE_REQUIRED');
  });

  it('keeps loading/error/unavailable and technical read-only free of a mode action', () => {
    const action = {
      kind: 'edit' as const,
      copyKey: 'noteView.edit' as const,
      testId: 'note-view-edit' as const,
      enabled: true,
      disabledReason: null,
      a11yKey: null,
    };

    for (const phase of ['loading', 'error', 'unavailable'] as const) {
      const view = resolveNoteView(
        input({ phase, edit: presentation({ action, interactive: true }) }),
      );
      expect(view.editAction).toBeNull();
      expect(view.showEditor).toBe(false);
      expect(view.showChecklistControls).toBe(false);
    }

    const readOnly = resolveNoteView(
      input({
        readOnlyReason: 'SCHEMA_UNSUPPORTED',
        edit: presentation({ action: null, interactive: false }),
      }),
    );
    expect(readOnly.kind).toBe('content');
    expect(readOnly.editAction).toBeNull();
    expect(readOnly.showEditor).toBe(false);
    expect(readOnly.readOnlyText).toBe(describeUnavailableReason('SCHEMA_UNSUPPORTED'));
  });

  it('carries the offline-draft warning and copy notices with Open copy (E11-S7)', () => {
    const draft = resolveNoteView(
      input({
        edit: presentation({
          offlineDraftText: COPY.noteView.offlineDraft,
          saveStatus: { text: COPY.noteView.save.draft, testId: 'note-view-save-draft', tone: 'muted' },
          interactive: true,
        }),
      }),
    );
    expect(draft.offlineDraftText).toBe(COPY.noteView.offlineDraft);
    expect(draft.editSaveStatus?.testId).toBe('note-view-save-draft');
    expect(draft.showEditor).toBe(true);

    const leaseCopy = resolveNoteView(
      input({
        edit: presentation({
          leaseLostText: COPY.noteView.leaseLost,
          openCopy: { label: COPY.noteView.openCopy, testId: 'note-view-open-copy' },
        }),
      }),
    );
    expect(leaseCopy.leaseLostText).toBe(COPY.noteView.leaseLost);
    expect(leaseCopy.versionConflictText).toBeNull();
    expect(leaseCopy.openCopy).toEqual({
      label: COPY.noteView.openCopy,
      testId: 'note-view-open-copy',
    });
    expect(leaseCopy.showEditor).toBe(false);

    const conflictCopy = resolveNoteView(
      input({
        edit: presentation({
          versionConflictText: COPY.noteView.versionConflict,
          openCopy: { label: COPY.noteView.openCopy, testId: 'note-view-open-copy' },
        }),
      }),
    );
    expect(conflictCopy.versionConflictText).toBe(COPY.noteView.versionConflict);
    expect(conflictCopy.leaseLostText).toBeNull();
    expect(conflictCopy.openCopy?.testId).toBe('note-view-open-copy');
  });
});
