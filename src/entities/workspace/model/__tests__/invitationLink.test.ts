/**
 * Чистый разбор ссылки-приглашения (E8-S5, AC1; AD-13, AD-38).
 *
 * Доказывается без рендера и без сети: на входе — уже разобранные `{ path,
 * queryParams }`, на выходе — либо токен как есть, либо один из трёх кодов.
 * Проверяются ровно те шесть форм пути и три отказа токена, которые названы в
 * AC1, а не «примерно те».
 */

import { describe, expect, it } from 'vitest';

import {
  invitationLinkNotice,
  invitationLinkText,
  invitationTokenIssue,
  invitationTokenIssueCode,
  invitationTokenIssueText,
  INVITATION_TOKEN_MAX_LENGTH,
  INVITATION_TOKEN_MIN_LENGTH,
  parseInvitationLink,
  type InvitationLinkInput,
  type InvitationLinkValue,
} from '../invitationLink';

/** Токен ровно нижней границы контракта: 32 символа. */
const TOKEN_MIN = 'a'.repeat(INVITATION_TOKEN_MIN_LENGTH);

/** Токен ровно верхней границы контракта: 512 символов. */
const TOKEN_MAX = 'b'.repeat(INVITATION_TOKEN_MAX_LENGTH);

/** Ссылка объявленного вида: путь `invite` и токен. */
function link(token: InvitationLinkValue = TOKEN_MIN): InvitationLinkInput {
  return { path: 'invite', queryParams: { token } };
}

/**
 * Ссылка с явным путём — без подстановки по умолчанию.
 *
 * Отдельная функция нужна ровно потому, что `undefined` в позиционном параметре
 * со значением по умолчанию превращается в `invite`, и «путь отсутствует»
 * перестало бы проверяться.
 */
function linkWithPath(
  path: InvitationLinkInput['path'],
  token: InvitationLinkValue = TOKEN_MIN,
): InvitationLinkInput {
  return { path, queryParams: { token } };
}

describe('путь ссылки (AC1)', () => {
  it('принимает ровно `invite`', () => {
    expect(parseInvitationLink(link())).toEqual({ kind: 'token', token: TOKEN_MIN });
  });

  // Шесть форм, названных в AC1. Один код на все: «не наша ссылка» и «наша, но с
  // лишним путём» — разные поводы не отправлять запрос, но одинаковый отказ.
  it.each([
    ['invite/', 'invite/'],
    ['invitations/accept', 'invitations/accept'],
    ['note/123', 'note/123'],
    ['пустой путь', ''],
    ['path отсутствует', undefined],
    ['path массивом', ['invite'] as const],
  ])('отвергает путь: %s', (_name, path) => {
    expect(parseInvitationLink(linkWithPath(path))).toEqual({
      kind: 'invalid',
      code: 'INVITATION_LINK_UNKNOWN_PATH',
    });
  });

  it('отвергает ссылку без свойства `path` вовсе', () => {
    expect(parseInvitationLink({ queryParams: { token: TOKEN_MIN } })).toEqual({
      kind: 'invalid',
      code: 'INVITATION_LINK_UNKNOWN_PATH',
    });
  });

  it('отвергает `path: null` как отсутствующий путь', () => {
    expect(parseInvitationLink(linkWithPath(null))).toEqual({
      kind: 'invalid',
      code: 'INVITATION_LINK_UNKNOWN_PATH',
    });
  });

  it('проверяет путь раньше токена: у чужой ссылки «нет токена» — не ответ', () => {
    const directories = parseInvitationLink({ path: 'note/123', queryParams: null });

    expect(directories).toEqual({
      kind: 'invalid',
      code: 'INVITATION_LINK_UNKNOWN_PATH',
    });
  });
});

describe('отсутствие токена (AC1)', () => {
  it.each([
    ['нет queryParams', { path: 'invite', queryParams: null }],
    ['queryParams пустой', { path: 'invite', queryParams: {} }],
    ['параметров нет вовсе', { path: 'invite' }],
  ])('NO_TOKEN: %s', (_name, input) => {
    expect(parseInvitationLink(input)).toEqual({
      kind: 'invalid',
      code: 'INVITATION_LINK_NO_TOKEN',
    });
  });

  it('NO_TOKEN: `token: undefined` и `token: null`', () => {
    for (const value of [undefined, null]) {
      // Литерал, а не `link(value)`: значение по умолчанию иначе подставило бы
      // валидный токен, и «параметр без значения» перестало бы проверяться.
      expect(parseInvitationLink({ path: 'invite', queryParams: { token: value } })).toEqual({
        kind: 'invalid',
        code: 'INVITATION_LINK_NO_TOKEN',
      });
    }
  });
});

describe('неверная форма токена (AC1)', () => {
  it('INVALID_TOKEN: пустая строка — не «нет токена», а «токен испорчен»', () => {
    expect(parseInvitationLink(link(''))).toEqual({
      kind: 'invalid',
      code: 'INVITATION_LINK_INVALID_TOKEN',
    });
  });

  it('INVALID_TOKEN: массив двух токенов — отказ, а не «первый из»', () => {
    expect(parseInvitationLink(link([TOKEN_MIN, 'c'.repeat(40)]))).toEqual({
      kind: 'invalid',
      code: 'INVITATION_LINK_INVALID_TOKEN',
    });
  });

  it('INVALID_TOKEN: 31 и 513 символов', () => {
    for (const token of [
      'a'.repeat(INVITATION_TOKEN_MIN_LENGTH - 1),
      'b'.repeat(INVITATION_TOKEN_MAX_LENGTH + 1),
    ]) {
      expect(parseInvitationLink(link(token))).toEqual({
        kind: 'invalid',
        code: 'INVITATION_LINK_INVALID_TOKEN',
      });
    }
  });

  it('INVALID_TOKEN: значение не строка (объявленный тип шире разборщика)', () => {
    expect(
      parseInvitationLink({
        path: 'invite',
        queryParams: { token: 42 as unknown as InvitationLinkValue },
      }),
    ).toEqual({ kind: 'invalid', code: 'INVITATION_LINK_INVALID_TOKEN' });
  });
});

describe('границы и неизменность значения (AC1)', () => {
  it('принимает ровно 32 и ровно 512 символов', () => {
    expect(parseInvitationLink(link(TOKEN_MIN))).toEqual({
      kind: 'token',
      token: TOKEN_MIN,
    });
    expect(parseInvitationLink(link(TOKEN_MAX))).toEqual({
      kind: 'token',
      token: TOKEN_MAX,
    });
  });

  it('возвращает токен как есть: ни trim, ни нормализации регистра', () => {
    const padded = `  ${'AbC'.repeat(12)}  `;

    expect(parseInvitationLink(link(padded))).toEqual({
      kind: 'token',
      token: padded,
    });
  });

  it('не перекодирует процентную запись повторно', () => {
    const encoded = '%41'.repeat(16);

    expect(parseInvitationLink(link(encoded))).toEqual({
      kind: 'token',
      token: encoded,
    });
  });
});

describe('формы токена (AC1, AC2)', () => {
  it('пустая строка — `empty`, а не «короче 32»', () => {
    expect(invitationTokenIssue('')).toBe('empty');
  });

  it('31 — `too-short`, 32 — допустимо', () => {
    expect(invitationTokenIssue('a'.repeat(31))).toBe('too-short');
    expect(invitationTokenIssue('a'.repeat(32))).toBeNull();
  });

  it('512 — допустимо, 513 — `too-long`', () => {
    expect(invitationTokenIssue('a'.repeat(512))).toBeNull();
    expect(invitationTokenIssue('a'.repeat(513))).toBe('too-long');
  });

  it('значение с пробелами по краям не обрезается: длина считается как есть', () => {
    const padded = ` ${'a'.repeat(30)} `;

    expect(padded.length).toBe(32);
    expect(invitationTokenIssue(padded)).toBeNull();
  });

  it('у каждой причины свой код', () => {
    expect(invitationTokenIssueCode('empty')).toBe('INVITATION_TOKEN_EMPTY');
    expect(invitationTokenIssueCode('too-short')).toBe('INVITATION_TOKEN_TOO_SHORT');
    expect(invitationTokenIssueCode('too-long')).toBe('INVITATION_TOKEN_TOO_LONG');
  });

  it('у каждой причины свой текст без значения токена (AD-39)', () => {
    const texts = [
      invitationTokenIssueText('empty'),
      invitationTokenIssueText('too-short'),
      invitationTokenIssueText('too-long'),
    ];

    for (const text of texts) {
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toContain(TOKEN_MIN);
    }

    expect(new Set(texts).size).toBe(3);
  });
});

describe('тексты отказов ссылки (AC1, AD-39)', () => {
  it('три кода дают три разных сообщения', () => {
    const texts = [
      invitationLinkText('INVITATION_LINK_UNKNOWN_PATH'),
      invitationLinkText('INVITATION_LINK_NO_TOKEN'),
      invitationLinkText('INVITATION_LINK_INVALID_TOKEN'),
    ];

    for (const text of texts) {
      expect(text.length).toBeGreaterThan(0);
    }

    expect(new Set(texts).size).toBe(3);
  });

  it('ни одно сообщение не содержит значения токена', () => {
    for (const code of [
      'INVITATION_LINK_UNKNOWN_PATH',
      'INVITATION_LINK_NO_TOKEN',
      'INVITATION_LINK_INVALID_TOKEN',
    ] as const) {
      expect(invitationLinkText(code)).not.toContain(TOKEN_MIN);
    }
  });
});

describe('итог разбора для экрана (AC1, AC2)', () => {
  it('валидная ссылка даёт токен и не даёт отказа', () => {
    expect(invitationLinkNotice({ path: 'invite', queryParams: { token: TOKEN_MIN } })).toEqual({
      token: TOKEN_MIN,
      issue: null,
    });
  });

  it('ссылки нет — поле пустое и объяснять нечего', () => {
    expect(invitationLinkNotice(null)).toEqual({ token: '', issue: null });
  });

  it('неверная ссылка не заполняет поле и приносит готовый текст', () => {
    const notice = invitationLinkNotice({ path: 'note/123', queryParams: { token: TOKEN_MIN } });

    expect(notice.token).toBe('');
    expect(notice.issue?.code).toBe('INVITATION_LINK_UNKNOWN_PATH');
    expect(notice.issue?.text).toBe(invitationLinkText('INVITATION_LINK_UNKNOWN_PATH'));
  });

  it('отсутствие токена даёт свой код, а не код неверного пути', () => {
    const notice = invitationLinkNotice({ path: 'invite', queryParams: {} });

    expect(notice.issue?.code).toBe('INVITATION_LINK_NO_TOKEN');
  });
});
