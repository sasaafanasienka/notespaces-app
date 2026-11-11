/**
 * Единственная точка импорта сгенерированных типов контракта (AD-15, AC1).
 *
 * Типы релиза 1.1.0 лежат в `contracts/generated/openapi.d.ts` и побайтово
 * совпадают с `contracts/releases/1.1.0/openapi.d.ts` (это проверяет
 * `contractPin.test.ts`). Ни один другой модуль на сгенерированный файл не
 * ссылается: иначе ручная правка сгенерированного типа перестала бы быть
 * заметной, а `Problem.code` перестал бы быть единственным источником истины.
 *
 * Модуль ничего не переписывает и не расширяет: только реэкспорт трёх корневых
 * интерфейсов. Локальные надстройки (результат `getNoteContent`, разбор
 * `application/problem+json`) живут в `types.ts` и `errors.ts` **поверх**
 * `components['schemas'][…]`, а не копией полей.
 */

export type {
  components,
  operations,
  paths,
} from '../../../contracts/generated/openapi';
