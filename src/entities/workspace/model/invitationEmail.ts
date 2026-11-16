/**
 * Форма email по контракту `AsciiEmail` (E8-S4, AC1; AR12, AD-38).
 *
 * Ровно три правила контракта 1.1.0 и ни одного своего:
 * 1. длина ≤ 320 (`maxLength` у `components.schemas.AsciiEmail`);
 * 2. все символы — печатный ASCII `\x21–\x7E` (`pattern: '^[\x21-\x7E]+$'`),
 *    то есть без пробела, табуляции, переводов строки и любых не-ASCII букв;
 * 3. ровно один `@` — «V1 ASCII email with exactly one @ and no whitespace/control
 *    bytes» из описания схемы.
 *
 * Чего здесь нет и почему:
 * - **нормализации.** Регистр, `+` и точки не переписываются, пробелы по краям не
 *   обрезаются: «Canonical form maps ASCII A-Z to a-z over the full value and
 *   performs no provider-specific dot or plus rewriting» — канонизация серверная.
 *   `trim` здесь был бы подменой ввода: обрезанное значение — это другой email, и
 *   пользователь получил бы приглашение не на тот адрес, который видел;
 * - **проверки доставляемости.** Ни DNS, ни «существует ли домен», ни списков
 *   одноразовых адресов: этого нет в контракте, и это не форма, а чужое знание
 *   (AR12 — новых зависимостей нет);
 * - **зависимостей.** `email-validator`, `zod` и подобные не подключаются: правило
 *   помещается в цикл и не тянет пакет в бандл.
 *
 * Отказ — типизированный код, а не `alert` и не строка: экран показывает текст по
 * коду, тест сравнивает код, и «что именно не так» не теряется в формулировке.
 */

/**
 * Максимальная длина `AsciiEmail` по контракту (AC1).
 *
 * Число не выдумано: `maxLength: 320` у `components.schemas.AsciiEmail`. Клиент им
 * **не обрезает** значение — он только не отправляет заведомо неверное и говорит
 * об этом словом: `422 VALIDATION_FAILED` обязан быть показан, а не предотвращён
 * догадкой (AC2).
 */
export const INVITATION_EMAIL_MAX_LENGTH = 320;

/** Минимальная длина: `pattern` требует хотя бы один символ, пустая строка — не email. */
export const INVITATION_EMAIL_MIN_LENGTH = 1;

/**
 * Что не так с email; `null` — форма принимается контрактом (AC1).
 *
 * Четыре кода, а не один: «пусто», «длинно», «не тот символ» и «не один `@`» —
 * разные сообщения и разные жесты пользователя. Незнакомого кода здесь быть не
 * может: это закрытый клиентский набор, а не серверный enum (AD-38 касается
 * серверных кодов, и смешивать их с проверкой формы нельзя).
 */
export type InvitationEmailIssue = 'empty' | 'too-long' | 'not-ascii' | 'at-count';

/** Печатный ASCII без пробела — ровно диапазон `\x21–\x7E` из `pattern`. */
const PRINTABLE_ASCII_MIN = 0x21;
const PRINTABLE_ASCII_MAX = 0x7e;

const AT_SIGN = 0x40;

/** Сколько `@` в значении; больше одного — уже нарушение `AsciiEmail`. */
function atSignCount(value: string): number {
  let count = 0;

  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) === AT_SIGN) count += 1;
  }

  return count;
}

/**
 * Все символы значения лежат в `\x21–\x7E`.
 *
 * Проверяется каждый код UTF-16: кириллица, эмодзи (суррогатная пара) и любой
 * символ вне диапазона дают `false`. Функция не «чинит» строку — она только
 * отвечает на вопрос.
 */
function isPrintableAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code < PRINTABLE_ASCII_MIN || code > PRINTABLE_ASCII_MAX) return false;
  }

  return true;
}

/**
 * Проверка формы приглашаемого email (AC1).
 *
 * Порядок проверок — от «это вообще значение» к «это email»: пусто → длинно →
 * не тот символ → не один `@`. Порядок наблюдаем: `'a@@b'` даёт `at-count`, а
 * `'a b@@c'` — `not-ascii`, то есть отказ называет **первое** нарушение, а не
 * последнее.
 *
 * Значение **не** нормализуется: функция не возвращает исправленную строку, и
 * отправляется ровно то, что вернул вызов, — ввод пользователя.
 */
export function invitationEmailIssue(value: string): InvitationEmailIssue | null {
  if (value.length < INVITATION_EMAIL_MIN_LENGTH) return 'empty';

  if (value.length > INVITATION_EMAIL_MAX_LENGTH) return 'too-long';

  if (!isPrintableAscii(value)) return 'not-ascii';

  if (atSignCount(value) !== 1) return 'at-count';

  return null;
}
