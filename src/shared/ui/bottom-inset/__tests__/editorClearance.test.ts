/**
 * Нижний отступ области редактора (CAP-2, CAP-3).
 *
 * Проверяется чистая функция: правило «клавиатура видна → 0, иначе высота бара»
 * — решение, а не измерение, поэтому оно проверяется без React, без WebView и
 * без устройства (NFR2). Обвязка (`EditorBottomPadded`) только передаёт ей два
 * факта: высоту бара из `AppBottomInset` и видимость клавиатуры из `Keyboard`.
 */

import { describe, expect, it } from 'vitest';

import { resolveEditorBottomClearance } from '../editorClearance';

const BAR = 96;

describe('запас под плавающую нижнюю навигацию', () => {
  it('клавиатура закрыта — отступ равен высоте бара (BAR_VISIBLE)', () => {
    expect(resolveEditorBottomClearance({ keyboardVisible: false, appBottomInset: BAR })).toBe(BAR);
  });

  it('клавиатура открыта — отступ нулевой: её уже поднимает KeyboardAvoidingView (KEYBOARD_OPEN)', () => {
    expect(resolveEditorBottomClearance({ keyboardVisible: true, appBottomInset: BAR })).toBe(0);
  });

  it('бара нет — отступа нет', () => {
    expect(resolveEditorBottomClearance({ keyboardVisible: false, appBottomInset: 0 })).toBe(0);
  });

  it('дробная и отрицательная высота не дают отрицательного отступа', () => {
    expect(resolveEditorBottomClearance({ keyboardVisible: false, appBottomInset: 96.4 })).toBe(96);
    expect(resolveEditorBottomClearance({ keyboardVisible: false, appBottomInset: -12 })).toBe(0);
  });
});
