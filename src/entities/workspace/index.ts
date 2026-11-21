/**
 * Публичный API среза `entities/workspace` (E2-S3, E8-S1; AD-10, AD-11, AD-38,
 * AD-50, AD-51).
 *
 * Срез отвечает на три вопроса и не смешивает их:
 * - «в каком workspace живут заметки этого пользователя и можно ли их читать» —
 *   `useActiveWorkspace` и движок проекции (E2-S3);
 * - «какие workspace'и вообще доступны, что в них можно делать и как создать
 *   общую область» — `useWorkspaceList`, `useCreateWorkspace`,
 *   `workspaceCapabilities` (E8-S1);
 * - «какой workspace выбрал пользователь» — `useWorkspaceSelection` и
 *   `resolveActiveWorkspace` (E8-S6).
 *
 * Выбор — эфемерное состояние процесса (AD-41), а не серверные данные: его нет
 * ни в SQLite, ни в `ProjectionSnapshot`, и переключение ничего не сбрасывает
 * (AD-24, AD-37).
 *
 * Движки (`shared/lib/sync`, `shared/api`) остаются внутренними: страница не
 * имеет права импортировать `shared/lib` (Steiger `local/pages-no-shared-lib`), а
 * второй точки чтения workspace в приложении быть не должно (AD-41).
 *
 * Чего здесь нет и почему: кэша списка (AD-51 — читается заново при каждом
 * монтировании), действий над `PERSONAL` (AD-10 — их не существует, а не
 * «спрятаны»), записи в SQLite (список и creation живут в React-состоянии).
 */

export {
  createInitialActiveWorkspaceView,
  isProjectionEnabled,
  PROJECTION_ENABLED_SESSION_STATE,
  shouldResetProjection,
  toActiveWorkspaceView,
} from './model/activeWorkspaceState';
export type { ToActiveWorkspaceViewInput } from './model/activeWorkspaceState';
export {
  getWorkspaceSelection,
  resetWorkspaceSelection,
  selectWorkspace,
  subscribeWorkspaceSelection,
  type WorkspaceSelection,
} from './model/activeWorkspaceSelection';
export {
  knownWorkspaceCandidates,
  personalWorkspaceCandidateId,
  reconcileWorkspaceSelection,
  resolveActiveWorkspace,
  workspaceCandidates,
  type ActiveWorkspace,
  type ActiveWorkspaceCandidate,
  type ActiveWorkspaceKind,
  type ActiveWorkspaceLifecycle,
  type ResolveActiveWorkspaceInput,
} from './model/activeWorkspaceResolve';
export { useWorkspaceSelection } from './model/useWorkspaceSelection';
export { getProjectionRefresher, resetProjectionRefresher } from './model/projection';
export { deviceAppState } from './model/deviceAppState';
export { useActiveWorkspace } from './model/useActiveWorkspace';
export {
  canStartWorkspaceMutation,
  createWorkspaceCreateController,
  createWorkspaceIntent,
  useCreateWorkspace,
  WORKSPACE_MUTATION_SESSION_STATE,
  WORKSPACE_NAME_MAX_LENGTH,
  WORKSPACE_NAME_MIN_LENGTH,
  workspaceCreateAvailability,
  workspaceNameIssue,
  type CreateWorkspaceResultView,
  type UseCreateWorkspaceOptions,
  type WorkspaceCreateController,
  type WorkspaceCreateControllerDeps,
  type WorkspaceCreateIntent,
  type WorkspaceCreatePhase,
  type WorkspaceCreateView,
  type WorkspaceNameIssue,
} from './model/useCreateWorkspace';
export {
  createAppWorkspaceDirectoryController,
  createWorkspaceDirectoryController,
  toWorkspaceDirectoryInputs,
  toWorkspaceNames,
  useWorkspaceDirectory,
  type UseWorkspaceDirectoryOptions,
  type WorkspaceDirectoryController,
  type WorkspaceDirectoryControllerDeps,
  type WorkspaceDirectoryResult,
  type WorkspaceDirectorySourceRow,
  type WorkspaceDirectoryView,
  type WorkspaceNames,
} from './model/useWorkspaceDirectory';
export {
  createWorkspaceListController,
  useWorkspaceList,
  type UseWorkspaceListOptions,
  type WorkspaceListController,
  type WorkspaceListControllerDeps,
  type WorkspaceListResultView,
} from './model/useWorkspaceList';
export {
  createWorkspaceApiClient,
  createInvitationAcceptOperations,
  createWorkspaceInvitationOperations,
  createWorkspaceLifecycleOperations,
  createWorkspaceMemberOperations,
  createWorkspaceOperations,
  type WorkspaceApiOptions,
  type WorkspaceInvitationAcceptOperations,
  type WorkspaceInvitationOperations,
  type WorkspaceLifecycleOperations,
  type WorkspaceMemberOperations,
  type WorkspaceOperations,
  type WorkspaceSessionAuth,
} from './model/workspaceApi';
export {
  isSupportedWorkspace,
  workspaceCapabilities,
  type WorkspaceCapabilities,
  type WorkspaceCapabilityInput,
  type WorkspaceCapabilityKind,
  type WorkspaceCapabilityRole,
  type WorkspaceUnsupportedField,
} from './model/workspaceCapabilities';
export {
  buildWorkspaceListState,
  describeWorkspaceListFailure,
  type WorkspaceListFailure,
  type WorkspaceListFailureKind,
  type WorkspaceListInput,
  type WorkspaceListPhase,
  type WorkspaceListState,
  type WorkspaceRow,
} from './model/workspaceListState';
export {
  blockedFailure,
  buildWorkspaceSettingsState,
  describeWorkspaceSettingsFailure,
  WORKSPACE_SETTINGS_REASONS,
  type WorkspaceLifecycle,
  type WorkspaceSettingsActions,
  type WorkspaceSettingsFailure,
  type WorkspaceSettingsFailureKind,
  type WorkspaceSettingsInput,
  type WorkspaceSettingsPending,
  type WorkspaceSettingsPhase,
  type WorkspaceSettingsState,
} from './model/workspaceSettingsState';
export {
  createWorkspaceSettingsController,
  useWorkspaceSettings,
  type UseWorkspaceSettingsOptions,
  type WorkspaceSettingsController,
  type WorkspaceSettingsControllerDeps,
  type WorkspaceSettingsResultView,
} from './model/useWorkspaceSettings';
export {
  blockedMembersFailure,
  buildWorkspaceMembersState,
  canRemoveMember,
  describeWorkspaceMembersFailure,
  memberBlockText,
  WORKSPACE_MEMBERS_REASONS,
  type CanRemoveMemberInput,
  type CanRemoveMemberResult,
  type WorkspaceMemberBlockReason,
  type WorkspaceMemberRowView,
  type WorkspaceMembersFailure,
  type WorkspaceMembersFailureKind,
  type WorkspaceMembersFailureScope,
  type WorkspaceMembersInput,
  type WorkspaceMembersPhase,
  type WorkspaceMembersState,
  type WorkspaceMembersWorkspace,
} from './model/membersState';
export {
  createWorkspaceMembersController,
  useWorkspaceMembers,
  type UseWorkspaceMembersOptions,
  type WorkspaceMembersContext,
  type WorkspaceMembersController,
  type WorkspaceMembersControllerDeps,
  type WorkspaceMembersResultView,
} from './model/useWorkspaceMembers';
export {
  useWorkspaceMembersSummary,
  type UseWorkspaceMembersSummaryOptions,
  type WorkspaceMemberSummary,
} from './model/useWorkspaceMembersSummary';
export {
  invitationEmailIssue,
  INVITATION_EMAIL_MAX_LENGTH,
  INVITATION_EMAIL_MIN_LENGTH,
  type InvitationEmailIssue,
} from './model/invitationEmail';
export {
  blockedInvitationsFailure,
  buildWorkspaceInvitationsState,
  createInvitationIntent,
  describeWorkspaceInvitationsFailure,
  invitationEmailIssueCode,
  invitationEmailIssueText,
  invitationStatusLabel,
  WORKSPACE_INVITATIONS_REASONS,
  type WorkspaceInvitationIntent,
  type WorkspaceInvitationRowView,
  type WorkspaceInvitationStatus,
  type WorkspaceInvitationsFailure,
  type WorkspaceInvitationsFailureKind,
  type WorkspaceInvitationsFailureScope,
  type WorkspaceInvitationsInput,
  type WorkspaceInvitationsPhase,
  type WorkspaceInvitationsState,
} from './model/invitationsState';
export {
  createWorkspaceInvitationsController,
  useWorkspaceInvitations,
  type UseWorkspaceInvitationsOptions,
  type UseWorkspaceInvitationsResult,
  type WorkspaceInvitationsController,
  type WorkspaceInvitationsControllerDeps,
} from './model/useWorkspaceInvitations';
export {
  invitationLinkNotice,
  invitationLinkText,
  invitationTokenIssue,
  invitationTokenIssueCode,
  invitationTokenIssueText,
  INVITATION_LINK_PATH,
  INVITATION_TOKEN_MAX_LENGTH,
  INVITATION_TOKEN_MIN_LENGTH,
  parseInvitationLink,
  type InvitationLinkCode,
  type InvitationLinkInput,
  type InvitationLinkNotice,
  type InvitationLinkResult,
  type InvitationLinkValue,
  type InvitationTokenIssue,
} from './model/invitationLink';
export {
  blockedAcceptFailure,
  buildInvitationAcceptState,
  describeAcceptInvitationFailure,
  invalidTokenFailure,
  invitationRoleLabel,
  isKnownInvitationRole,
  INVITATION_ACCEPT_NEEDS_NETWORK,
  type AcceptedInvitationView,
  type InvitationAcceptFailure,
  type InvitationAcceptFailureKind,
  type InvitationAcceptInput,
  type InvitationAcceptPhase,
  type InvitationAcceptRole,
  type InvitationAcceptState,
} from './model/invitationAcceptState';
export {
  createAcceptInvitationController,
  useAcceptInvitation,
  type AcceptInvitationController,
  type AcceptInvitationControllerDeps,
  type UseAcceptInvitationOptions,
  type UseAcceptInvitationResult,
} from './model/useAcceptInvitation';
export type {
  ActiveWorkspaceAuth,
  ActiveWorkspaceResult,
  ActiveWorkspaceStatus,
  ActiveWorkspaceView,
  UseActiveWorkspaceOptions,
} from './model/types';
