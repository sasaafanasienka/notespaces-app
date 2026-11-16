/**
 * Публичный API страницы `pages/invitation-accept` (E8-S5, AC8; AD-50).
 *
 * Наружу — экран и чистые решения о его состоянии: маршрут `app` монтирует
 * страницу, тесты проверяют `invitationAcceptScreenState` без рендера. Второго
 * словаря `testID` нет: страница, тест и статический страж читают
 * `INVITATION_ACCEPT_SCREEN_TEST_IDS` и `INVITATION_ACCEPT_SCREEN_REQUIRED_TEST_IDS`.
 */

export {
  INVITATION_ACCEPT_SCREEN_REQUIRED_TEST_IDS,
  INVITATION_ACCEPT_SCREEN_TEST_IDS,
  INVITATION_ACCEPT_SCREEN_TEXTS,
  invitationAcceptScreenState,
  type InvitationAcceptAcceptedView,
  type InvitationAcceptLinkIssue,
  type InvitationAcceptNotice,
  type InvitationAcceptScreenInput,
  type InvitationAcceptScreenView,
  type InvitationAcceptSubmitView,
} from './model/invitationAcceptScreenState';

export {
  InvitationAcceptPage,
  type InvitationAcceptPageProps,
} from './ui/InvitationAcceptPage';
