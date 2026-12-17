/**
 * Golden-векторы кодекa `notespaces-yjs-v2` из `contracts/fixtures.yaml` 2.0.0
 * (`exclusiveEditing.realtimeV2Frames`), AD-44.
 *
 * Файл — транскрипция пиновых фикстур: `lease state free` и
 * `save result rejected lease not held` пришли с hex буквально; для
 * `client save batch` и `synced viewer update` фикстура задаёт точный JSON, а
 * hex выведен из контрактного конверта (frameType varUint + varUint длина +
 * UTF-8 JSON). `goldenVectors.test.ts` сверяет транскрипцию с
 * `contracts/fixtures.yaml` и кодирует/декодирует векторы байт-в-байт.
 *
 * Старые векторы 1.1.0 остаются историей в `contracts/releases/1.1.0/` и
 * здесь не переписываются.
 */

export const GOLDEN_VECTOR_HEX = {
  leaseStateFree:
    '06 68 7b 22 6e 6f 74 65 49 64 22 3a 22 30 31 4b 38 45 39 4a 36 44 47 4e 51 34 58 32 5a 48 34 54 37 57 33 43 35 59 4d 22 2c 22 73 74 61 74 65 22 3a 22 46 52 45 45 22 2c 22 6c 65 61 73 65 22 3a 6e 75 6c 6c 2c 22 73 61 76 65 64 52 65 76 69 73 69 6f 6e 22 3a 31 2c 22 6e 6f 74 65 47 65 6e 65 72 61 74 69 6f 6e 22 3a 31 7d',
  saveResultRejectedLeaseNotHeld:
    '05 6e 7b 22 72 65 71 75 65 73 74 49 64 22 3a 22 30 31 4b 38 45 39 4a 36 44 47 4e 51 34 58 32 5a 48 34 54 37 57 33 43 35 59 4d 22 2c 22 73 74 61 74 75 73 22 3a 22 52 45 4a 45 43 54 45 44 22 2c 22 65 72 72 6f 72 22 3a 7b 22 63 6f 64 65 22 3a 22 4c 45 41 53 45 5f 4e 4f 54 5f 48 45 4c 44 22 2c 22 66 61 74 61 6c 22 3a 66 61 6c 73 65 7d 7d',
  clientSaveBatch:
    '04 87 01 7b 22 65 64 69 74 53 65 73 73 69 6f 6e 49 64 22 3a 22 30 31 4b 38 45 39 4a 36 44 47 4e 51 34 58 32 5a 48 34 54 37 57 33 43 35 59 31 22 2c 22 66 65 6e 63 65 22 3a 31 2c 22 62 61 73 65 53 61 76 65 64 52 65 76 69 73 69 6f 6e 22 3a 31 2c 22 72 65 71 75 65 73 74 49 64 22 3a 22 30 31 4b 38 45 39 4a 36 44 47 4e 51 34 58 32 5a 48 34 54 37 57 33 43 35 59 32 22 2c 22 75 70 64 61 74 65 22 3a 22 41 51 45 43 22 7d',
  syncedViewerUpdate:
    '07 49 7b 22 6e 6f 74 65 49 64 22 3a 22 30 31 4b 38 45 39 4a 36 44 47 4e 51 34 58 32 5a 48 34 54 37 57 33 43 35 59 4d 22 2c 22 73 61 76 65 64 52 65 76 69 73 69 6f 6e 22 3a 32 2c 22 75 70 64 61 74 65 22 3a 22 41 51 45 43 22 7d',
} as const;

export type GoldenVectorName = keyof typeof GOLDEN_VECTOR_HEX;

/** Направления четырёх контрактных векторов (из фикстуры). */
export const GOLDEN_VECTOR_DIRECTIONS: Record<
  GoldenVectorName,
  'client-to-server' | 'server-to-client'
> = {
  leaseStateFree: 'server-to-client',
  saveResultRejectedLeaseNotHeld: 'server-to-client',
  clientSaveBatch: 'client-to-server',
  syncedViewerUpdate: 'server-to-client',
};

/** Точные JSON-тела векторов (для round-trip сверки с фикстурой). */
export const GOLDEN_VECTOR_JSON: Record<GoldenVectorName, string> = {
  leaseStateFree:
    '{"noteId":"01K8E9J6DGNQ4X2ZH4T7W3C5YM","state":"FREE","lease":null,"savedRevision":1,"noteGeneration":1}',
  saveResultRejectedLeaseNotHeld:
    '{"requestId":"01K8E9J6DGNQ4X2ZH4T7W3C5YM","status":"REJECTED","error":{"code":"LEASE_NOT_HELD","fatal":false}}',
  clientSaveBatch:
    '{"editSessionId":"01K8E9J6DGNQ4X2ZH4T7W3C5Y1","fence":1,"baseSavedRevision":1,"requestId":"01K8E9J6DGNQ4X2ZH4T7W3C5Y2","update":"AQEC"}',
  syncedViewerUpdate:
    '{"noteId":"01K8E9J6DGNQ4X2ZH4T7W3C5YM","savedRevision":2,"update":"AQEC"}',
};
