/**
 * Публичный API страницы `pages/notes-list` (E2-S7, E8-S7; AD-50).
 *
 * Наружу — экран и правила скоупа: маршрут `app` собирает папку из пути и
 * параметров, а нижний бар спрашивает, в какой папке создавать заметку и
 * открывать настройки области. Все переводы живут в `model/folderRoute.ts`,
 * поэтому «где мы» решается одним способом и проверяется без рендера. Второго
 * словаря `testID` нет: страница, тест и статический страж читают литералы
 * страницы.
 */

export {
  folderFromRouteParams,
  folderKindFromDirectory,
  isNotesFolderPath,
  resolveBarFolderId,
  resolveCreateFolderAvailability,
  resolveCreateFolderId,
  resolveFolderState,
  resolveNotesScopeId,
  resolveNotesWorkspaceStatus,
  resolveScreenFolderState,
  routeParamValue,
  showsCreateAction,
  workspaceIdFromPath,
  type CreateFolderAvailability,
  type FolderLifecycleEntries,
  type FolderLifecycleEntry,
  type NotesFolder,
  type NotesFolderKind,
  type NotesFolderState,
  type NotesScopeMode,
} from './model/folderRoute';
export { NotesListPage, type NotesListPageProps } from './ui/NotesListPage';
