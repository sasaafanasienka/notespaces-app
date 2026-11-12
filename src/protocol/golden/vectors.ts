/**
 * Закоммиченные golden-векторы кодекa `notespaces-yjs-v1` (AC4, AD-44).
 *
 * Файл создан `scripts/gen-protocol-vectors.mjs` на `yjs 13.6.33` и
 * `y-protocols 1.0.7`; вручную не редактируется. Перегенерация:
 * `node scripts/gen-protocol-vectors.mjs`.
 *
 * `goldenVectors.test.ts` собирает те же векторы кодеком в памяти (те же
 * clientID 42 / 7 и тот же порядок транзакций) и требует байтового
 * равенства: расхождение с пиновыми библиотеками валит `npm run ci`.
 *
 * Байты — полные кадры: `frameType`, при необходимости varUint длина, payload.
 */

export const GOLDEN_VECTOR_HEX = {
  syncStep1Empty: '00 00 01 00',
  syncStep1NonEmpty: '00 00 03 01 2a 11',
  syncStep2: '00 01 1f 01 01 2a 00 04 01 05 74 69 74 6c 65 11 48 65 6c 6c 6f 2c 20 6e 6f 74 65 73 70 61 63 65 73 00',
  update: '00 02 1f 01 01 2a 00 04 01 05 74 69 74 6c 65 11 48 65 6c 6c 6f 2c 20 6e 6f 74 65 73 70 61 63 65 73 00',
  awareness: '01 01 2a 01 30 7b 22 75 73 65 72 22 3a 7b 22 6e 61 6d 65 22 3a 22 6e 6f 74 65 73 70 61 63 65 73 22 2c 22 63 6f 6c 6f 72 22 3a 22 23 33 33 36 36 66 66 22 7d 7d',
  durableStateVector: '02 03 01 07 03',
} as const;

export type GoldenVectorName = keyof typeof GOLDEN_VECTOR_HEX;
