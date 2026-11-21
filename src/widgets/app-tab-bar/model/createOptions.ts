/**
 * Решение «что предложить создать» для нижнего бара (E8-S7, AC1, AC5; AD-50).
 *
 * Зачем отдельная модель. Меню создания собиралось прямо в разметке хоста:
 * какие пункты доступны и почему — нельзя было проверить без рендера, а
 * рендерера в закреплённом стеке нет. Здесь только вход и выход: «куда
 * создавать» и «можно ли создавать» входят, готовые пункты выходят. Бар передаёт
 * данные, а не решает.
 *
 * Почему пустой список — и есть невидимая кнопка. «+» — обещание действия: без
 * папки создавать некуда, а на корзине и в удаляемой папке создание отменено
 * моделью (`resolveCreateFolderAvailability`). Отдельного признака видимости нет:
 * он дублировал бы `items.length > 0` и допускал бы состояние «кнопка есть, а
 * пунктов нет» — то есть мёртвую кнопку.
 *
 * Чего здесь нет: React, маршрутов и справочника папок. Модуль не знает, откуда
 * взялись `folderId` и `canCreate`, поэтому проверяется в тестах без рендера.
 */

import { COPY } from '@/shared/config';
import type { IconName } from '@/shared/ui';

/**
 * Ключи пунктов меню создания.
 *
 * Один список — и тип ключа, и проверка во время выполнения: третий пункт,
 * добавленный в модель, обязан появиться здесь и получить обработчик в хосте,
 * иначе он скомпилируется, отрисуется и молча ничего не сделает.
 */
export const CREATE_OPTION_KEYS = ['note', 'checklist'] as const;

/** Ключ пункта меню создания: то, что бар отдаёт в `onCreate`. */
export type CreateOptionKey = (typeof CREATE_OPTION_KEYS)[number];

/**
 * Пункт меню создания.
 *
 * Структурно совпадает с `AppTabBarItem` виджета, но объявлен здесь: модели
 * нельзя зависеть от разметки, а совместимость проверяет `tsc` на вызове бара.
 */
export interface CreateOption {
  /** Ключ выбора; по нему бар сообщает `onCreate`, что именно выбрано. */
  readonly key: CreateOptionKey;
  /** Подпись пункта. */
  readonly label: string;
  /** Уточнение под подписью: «Текст», «скоро». */
  readonly hint?: string;
  /** Иконка пункта из `shared/ui`. */
  readonly icon: IconName;
  /** Пункт недоступен: выбран, но ничего не произойдёт. */
  readonly disabled: boolean;
}

/** Пункты меню создания; пустой список — создавать некуда. */
export type CreateOptions = readonly CreateOption[];

/** Вход модели: куда создавать и разрешено ли создание (AC4, AC5). */
export interface ResolveCreateOptionsInput {
  /** Папка создания из `resolveCreateFolderAvailability`; `null` — создавать некуда. */
  readonly folderId: string | null;
  /** Можно ли создавать в этой папке по справочнику и маршруту. */
  readonly canCreate: boolean;
}

/**
 * Пункты меню создания (AC1, AC5).
 *
 * Правило одно: создавать можно только когда есть куда и когда модель это
 * разрешила. Второй вид заметки (`CHECKLIST`) остаётся в меню недоступным
 * пунктом: он объявлен контрактом, но не поддержан сборкой, и «скоро» честнее
 * исчезнувшего пункта (AD-38).
 */
export function resolveCreateOptions(input: ResolveCreateOptionsInput): CreateOptions {
  if (input.folderId === null || !input.canCreate) {
    return [];
  }

  return [
    {
      key: 'note',
      label: COPY.notes.newNote,
      hint: COPY.notes.textHint,
      icon: 'document-text-outline',
      disabled: false,
    },
    {
      key: 'checklist',
      label: COPY.notes.checklistHint,
      hint: COPY.notes.soon,
      icon: 'checkbox-outline',
      disabled: true,
    },
  ];
}

/**
 * Рисовать ли «+» (AC5).
 *
 * Производное от пунктов, а не поле ответа: кнопка без пунктов была бы мёртвой,
 * поэтому «видима» и «есть что выбрать» — одно состояние.
 */
export function showsCreateButton(options: CreateOptions): boolean {
  return options.length > 0;
}
