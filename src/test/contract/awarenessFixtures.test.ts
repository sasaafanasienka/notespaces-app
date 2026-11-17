/**
 * Conformance контракта 1.1.0: awareness и его лимит (E10-S5, AC1; AD-38, AD-42,
 * AD-44).
 *
 * Зачем отдельный тест. Awareness-лимит и `awarenessPersisted: false` уже живут в
 * клиенте (`PROTOCOL_LIMITS`, `src/protocol/awareness.ts`), но ни один тест не
 * читал **сам контракт**: значения были пересказаны в коде и в комментариях, и
 * расхождение файла с клиентом проходило бы молча. Здесь контракт читается как
 * данные — `sync-core.json` через `JSON.parse`, `asyncapi.yaml` как текст (в
 * стеке нет YAML-парсера и он не появится: так же читают контракт
 * `src/test/editor/schema.test.ts` и `src/test/contract/fixtures.test.ts`).
 *
 * Три правила, которые держит этот файл:
 * 1. **Копии лимитов в тесте нет.** Ни одно число лимита не записано литералом:
 *    значения берутся регексами из файла и сравниваются с `PROTOCOL_LIMITS`
 *    (отдельный тест это проверяет по собственному исходнику). Версии библиотек —
 *    часть пина: они сверяются одновременно с контрактом и с `package.json`,
 *    поэтому выписаны строкой в утверждении, а не подставлены из кода.
 * 2. **Отсутствие строки — падение.** Каждый факт ищется отдельно: пропавший
 *    `maxAwarenessBytes` или `"0x01": AWARENESS` обязан уронить тест, а не
 *    «пройти по остальным».
 * 3. **Conformance не выдумывает векторов.** В `contracts/fixtures.yaml` нет ни
 *    одного awareness-вектора, и это утверждается явно: побайтовый golden для
 *    awareness генерирует пинованная `y-protocols 1.0.7`
 *    (`src/protocol/golden/vectors.ts`, E3), а не этот тест.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { FRAME_TYPE } from '../../protocol/frames';
import { PROTOCOL_LIMITS } from '../../protocol/limits';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function readProjectFile(relativePath: string): string {
  return readFileSync(`${PROJECT_ROOT}${relativePath}`, 'utf8');
}

interface SyncCoreFile {
  readonly contractVersion: string;
  readonly syncCore: {
    readonly yjs: string;
    readonly yProtocols: string;
    readonly syncProtocol: string;
    readonly awarenessProtocol: string;
    readonly documentSchemaVersion: number;
    readonly maxEncodedDocumentBytes: number;
    readonly maxEncodedUpdateBytes: number;
  };
}

const SYNC_CORE = JSON.parse(
  readProjectFile('contracts/releases/1.1.0/sync-core.json'),
) as SyncCoreFile;

const ASYNCAPI = readProjectFile('contracts/releases/1.1.0/asyncapi.yaml');

const MANIFEST = JSON.parse(readProjectFile('package.json')) as {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
};

/** `key: 123` из текста контракта; отсутствие ключа — ошибка теста, не `NaN`. */
function contractNumber(text: string, key: string): number {
  const match = new RegExp(`^\\s*${key}:\\s*(\\d+)\\s*$`, 'm').exec(text);

  if (match === null) throw new Error(`contract has no numeric ${key}`);

  return Number(match[1]);
}

/** `key: value` из текста контракта — строка без кавычек. */
function contractWord(text: string, key: string): string {
  const match = new RegExp(`^\\s*${key}:\\s*(\\S+)\\s*$`, 'm').exec(text);

  if (match === null) throw new Error(`contract has no ${key}`);

  return match[1] as string;
}

/** `key: false` из текста контракта. */
function contractBoolean(text: string, key: string): boolean {
  const word = contractWord(text, key);

  if (word !== 'true' && word !== 'false') {
    throw new Error(`contract ${key} is not a boolean`);
  }

  return word === 'true';
}

describe('conformance: факты `sync-core.json` совпадают с клиентом (AC1; AD-42)', () => {
  it('читает версии протокола и библиотек из файла, а не из памяти', () => {
    expect(SYNC_CORE.contractVersion).toBe('1.1.0');
    expect(SYNC_CORE.syncCore.syncProtocol).toBe('y-protocols/sync-v1');
    // Awareness — единственный эфемерный протокол релиза; имени второго нет.
    expect(SYNC_CORE.syncCore.awarenessProtocol).toBe('y-protocols/awareness-v1');
    expect(SYNC_CORE.syncCore.documentSchemaVersion).toBe(1);
  });

  it('держит клиентские версии `yjs`/`y-protocols` равными контракту', () => {
    const dependencies = MANIFEST.dependencies ?? {};

    expect(dependencies.yjs).toBe(SYNC_CORE.syncCore.yjs);
    expect(dependencies['y-protocols']).toBe(SYNC_CORE.syncCore.yProtocols);
    // Версии не переписаны в клиенте: они приходят из манифеста, который пинит релиз.
    expect(SYNC_CORE.syncCore.yjs).toBe('13.6.33');
    expect(SYNC_CORE.syncCore.yProtocols).toBe('1.0.7');
  });

  it('сверяет лимиты документа и апдейта с `PROTOCOL_LIMITS`', () => {
    expect(PROTOCOL_LIMITS.maxEncodedDocumentBytes).toBe(
      SYNC_CORE.syncCore.maxEncodedDocumentBytes,
    );
    expect(PROTOCOL_LIMITS.maxEncodedUpdateBytes).toBe(SYNC_CORE.syncCore.maxEncodedUpdateBytes);
  });
});

describe('conformance: `asyncapi.yaml` объявляет awareness и лимиты (AC1)', () => {
  it('находит `"0x01": AWARENESS` в обоих направлениях', () => {
    // Две записи — клиентский и серверный кадр: одна без другой означала бы
    // односторонний awareness.
    const occurrences = ASYNCAPI.split('"0x01": AWARENESS').length - 1;

    expect(occurrences).toBeGreaterThanOrEqual(2);
    expect(ASYNCAPI).toContain('"0x00": SYNC');
  });

  it('находит протокол awareness, его лимит и запрет персиста', () => {
    expect(contractWord(ASYNCAPI, 'awarenessProtocol')).toBe('y-protocols/awareness-v1');
    expect(contractNumber(ASYNCAPI, 'maxAwarenessBytes')).toBe(
      PROTOCOL_LIMITS.maxAwarenessBytes,
    );
    expect(contractNumber(ASYNCAPI, 'maxInboundFrameBytes')).toBe(
      PROTOCOL_LIMITS.maxInboundFrameBytes,
    );
    expect(contractNumber(ASYNCAPI, 'maxEncodedUpdateBytes')).toBe(
      PROTOCOL_LIMITS.maxEncodedUpdateBytes,
    );
    expect(contractNumber(ASYNCAPI, 'maxEncodedDocumentBytes')).toBe(
      PROTOCOL_LIMITS.maxEncodedDocumentBytes,
    );
  });

  it('держит `awarenessPersisted: false` и эфемерность словами контракта', () => {
    expect(contractBoolean(ASYNCAPI, 'awarenessPersisted')).toBe(false);
    // Контракт говорит это словами, а не только флагом: «ephemeral, may be
    // dropped, is never persisted».
    expect(ASYNCAPI).toContain('is never persisted');
    expect(ASYNCAPI).toContain('must not contain document');
  });

  it('не даёт кадру awareness собственной длины и второго кадра', () => {
    // `AWARENESS` = 0x01 в клиентском кодеке и в контракте; второго значения нет.
    expect(FRAME_TYPE.AWARENESS).toBe(0x01);
    expect(ASYNCAPI).toContain(
      'AWARENESS (frameType 1): remaining bytes are exactly one y-protocols 1.0.7 awareness-v1',
    );
  });
});

describe('conformance: awareness-векторов в контракте нет, и это названо (AC4; AD-44)', () => {
  it('не находит ни одного awareness-вектора в `contracts/fixtures.yaml`', () => {
    const fixtures = readProjectFile('contracts/fixtures.yaml');

    // Секции `realtimeFrames` и `yjsSchema` — единственные conformance-векторы
    // релиза; awareness в них нет, поэтому «проверено» про него не пишется.
    expect(fixtures).toContain('realtimeFrames:');
    expect(fixtures).toContain('yjsSchema:');
    expect(fixtures.toLowerCase()).not.toContain('awaren');
  });

  it('не подменяет отсутствующий вектор выдуманным hex', () => {
    // В контракте есть только три hex-вектора кадров; ни одна строка про
    // awareness байтов не несёт. Клиентский golden awareness живёт в
    // `src/protocol/golden/vectors.ts` и сгенерирован пинованной библиотекой
    // (AD-42), а не этим тестом.
    const awarenessLines = ASYNCAPI.split(/\r?\n/).filter((line) => /awareness/i.test(line));
    const hexTokens = /\b[0-9a-f]{2}(?: [0-9a-f]{2}){2,}\b/;

    expect(awarenessLines.length).toBeGreaterThan(4);

    for (const line of awarenessLines) {
      expect(hexTokens.test(line), line.trim()).toBe(false);
    }
  });

  it('сам тест не содержит копии чисел лимита', () => {
    // Копия контракта в тесте прошла бы при расхождении файла и клиента — ровно
    // тот дефект, который этот файл ищет. Поэтому число обязано приходить из
    // файла: присвоения лимиту числа в этом тесте нет ни одного.
    const self = readProjectFile('src/test/contract/awarenessFixtures.test.ts');
    const assignedLimit = /max\w*Bytes\s*[=:]\s*\d/;

    expect(assignedLimit.test(self)).toBe(false);
    // А страж литерала остаётся один и тот же — `limits.test.ts` (не дублируем).
    const limitsGuard = readProjectFile('src/protocol/__tests__/limits.test.ts');

    expect(limitsGuard).toContain('PROTOCOL_LIMITS');
    expect(readProjectFile('src/protocol/__tests__/awareness.test.ts')).toContain(
      'maxAwarenessBytes',
    );
  });

  it('не заводит второго списка лимитов рядом с контрактом', () => {
    // Числа лимитов читаются из контракта; единственная запись в клиенте —
    // `PROTOCOL_LIMITS`. Транскрипция в `src/test/contract/fixtures.ts` — про
    // `yjsSchema`/`realtimeFrames`, лимитов там нет.
    const transcription = readProjectFile('src/test/contract/fixtures.ts');

    expect(transcription.toLowerCase()).not.toContain('awaren');
    expect(transcription.toLowerCase()).not.toContain('maxawarenessbytes');
  });
});
