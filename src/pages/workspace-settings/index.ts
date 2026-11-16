/**
 * Публичный API страницы `pages/workspace-settings` (E8-S2, AC9; AD-50).
 *
 * Наружу — экран и чистые решения о его состоянии: маршрут `app` монтирует
 * страницу, тесты проверяют `workspaceSettingsScreenState` без рендера. Второго
 * словаря `testID` нет: страница, тест и статический страж читают
 * `WORKSPACE_SETTINGS_SCREEN_TEST_IDS` и `WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS`.
 */

export {
  invitationsSectionState,
  membersSectionState,
  WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS,
  WORKSPACE_SETTINGS_SCREEN_TEST_IDS,
  WORKSPACE_SETTINGS_SCREEN_TEXTS,
  workspaceSettingsScreenState,
  type WorkspaceInvitationsScreenRow,
  type WorkspaceInvitationsSectionInput,
  type WorkspaceInvitationsSectionView,
  type WorkspaceMembersScreenRow,
  type WorkspaceMembersSectionInput,
  type WorkspaceMembersSectionView,
  type WorkspaceSettingsScreenDeleteView,
  type WorkspaceSettingsScreenInput,
  type WorkspaceSettingsScreenInvitationsSection,
  type WorkspaceSettingsScreenKind,
  type WorkspaceSettingsScreenMembersSection,
  type WorkspaceSettingsScreenRenameView,
  type WorkspaceSettingsScreenRestoreView,
  type WorkspaceSettingsScreenView,
} from './model/workspaceSettingsScreenState';

export {
  WorkspaceSettingsPage,
  type WorkspaceSettingsPageProps,
} from './ui/WorkspaceSettingsPage';
