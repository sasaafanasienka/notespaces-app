import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';

import { formatWorkspaceMembers } from '../membersSummary';

/** Участник для теста: порядок в массиве намеренно не совпадает с порядком вывода. */
const member = (userId: string, email: string, role: 'OWNER' | 'MEMBER') => ({
  userId,
  email,
  role,
});

describe('подпись участников строки области', () => {
  it('у личной области участник один — You', () => {
    expect(
      formatWorkspaceMembers({ kind: 'personal', members: [], currentUserId: 'u1' }),
    ).toBe(COPY.workspaces.membersYou);
  });

  it('без прочитанных участников подписи нет', () => {
    expect(
      formatWorkspaceMembers({ kind: 'shared', members: [], currentUserId: 'u1' }),
    ).toBeNull();
  });

  it('владелец первый, затем You, затем остальные по алфавиту', () => {
    const members = [
      member('u3', 'zoe@example.com', 'MEMBER'),
      member('u1', 'me@example.com', 'MEMBER'),
      member('u2', 'owner@example.com', 'OWNER'),
    ];

    expect(
      formatWorkspaceMembers({ kind: 'shared', members, currentUserId: 'u1' }),
    ).toBe(`owner@example.com, ${COPY.workspaces.membersYou} ${COPY.workspaces.membersAndMore(1)}`);
  });

  it('если владелец — текущий пользователь, You всё равно первый', () => {
    const members = [
      member('u2', 'b@example.com', 'MEMBER'),
      member('u1', 'me@example.com', 'OWNER'),
      member('u3', 'a@example.com', 'MEMBER'),
    ];

    expect(
      formatWorkspaceMembers({ kind: 'shared', members, currentUserId: 'u1' }),
    ).toBe(`${COPY.workspaces.membersYou}, a@example.com ${COPY.workspaces.membersAndMore(1)}`);
  });

  it('из двух участников подпись через and, без счётчика', () => {
    const members = [
      member('u1', 'me@example.com', 'OWNER'),
      member('u2', 'b@example.com', 'MEMBER'),
    ];

    expect(
      formatWorkspaceMembers({ kind: 'shared', members, currentUserId: 'u1' }),
    ).toBe(`${COPY.workspaces.membersYou} ${COPY.workspaces.membersAnd} b@example.com`);
  });
});
