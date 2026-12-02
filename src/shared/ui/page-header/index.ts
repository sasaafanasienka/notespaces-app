/**
 * Публичный API среза общей шапки (CAP-1, CAP-2; header-contract.md).
 *
 * Наружу уходят ровно две вещи: разметка шапки (тупая — данные и действия
 * приходят пропсами) и правило «история или fallback» для «назад». Второго
 * способа нарисовать верх страницы в приложении нет.
 */
export { PageHeader, PAGE_HEADER_TEST_IDS } from './PageHeader';
export type { PageHeaderProps } from './PageHeader';
export { usePageBack } from './usePageBack';
export type { PageBackInput } from './usePageBack';
