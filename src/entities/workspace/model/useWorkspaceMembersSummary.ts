import { useEffect, useState } from 'react';

import {
  createWorkspaceMemberOperations,
  type WorkspaceSessionAuth,
} from './workspaceApi';

/**
 * Сводка участников для строки списка областей.
 *
 * Почему не `useWorkspaceMembers`. Тот контроллер — секция настроек: он держит
 * удаление, запреты и отказы. Списку нужны только почты и роли, поэтому здесь
 * один `GET /workspaces/{id}/members` без мутаций и без состояния секции.
 *
 * Почему хук, а не чтение в модели экрана. Список областей приходит без
 * участников (в контракте у `Workspace` есть только `ownerId`), а `pages` не
 * имеют права ходить в `shared/api`. Срез `entities/workspace` — единственная
 * дверь к этому чтению.
 */
export type WorkspaceMemberSummary = {
  readonly userId: string;
  readonly email: string;
  readonly role: string;
};

export type UseWorkspaceMembersSummaryOptions = {
  readonly auth: WorkspaceSessionAuth;
  /** `false` — у личной области участников нет, запрос не нужен. */
  readonly enabled: boolean;
};

export function useWorkspaceMembersSummary(
  workspaceId: string,
  options: UseWorkspaceMembersSummaryOptions,
): readonly WorkspaceMemberSummary[] {
  const [members, setMembers] = useState<readonly WorkspaceMemberSummary[]>([]);

  useEffect(() => {
    if (!options.enabled) {
      setMembers([]);
      return;
    }

    let disposed = false;
    const operations = createWorkspaceMemberOperations({ auth: options.auth });

    void operations
      .listMembers(workspaceId)
      .then((result) => {
        if (disposed || !result.applied) return;

        setMembers(
          result.page.items.map((item) => ({
            userId: item.userId,
            email: item.email,
            role: String(item.role),
          })),
        );
      })
      .catch(() => {
        // Сводка — не критичное чтение: без неё строка остаётся без подписи
        // участников, а не показывает выдуманный состав.
      });

    return () => {
      disposed = true;
    };
  }, [workspaceId, options.auth, options.enabled]);

  return members;
}
