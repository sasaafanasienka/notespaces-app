/**
 * Меню создания в нижнем баре (AC1, AC5).
 *
 * Рендерера в закреплённом стеке нет, поэтому «какие пункты доступны и почему»
 * доказывается на входах и выходах чистой функции: матрица I/O из спеки
 * (`CREATE_OPTIONS`, `CREATE_OPTIONS_NONE`) проходит по этим тестам, а не по
 * обещанию разметки. Видимость кнопки — производное от пунктов, поэтому
 * отдельного состояния «кнопка есть, а пунктов нет» не существует.
 */

import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';

import {
  CREATE_OPTION_KEYS,
  resolveCreateOptions,
  showsCreateButton,
} from '../createOptions';

const FOLDER = '01J8E8PERS0000000000000001';

describe('CREATE_OPTIONS: папка задана', () => {
  it('пункт «Заметка» доступен: создание возможно', () => {
    const note = resolveCreateOptions({ folderId: FOLDER, canCreate: true }).find(
      (item) => item.key === 'note',
    );

    expect(note).toBeDefined();
    expect(note?.disabled).toBe(false);
    expect(note?.label).toBe(COPY.notes.newNote);
    expect(note?.icon).toBe('document-text-outline');
  });

  it('второй вид заметки остаётся в меню недоступным пунктом, а не исчезает', () => {
    const checklist = resolveCreateOptions({ folderId: FOLDER, canCreate: true }).find(
      (item) => item.key === 'checklist',
    );

    expect(checklist?.disabled).toBe(true);
    expect(checklist?.label).toBe(COPY.notes.checklistHint);
    expect(checklist?.hint).toBe(COPY.notes.soon);
  });

  it('пункт «Заметка» стоит первым: он единственный работает', () => {
    const items = resolveCreateOptions({ folderId: FOLDER, canCreate: true });

    expect(items[0]?.key).toBe('note');
    expect(items.filter((item) => !item.disabled)).toHaveLength(1);
  });
});

describe('CREATE_OPTIONS_NONE: папки нет', () => {
  it('пунктов нет, поэтому и кнопки нет', () => {
    const options = resolveCreateOptions({ folderId: null, canCreate: false });

    expect(options).toEqual([]);
    expect(showsCreateButton(options)).toBe(false);
  });

  it('даже «разрешённое» создание без папки не даёт ни пункта, ни кнопки', () => {
    // Разрешение без адреса — противоречивый вход; честный ответ — некуда создавать.
    const options = resolveCreateOptions({ folderId: null, canCreate: true });

    expect(options).toEqual([]);
    expect(showsCreateButton(options)).toBe(false);
  });
});

describe('создание отменено моделью', () => {
  it('папка недоступна или экран без создания — кнопки нет, а не мёртвая кнопка', () => {
    for (const input of [
      { folderId: FOLDER, canCreate: false },
      { folderId: '01J8E8G0NE0000000000000002', canCreate: false },
    ]) {
      const options = resolveCreateOptions(input);

      expect(options).toEqual([]);
      expect(showsCreateButton(options)).toBe(false);
    }
  });

  it('видимость — ровно «есть что выбрать»: второго источника нет', () => {
    const items = resolveCreateOptions({ folderId: FOLDER, canCreate: true });

    expect(showsCreateButton(items)).toBe(items.length > 0);
    expect(showsCreateButton([])).toBe(false);
  });

  it('решение зависит только от входа: повторный вызов даёт те же пункты', () => {
    const first = resolveCreateOptions({ folderId: FOLDER, canCreate: true });
    const second = resolveCreateOptions({ folderId: FOLDER, canCreate: true });

    expect(second).toEqual(first);
    // Пункты не шарятся между вызовами: меню одного экрана не меняет другое.
    expect(second).not.toBe(first);
  });

  it('папки в ответе нет: модель не решает, куда писать — это делает хост', () => {
    expect(JSON.stringify(resolveCreateOptions({ folderId: FOLDER, canCreate: true }))).not.toContain(
      FOLDER,
    );
  });
});

/*
 * Ключ пункта — объединение, а не `string`.
 *
 * Список ключей один: он даёт тип ключа и обязан совпадать с пунктами модели.
 * Третий пункт, добавленный без ключа в списке, не скомпилируется, а обработчик
 * в хосте объявлен по каждому ключу — молча ничего не делающего пункта нет.
 */
describe('ключи пунктов меню создания', () => {
  it('список ключей совпадает с пунктами модели и порядком меню', () => {
    expect(
      resolveCreateOptions({ folderId: FOLDER, canCreate: true }).map((item) => item.key),
    ).toEqual([...CREATE_OPTION_KEYS]);
  });

  it('ключи непустые и различимы: по ним бар сообщает выбор', () => {
    expect(CREATE_OPTION_KEYS).toEqual(['note', 'checklist']);
    expect(new Set(CREATE_OPTION_KEYS).size).toBe(CREATE_OPTION_KEYS.length);
  });
});
