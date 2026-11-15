/**
 * Транскрипция контрактных фикстур для conformance-тестов (E3-S7, AC1; AD-42,
 * AD-44).
 *
 * Здесь записаны две секции пинового `contracts/fixtures.yaml`:
 * `realtimeFrames` (три hex-вектора) и `yjsSchema` (два пустых документа со
 * своими `update`/`stateVector` и корнями плюс трасса `DOCUMENT_SCHEMA_INVALID`
 * для дублирующегося ULID). YAML-парсера в стеке нет и не появится (инвариант 2
 * эпика), поэтому `fixtures.test.ts` читает сам файл как текст и сверяет каждую
 * строку построчно: опечатка в переносе или правка фикстуры валит `npm run ci`.
 *
 * Почему вторая транскрипция, если у S1 и S2 уже есть свои. Те транскрипции
 * живут внутри тестов кодекса и `noteContentBootstrap` и проверяют свои
 * потребители (`contractFrames.test.ts`, `contractFixtures.test.ts`). Здесь —
 * conformance-вход, из которого исполняются байты: он обязан быть самодостаточным
 * (тест не «верит» чужому модулю) и при этом не разойтись с ними. Поэтому
 * `fixtures.test.ts` дополнительно сверяет эту транскрипцию с транскрипциями S1
 * и S2: три записи одних и тех же байтов не могут разъехаться незаметно.
 *
 * `noteContentBootstrap` не дублируется: base64-представление пустых документов
 * переиспользуется из `src/shared/api/__tests__/contractFixtures.ts` (AC1), а
 * `fixtures.test.ts` доказывает, что hex и base64 — одни и те же байты.
 */

import type { FrameDirection } from '../../protocol/frames';

/** Строка `encoding` секции `realtimeFrames` — часть контракта. */
export const REALTIME_FRAMES_ENCODING = 'lib0 unsigned varUint';

/** Один hex-вектор кадра из `realtimeFrames.vectors`. */
export interface ContractRealtimeFrameVector {
  readonly name: string;
  readonly direction: FrameDirection;
  readonly hex: string;
  readonly meaning?: string;
}

/**
 * Три вектора байт-в-байт.
 *
 * `ping abc` и `pong abc` намеренно имеют одинаковые байты: направление — часть
 * контракта, а не содержимое кадра (`src/protocol/frames.ts`).
 */
export const REALTIME_FRAME_VECTORS: readonly ContractRealtimeFrameVector[] = [
  {
    name: 'ping abc',
    direction: 'client-to-server',
    hex: '03 03 61 62 63',
  },
  {
    name: 'pong abc',
    direction: 'server-to-client',
    hex: '03 03 61 62 63',
  },
  {
    name: 'empty durable state vector',
    direction: 'server-to-client',
    hex: '02 01 00',
    meaning: 'frame type 2, one-byte state vector, empty Yjs state vector 0x00',
  },
];

/** Тип корня в записи `roots` фикстуры. */
export type ContractYjsRootType = 'Y.Map' | 'Y.Text' | 'Y.XmlFragment' | 'Y.Array';

/**
 * Корень пустого документа: и разобранное значение, и точная строка YAML.
 *
 * Строка хранится рядом, а не собирается шаблоном, потому что `fixtures.test.ts`
 * сверяет именно её: собранная из частей строка прошла бы сверку с собой, а не с
 * контрактом.
 */
export interface ContractYjsSchemaRoot {
  readonly name: string;
  readonly yType: ContractYjsRootType;
  /** Готовая строка из `yjsSchema[].roots` — для построчной сверки. */
  readonly yaml: string;
}

const META_TEXT_ROOT: ContractYjsSchemaRoot = {
  name: 'meta',
  yType: 'Y.Map',
  yaml: 'meta: { yType: Y.Map, schemaVersion: 1, noteType: TEXT }',
};

const META_CHECKLIST_ROOT: ContractYjsSchemaRoot = {
  name: 'meta',
  yType: 'Y.Map',
  yaml: 'meta: { yType: Y.Map, schemaVersion: 1, noteType: CHECKLIST }',
};

const TITLE_ROOT: ContractYjsSchemaRoot = {
  name: 'title',
  yType: 'Y.Text',
  yaml: 'title: { yType: Y.Text, value: "" }',
};

const TEXT_BODY_ROOT: ContractYjsSchemaRoot = {
  name: 'body',
  yType: 'Y.XmlFragment',
  yaml: 'body: { yType: Y.XmlFragment, children: [] }',
};

const CHECKLIST_ITEMS_ROOT: ContractYjsSchemaRoot = {
  name: 'items',
  yType: 'Y.Array',
  yaml: 'items: { yType: Y.Array, values: [] }',
};

/** Пустой документ `yjsSchema` и байты, которые к нему применимы. */
export interface ContractYjsSchemaDocument {
  readonly name: string;
  readonly noteType: 'TEXT' | 'CHECKLIST';
  /** `meta.schemaVersion`, объявленный фикстурой. */
  readonly schemaVersion: number;
  readonly roots: readonly ContractYjsSchemaRoot[];
  /** Hex полного state update (как в фикстуре, через пробел). */
  readonly updateHex: string;
  readonly stateVectorHex: string;
}

/**
 * Два пустых документа схемы v1.
 *
 * Байты детерминированы (`Y.Doc clientID = 1`), но **не** обязаны совпадать с
 * bootstrap'ом актора: у актора свой `clientID` (комментарий фикстуры
 * `actorByteEquality: not-required`). Тест проверяет применение, а не равенство
 * байтов с чужим документом.
 */
export const YJS_SCHEMA_DOCUMENTS: readonly ContractYjsSchemaDocument[] = [
  {
    name: 'empty text document',
    noteType: 'TEXT',
    schemaVersion: 1,
    roots: [META_TEXT_ROOT, TITLE_ROOT, TEXT_BODY_ROOT],
    updateHex:
      '01 02 01 00 28 01 04 6d 65 74 61 0d 73 63 68 65 6d 61 56 65 72 73 69 6f 6e 01 7d 01 28 01 04 6d 65 74 61 08 6e 6f 74 65 54 79 70 65 01 77 04 54 45 58 54 00',
    stateVectorHex: '01 01 02',
  },
  {
    name: 'empty checklist document',
    noteType: 'CHECKLIST',
    schemaVersion: 1,
    roots: [META_CHECKLIST_ROOT, TITLE_ROOT, CHECKLIST_ITEMS_ROOT],
    updateHex:
      '01 02 01 00 28 01 04 6d 65 74 61 0d 73 63 68 65 6d 61 56 65 72 73 69 6f 6e 01 7d 01 28 01 04 6d 65 74 61 08 6e 6f 74 65 54 79 70 65 01 77 09 43 48 45 43 4b 4c 49 53 54 00',
    stateVectorHex: '01 01 02',
  },
];

/**
 * Трасса отказа `DOCUMENT_SCHEMA_INVALID` для дублирующегося ULID checklist.
 *
 * **Транскрибируется, но не исполняется в E3-S7** — осознанное сужение эпика
 * (E3-S7, раздел «Вне объёма»): checklist не входил ни в рендер, ни в контент, а
 * отказ требует валидатора схемы checklist, которого в том объёме не было.
 * `executedInThisStory` остаётся `false`: это факт про E3-S7, а не про сегодня.
 *
 * С E7-S4 валидатор появился (`content/checklist/read.ts`), и трассу исполняет
 * `executedBy` — тест, который строит документ с двумя живыми пунктами с одним
 * ULID и требует типизированного отказа без изменения документа. Клиентский код
 * отказа (`CHECKLIST_DUPLICATE_ITEM_ID`) не равен серверному
 * `DOCUMENT_SCHEMA_INVALID` намеренно: это разные стороны одной формы (AD-38), и
 * подменять один другим клиент не имеет права.
 */
export const DUPLICATE_CHECKLIST_ITEM_TRACE = {
  name: 'duplicate checklist item id',
  result: 'DOCUMENT_SCHEMA_INVALID',
  atomic: true,
  duplicateItemId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
  /** `false` — в E3-S7 исполнение было отложено: валидатора checklist не было. */
  executedInThisStory: false,
  /** Файл, который исполняет трассу с E7-S4. */
  executedBy: 'src/test/contract/yjsSchemaFixtures.test.ts',
} as const;

/**
 * `noteContentBootstrap` переиспользуется, а не транскрибируется второй раз
 * (AC1): те же пустые документы уже описаны там как base64.
 */
export {
  EMPTY_DOCUMENTS,
  type EmptyDocumentFixture,
} from '../../shared/api/__tests__/contractFixtures';

/** Общие hex-помощники S1: вторая копия разбора hex не нужна. */
export { bytesToHex, hexToBytes } from '../../protocol/__tests__/contractFrames';
