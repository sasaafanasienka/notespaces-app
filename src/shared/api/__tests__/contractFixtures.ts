/**
 * Транскрипция пиновых фикстур контракта в TypeScript (AC11).
 *
 * Зачем транскрипция, если есть сам файл. YAML-библиотеки в стеке нет (и не
 * появится ради теста), а значения нужны в рантайме тестов: тела `NoteContent`,
 * ETag-векторы, матрица отказов. Поэтому нужные секции перенесены сюда вручную,
 * а `contractFixtures.test.ts` построчно сверяет перенос с пиновым
 * `contracts/fixtures.yaml`: любая правка файла или опечатка в переносе валит
 * `npm run ci`.
 *
 * Целостность самого файла (sha256 `521dfc3d…`) проверяет `contractPin.test.ts` —
 * здесь она не дублируется, иначе пин проверялся бы дважды и расходился бы в
 * двух местах.
 *
 * `stateVector`/`update` транскрибированы и как hex (для сверки с `yjsSchema`),
 * и как base64 (для сверки с `noteContentBootstrap.emptyDocuments`): фикстура
 * объявляет оба представления одного и того же документа, и тест доказывает,
 * что это действительно одни байты.
 */

import { CONTENT_MAX_BASE64_CHARS, CONTENT_MAX_NOTE_BYTES } from '../../config';

/** Кодировка бинарных полей контента (RFC 4648 §4, с паддингом). */
export const NOTE_CONTENT_ENCODING =
  'RFC 4648 section 4 base64 with padding over Yjs bytes; no base64url, no whitespace.';

/** Домен ETag-схемы `ncb1`. */
export const ETAG_DOMAIN = 'notespaces/note-content/v1';

/** Схема ETag — строка из фикстуры, а не пересказ. */
export const ETAG_SCHEME =
  'ncb1.<base64url-unpadded(sha256(domain || 0x00 || noteId || 0x00 || noteGeneration || 0x00 || stateVectorBytes))>';

export interface EmptyDocumentFixture {
  readonly name: string;
  readonly fixture: string;
  readonly noteType: 'TEXT' | 'CHECKLIST';
  readonly updateBase64: string;
  readonly stateVectorBase64: string;
  readonly roots: readonly string[];
  readonly actorByteEquality: string;
}

/** Пустые документы: base64-представление тех же байтов, что в `yjsSchema`. */
export const EMPTY_DOCUMENTS: readonly EmptyDocumentFixture[] = [
  {
    name: 'empty text document',
    fixture: 'empty text document',
    noteType: 'TEXT',
    updateBase64:
      'AQIBACgBBG1ldGENc2NoZW1hVmVyc2lvbgF9ASgBBG1ldGEIbm90ZVR5cGUBdwRURVhUAA==',
    stateVectorBase64: 'AQEC',
    roots: ['meta', 'title', 'body'],
    actorByteEquality: 'not-required',
  },
  {
    name: 'empty checklist document',
    fixture: 'empty checklist document',
    noteType: 'CHECKLIST',
    updateBase64:
      'AQIBACgBBG1ldGENc2NoZW1hVmVyc2lvbgF9ASgBBG1ldGEIbm90ZVR5cGUBdwlDSEVDS0xJU1QA',
    stateVectorBase64: 'AQEC',
    roots: ['meta', 'title', 'items'],
    actorByteEquality: 'not-required',
  },
];

export interface EtagVector {
  readonly name: string;
  readonly noteId: string;
  readonly noteGeneration: number;
  /** Hex-форма state vector (как в `yjsSchema`). */
  readonly stateVector: string;
  /** Нормативный golden ETag вместе с кавычками — ровно 50 символов. */
  readonly etag: string;
}

/** Четыре нормативных ETag-вектора: generation, noteId и state vector. */
export const ETAG_VECTORS: readonly EtagVector[] = [
  {
    name: 'empty document generation 3',
    noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
    noteGeneration: 3,
    stateVector: '01 01 02',
    etag: '"ncb1.Jg3G3Gipzvjg5uthCr0sC5xldltxZQu7XCH58dZ4oEc"',
  },
  {
    name: 'same bytes after restore to generation 4',
    noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
    noteGeneration: 4,
    stateVector: '01 01 02',
    etag: '"ncb1.ibqU3xHlBy_szm5ysCqZHCpu8STwNjdsK4EvS3rv0uY"',
  },
  {
    name: 'different note id',
    noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YN',
    noteGeneration: 3,
    stateVector: '01 01 02',
    etag: '"ncb1.ljcT0rrvhRdlhQ8_JfoCLRLKrShaII7rXAiLQErbo24"',
  },
  {
    name: 'different state vector',
    noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
    noteGeneration: 3,
    stateVector: '01 02 02',
    etag: '"ncb1.OWomUHqtj7n9TmAdP86qnGcAd12YpeM9QyJsEm6ADvA"',
  },
];

export interface ConditionalCase {
  readonly name: string;
  readonly response: number;
}

/** Матрица условного `GET`: что отвечает сервер на `If-None-Match` (AD-54). */
export const CONDITIONAL_MATRIX: readonly ConditionalCase[] = [
  { name: 'matching validator', response: 304 },
  { name: 'weak form of a matching validator', response: 304 },
  { name: 'wildcard validator', response: 304 },
  { name: 'stale validator after an edit', response: 200 },
  { name: 'matching validator after a generation change', response: 200 },
  { name: 'matching validator, membership revoked', response: 404 },
  { name: 'matching validator, note tombstoned', response: 409 },
  { name: 'unparseable validator', response: 200 },
];

/** Матрица отказов `GET /notes/{id}/content` (404/409/503). */
export const DENIAL_MATRIX: readonly (readonly [string, number])[] = [
  ['unknownNote', 404],
  ['malformedNoteId', 404],
  ['notAMember', 404],
  ['removedMember', 404],
  ['creatingNote', 404],
  ['purgedNote', 404],
  ['workspaceDeleting', 409],
  ['workspaceTombstoned', 409],
  ['noteTombstoned', 409],
  ['notePurging', 409],
  ['unsupportedSchemaVersion', 409],
  ['generationFence', 503],
];

/**
 * Лимиты контента, объявленные фикстурой.
 *
 * Значения берутся из конфига, а не переписываются здесь второй раз (AC2: числа
 * лимитов живут только в `shared/config`). Тест сверяет эти значения с
 * пиновым файлом построчно, поэтому смысл проверки сохраняется: фикстура
 * контракта и клиентский конфиг обязаны совпадать.
 */
export const CONTENT_LIMITS = {
  maxEncodedDocumentBytes: CONTENT_MAX_NOTE_BYTES,
  maxBase64Characters: CONTENT_MAX_BASE64_CHARS,
} as const;

export interface RefreshTrace {
  readonly name: string;
  readonly sameRequestId: boolean;
  readonly elapsedSeconds: number;
  readonly result: 'SAME_TOKEN_PAIR' | 'FAMILY_REVOKED';
}

/** Трассы повтора refresh (AD-12, AD-36): окно 30 с и смена `requestId`. */
export const REFRESH_TRACES: readonly RefreshTrace[] = [
  {
    name: 'lost response exact retry',
    sameRequestId: true,
    elapsedSeconds: 10,
    result: 'SAME_TOKEN_PAIR',
  },
  {
    name: 'changed request id',
    sameRequestId: false,
    elapsedSeconds: 1,
    result: 'FAMILY_REVOKED',
  },
  {
    name: 'retry after grace',
    sameRequestId: true,
    elapsedSeconds: 31,
    result: 'FAMILY_REVOKED',
  },
];

export interface YjsSchemaFixture {
  readonly name: string;
  /** Hex полного state update (как записан в фикстуре, через пробел). */
  readonly updateHex: string;
  readonly stateVectorHex: string;
}

/** Схема пустых документов (детерминированные артефакты, clientID = 1). */
export const YJS_SCHEMA: readonly YjsSchemaFixture[] = [
  {
    name: 'empty text document',
    updateHex:
      '01 02 01 00 28 01 04 6d 65 74 61 0d 73 63 68 65 6d 61 56 65 72 73 69 6f 6e 01 7d 01 28 01 04 6d 65 74 61 08 6e 6f 74 65 54 79 70 65 01 77 04 54 45 58 54 00',
    stateVectorHex: '01 01 02',
  },
  {
    name: 'empty checklist document',
    updateHex:
      '01 02 01 00 28 01 04 6d 65 74 61 0d 73 63 68 65 6d 61 56 65 72 73 69 6f 6e 01 7d 01 28 01 04 6d 65 74 61 08 6e 6f 74 65 54 79 70 65 01 77 09 43 48 45 43 4b 4c 49 53 54 00',
    stateVectorHex: '01 01 02',
  },
];

/** Корни пустых документов: ровно `meta` + `title` + типовой корень (AD-4). */
export const YJS_SCHEMA_ROOTS: readonly string[] = [
  'meta: { yType: Y.Map, schemaVersion: 1, noteType: TEXT }',
  'title: { yType: Y.Text, value: "" }',
  'body: { yType: Y.XmlFragment, children: [] }',
  'meta: { yType: Y.Map, schemaVersion: 1, noteType: CHECKLIST }',
  'items: { yType: Y.Array, values: [] }',
];

/** Отвергаемый документ: два живых элемента с одним ULID. */
export const DUPLICATE_CHECKLIST_ITEM = {
  name: 'duplicate checklist item id',
  result: 'DOCUMENT_SCHEMA_INVALID',
  atomic: true,
  duplicateItemId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
} as const;
