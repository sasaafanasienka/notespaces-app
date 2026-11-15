/**
 * Публичный API среза `entities/occurrence` (E7-S4, AC4, AC7; AD-20, AD-50).
 *
 * Наружу уходит одна чистая модель: какой `checked` авторитетен для пары «тип
 * заметки + вид расписания», как собрать строки чек-листа из пунктов документа и
 * карты overlay, как получить полную карту после переключения и какие ключи
 * overlay не соответствуют ни одному пункту. Ни Yjs, ни SQL, ни очереди здесь нет:
 * документ читает контентный слой, команду ставит `sync`, а модель только
 * применяет правило AD-20 к тому, что ей дали.
 *
 * Почему срез существует до своего экрана. Модель — не UI: её потребитель
 * появляется в E7-S7 (экран occurrence), но правило авторитета обязано быть
 * объявлено там, где ему место по AD-50, — на слое сущности, а не в движке и не в
 * странице. Слияние со страницей запрещено: страница не импортирует движки и не
 * решает, что авторитетно.
 */

export {
  CHECKLIST_AUTHORITIES,
  CHECKLIST_NOTE_TYPES,
  CHECKLIST_SCHEDULE_KINDS,
  nextChecklistState,
  resolveChecklistAuthority,
  resolveOccurrenceChecklist,
  unknownItemIds,
  type ChecklistAuthority,
  type OccurrenceChecklistItem,
  type OccurrenceChecklistRow,
  type ResolveOccurrenceChecklistInput,
} from './model/occurrenceChecklist';
