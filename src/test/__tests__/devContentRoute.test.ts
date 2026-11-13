import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Страж служебного маршрута диагностики (E3H-S4, AC3, AC4; AD-45).
 *
 * Два свойства, которые нельзя проверить рендером (в закреплённом стеке его
 * нет), зато можно прочитать в исходниках и конфиге сборки:
 *
 * 1. маршрут включается **флагом сборки**, а не именем пакета: второй
 *    application id не заводится, и `package` в `app.json` на включение не
 *    влияет — иначе служебный экран оказался бы в каждом release;
 * 2. на маршруте живут только два числа хвоста: без `console`, без id открытой
 *    заметки рядом с числом и без подстановки другой заметки.
 *
 * Это статический страж, а не замена проверке на устройстве: числа и скрытие
 * маршрута без флага снимаются на release-сборке (AC5).
 */

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const APP_JSON_PATH = join(PROJECT_ROOT, 'app.json');
const DEV_CONTENT_PATH = join(PROJECT_ROOT, 'app', 'dev-content.tsx');

/** Единственный application id проекта. */
const APP_PACKAGE = 'com.sasaafanasienka.notespacesapp';

/** Поля конфигурации, которыми задаётся application id. */
const APPLICATION_ID_KEYS = ['package', 'bundleIdentifier'] as const;

function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

/** Все значения application id, объявленные где угодно в `app.json`. */
function collectApplicationIds(value: unknown, found: string[] = []): readonly string[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectApplicationIds(item, found);
    }

    return found;
  }

  if (typeof value !== 'object' || value === null) {
    return found;
  }

  for (const [key, entry] of Object.entries(value)) {
    if ((APPLICATION_ID_KEYS as readonly string[]).includes(key) && typeof entry === 'string') {
      if (!found.includes(entry)) {
        found.push(entry);
      }
      continue;
    }

    collectApplicationIds(entry, found);
  }

  return found;
}

describe('app.json: один application id (E3H-S4, AC4; AD-45)', () => {
  const config = JSON.parse(readText(APP_JSON_PATH)) as Record<string, unknown>;

  it('keeps exactly one application id and it is the pinned package', () => {
    const ids = collectApplicationIds(config);

    expect(ids).toEqual([APP_PACKAGE]);
  });

  it('does not carry the diagnostics flag in the repository (AC4)', () => {
    const raw = readText(APP_JSON_PATH);

    expect(raw).not.toContain('EXPO_PUBLIC_DEV_CONTENT_ROUTE');
    expect(raw).not.toContain('DEV_CONTENT_ROUTE');
  });
});

describe('app/dev-content.tsx: включение только флагом сборки (E3H-S4, AC3, AC4)', () => {
  const source = readText(DEV_CONTENT_PATH);

  it('reads the enable flag from the build, not from the package name', () => {
    expect(source).toContain('process.env.EXPO_PUBLIC_DEV_CONTENT_ROUTE');
    expect(source).toContain('__DEV__');

    // Имя пакета и конфигурация Expo на включение маршрута не влияют.
    expect(source).not.toContain('applicationId');
    expect(source).not.toContain('bundleIdentifier');
    expect(source).not.toContain('Constants.expoConfig');
    expect(source).not.toContain('expo-constants');
    expect(source).not.toContain("from 'expo-application'");
  });

  it('redirects to the main screen when the flag is off', () => {
    expect(source).toContain('<Redirect href="/" />');
    expect(source).toContain('if (!DEV_CONTENT_ROUTE_ENABLED)');
  });

  it('renders the two tail counters under their testIDs (AC3)', () => {
    expect(source).toContain('testID="dev-content-tail-rows"');
    expect(source).toContain('testID="dev-content-tail-bytes"');
    expect(source).toContain('tail.rowsText');
    expect(source).toContain('tail.bytesText');
  });

  it('says there is nothing to count when no note is open (AC3)', () => {
    expect(source).toContain('testID="dev-content-tail-empty"');
    expect(source.toLowerCase()).toContain('считать нечего');
    expect(source).toContain('getContentBudgetState().openNoteId');
  });

  it('never prints the open note id or logs (AD-39)', () => {
    expect(source).not.toContain('console.');
    expect(source).not.toContain('${openNoteId}');
    expect(source).not.toContain('base64');
  });
});
