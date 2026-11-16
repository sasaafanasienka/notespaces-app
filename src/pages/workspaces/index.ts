/**
 * Публичный API страницы `pages/workspaces` (E8-S1, AC7, AC8; AD-50).
 *
 * Наружу — экран и чистые решения о его состоянии: маршрут `app` монтирует
 * страницу, тесты проверяют `workspacesScreenState` без рендера. Второго
 * словаря `testID` нет: страница, тест и статический страж читают
 * `WORKSPACES_SCREEN_TEST_IDS` и `WORKSPACES_SCREEN_REQUIRED_TEST_IDS`.
 */

export {
  WORKSPACES_SCREEN_REQUIRED_TEST_IDS,
  WORKSPACES_SCREEN_TEST_IDS,
  WORKSPACES_SCREEN_TEXTS,
  workspacesScreenState,
  type WorkspacesScreenCreateView,
  type WorkspacesScreenInput,
  type WorkspacesScreenKind,
  type WorkspacesScreenRow,
  type WorkspacesScreenView,
} from './model/workspacesScreenState';

export { WorkspacesPage } from './ui/WorkspacesPage';
