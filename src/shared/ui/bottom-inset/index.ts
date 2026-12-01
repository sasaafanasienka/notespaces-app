export {
  AppBottomInsetProvider,
  AppBottomPadded,
  useAppBottomInset,
  useAppScrollPaddingBottom,
  useReportAppBottomInset,
} from './AppBottomInset';
/**
 * Наружу — только контейнер: правило отступа (`editorClearance`) и подписка на
 * клавиатуру (`useKeyboardVisible`) — его внутреннее устройство. Второй
 * потребитель, если появится, импортирует их по пути среза, а публичный API
 * останется без «запаса» (AD-50).
 */
export { EditorBottomPadded } from './EditorBottomPadded';
