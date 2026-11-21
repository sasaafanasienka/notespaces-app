import { describe, expect, it } from 'vitest';

import { readFileSync } from 'node:fs';

/**
 * Страж зависимостей эффектов (E2-S3, AC6; дефект E2-S5).
 *
 * Зачем проверять **текст**. В сборке включён React Compiler
 * (`app.json` → `experiments.reactCompiler`: true). Ключи `useMemo` он выводит
 * из потока данных и рукописный массив зависимостей игнорирует: версия проекции
 * и поколение сессии в значение не входят, поэтому компилятор их выкидывал.
 * Эффект чтения с зависимостями `[controller]` после этого не перезапускался
 * вовсе — вход на пустой базе оставлял список пустым до перезапуска приложения
 * (проверено на устройстве: движок применял 25 строк, список читал 0).
 *
 * Массив зависимостей эффекта компилятор сохраняет как написан, и именно на нём
 * держится перечитывание. Тест бьёт по этой связи: если кто-то вернёт
 * `revision`/`enabled`/`sessionEpoch` в ключи `useMemo` или уберёт из эффекта,
 * проверка упадёт раньше, чем дефект дойдёт до устройства.
 *
 * Скомпилированный вывод проверяется отдельно (`babel-preset-expo` с
 * `supportsReactCompiler`), здесь — источник: он должен оставаться в форме, из
 * которой компилятор строит правильные зависимости.
 */

const LIST_HOOK = new URL('../useNotesList.ts', import.meta.url);
const WORKSPACE_HOOK = new URL('../../../workspace/model/usePersonalWorkspace.ts', import.meta.url);

function readSource(url: URL): string {
  return readFileSync(url, 'utf8');
}

/**
 * Зависимости эффекта, внутри которого встречается `marker`.
 *
 * Ищется ровно один эффект: `marker` — уникальный вызов внутри одного
 * `useEffect`, поэтому «первый `}, [` после него» и есть его массив.
 */
function effectDepsAfter(source: string, marker: string): readonly string[] {
  const markerIndex = source.indexOf(marker);
  expect(markerIndex, `не найден вызов «${marker}»`).toBeGreaterThanOrEqual(0);

  const open = source.indexOf('}, [', markerIndex);
  expect(open, `у эффекта после «${marker}» нет массива зависимостей`).toBeGreaterThanOrEqual(0);

  const close = source.indexOf(']', open);
  expect(close).toBeGreaterThan(open);

  return source
    .slice(open + '}, ['.length, close)
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

describe('зависимости триггеров не теряются под React Compiler (AC6)', () => {
  it('перечитывание списка висит на версии проекции', () => {
    const deps = effectDepsAfter(readSource(LIST_HOOK), 'controller.reload()');

    expect(deps).toContain('revision');
    // Контроллер живёт дольше версии: `dispose` на рост версии отписал бы список.
    expect(deps).toContain('controller');
  });

  it('обновление проекции висит на состоянии сессии и поколении', () => {
    const deps = effectDepsAfter(readSource(WORKSPACE_HOOK), 'refresher.refresh({ enabled');

    expect(deps).toContain('enabled');
    expect(deps).toContain('sessionEpoch');
    expect(deps).toContain('refresher');
  });
});
