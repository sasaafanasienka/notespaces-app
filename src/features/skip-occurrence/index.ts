/**
 * Публичный API среза `features/skip-occurrence` (E7-S7; AD-24, AD-49, AD-50).
 *
 * Наружу — чистое решение строки, одно действие (постановка `PATCH_OCCURRENCE`
 * через движок) и кнопка. Ни `occurrences`, ни outbox, ни Yjs срез не пишет:
 * проекция — подтверждённое, намерение живёт в очереди (AD-24).
 */

export {
  actionLabelOf,
  describeSkipProblemCode,
  SKIP_OCCURRENCE_STATUSES,
  SKIP_OCCURRENCE_TARGETS,
  SKIP_OCCURRENCE_TEXTS,
  skipOccurrenceAction,
  skipOccurrenceState,
  type SkipOccurrenceInput,
  type SkipOccurrenceStatus,
  type SkipOccurrenceTarget,
  type SkipOccurrenceView,
} from './model/skipOccurrenceState';

export {
  SkipOccurrenceButton,
  type SkipOccurrenceButtonProps,
} from './ui/SkipOccurrenceButton';
