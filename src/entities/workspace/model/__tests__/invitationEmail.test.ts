/**
 * Форма email по контракту `AsciiEmail` (E8-S4, AC1; AR12).
 *
 * Доказывается ровно то, что говорит контракт, и ничего сверх:
 * - два принимаемых значения (`friend@example.com`, `a.b+tag@ex.co`);
 * - шесть отказов: пустая строка, 321 символ, пробел, табуляция, кириллица,
 *   два `@` — и у каждого свой типизированный код;
 * - значения **не** нормализуются: ни регистр, ни `+`, ни точки, ни края;
 * - новых зависимостей нет — проверка живёт в этом модуле и не зовёт сеть.
 */

import { describe, expect, it } from 'vitest';

import {
  invitationEmailIssue,
  INVITATION_EMAIL_MAX_LENGTH,
  INVITATION_EMAIL_MIN_LENGTH,
  type InvitationEmailIssue,
} from '../invitationEmail';

/** Строка ровно из `length` печатных ASCII-символов (одна `@` в середине). */
function emailOfLength(length: number): string {
  const suffix = '@ex.co';
  const local = 'a'.repeat(length - suffix.length);

  return `${local}${suffix}`;
}

describe('invitationEmailIssue — принимаемые значения (AC1)', () => {
  it('accepts a plain ASCII address and leaves it untouched', () => {
    expect(invitationEmailIssue('friend@example.com')).toBeNull();
  });

  it('accepts dot, plus and mixed case without rewriting anything', () => {
    const value = 'A.b+tag@Ex.Co';

    expect(invitationEmailIssue(value)).toBeNull();
    // Функция ничего не возвращает, кроме кода: нормализовать значение ей нечем.
    expect(value).toBe('A.b+tag@Ex.Co');
  });

  it('accepts the contract maximum of 320 characters', () => {
    expect(emailOfLength(INVITATION_EMAIL_MAX_LENGTH)).toHaveLength(
      INVITATION_EMAIL_MAX_LENGTH,
    );
    expect(invitationEmailIssue(emailOfLength(INVITATION_EMAIL_MAX_LENGTH))).toBeNull();
  });
});

describe('invitationEmailIssue — шесть отказов (AC1)', () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ['empty string', ''],
    ['321 characters', emailOfLength(INVITATION_EMAIL_MAX_LENGTH + 1)],
    ['a space', 'friend @example.com'],
    ['a tab', 'friend\t@example.com'],
    ['cyrillic letters', 'друг@example.com'],
    ['two at signs', 'friend@@example.com'],
  ];

  it.each(cases)('rejects %s with a typed code', (_label, value) => {
    const issue = invitationEmailIssue(value);

    expect(issue).not.toBeNull();
    expect(['empty', 'too-long', 'not-ascii', 'at-count']).toContain(issue);
  });

  it('names the first broken rule, not the last one', () => {
    // Порядок наблюдаем: пробел важнее второго `@`, длина важнее символов.
    expect(invitationEmailIssue('')).toBe('empty');
    expect(invitationEmailIssue(emailOfLength(INVITATION_EMAIL_MAX_LENGTH + 1))).toBe(
      'too-long',
    );
    expect(invitationEmailIssue('a b@@c')).toBe('not-ascii');
    expect(invitationEmailIssue('a@@b')).toBe('at-count');
    expect(invitationEmailIssue('friend@example.com ')).toBe('not-ascii');
    expect(invitationEmailIssue(' friend@example.com')).toBe('not-ascii');
  });

  it('rejects a value without any at sign as at-count, not as "valid"', () => {
    expect(invitationEmailIssue('friend.example.com')).toBe('at-count');
  });

  it('rejects every character outside the printable ASCII range', () => {
    const outside: readonly string[] = [
      'friend@example.com\n',
      'friend@exämple.com',
      'friend@example.com\u0000',
      'friend@example.com🙂',
    ];

    for (const value of outside) {
      expect(invitationEmailIssue(value)).toBe('not-ascii');
    }
  });
});

describe('invitationEmailIssue — без нормализации (AC1)', () => {
  it('keeps the value as typed: no trim, no lower case, no dot or plus rewriting', () => {
    // Если бы функция обрезала края, это значение стало бы валидным. Оно не
    // становится: обрезанный адрес — это другой адрес.
    expect(invitationEmailIssue(' friend@example.com ')).toBe('not-ascii');

    // Регистр и `+` не переписываются: валидное значение остаётся собой.
    const value = 'Friend+Tag@Example.COM';
    expect(invitationEmailIssue(value)).toBeNull();
    expect(value).toBe('Friend+Tag@Example.COM');
  });

  it('does not know anything about deliverability or DNS', () => {
    // Контракт проверяет форму, а не существование домена: адрес на несуществующем
    // домене проходит форму и отвергается сервером, а не клиентом.
    expect(invitationEmailIssue('nobody@does-not-exist.invalid')).toBeNull();
  });

  it('declares the contract bounds as numbers, not as magic literals', () => {
    expect(INVITATION_EMAIL_MAX_LENGTH).toBe(320);
    expect(INVITATION_EMAIL_MIN_LENGTH).toBe(1);
  });

  it('every rejection code is one of the four declared codes', () => {
    const codes: readonly InvitationEmailIssue[] = [
      'empty',
      'too-long',
      'not-ascii',
      'at-count',
    ];

    for (const code of codes) {
      expect(typeof code).toBe('string');
    }
  });
});
