import { describe, expect, it } from 'vitest';

import { buildPopoverBubblePath, bubbleOuterHeight } from '../bubblePath';

const caret = { width: 16, height: 8 };

describe('buildPopoverBubblePath', () => {
  it('один замкнутый path с caret сверху (placement=bottom)', () => {
    const d = buildPopoverBubblePath({
      width: 120,
      contentHeight: 40,
      radius: 16,
      caret,
      placement: 'bottom',
      arrowOffset: 60,
    });

    expect(d.startsWith('M ')).toBe(true);
    expect(d.endsWith('Z')).toBe(true);
    // Tip у верхней кромки (inset 0.5).
    expect(d).toContain('L 60 0.5');
    // Ровно один Z — один контур.
    expect(d.match(/Z/g)).toHaveLength(1);
  });

  it('caret снизу при placement=top', () => {
    const d = buildPopoverBubblePath({
      width: 120,
      contentHeight: 40,
      radius: 16,
      caret,
      placement: 'top',
      arrowOffset: 60,
    });

    const total = bubbleOuterHeight(40, caret.height);
    expect(d).toContain(`L 60 ${total - 0.5}`);
  });

  it('не даёт caret врезаться в скругление', () => {
    const d = buildPopoverBubblePath({
      width: 100,
      contentHeight: 40,
      radius: 16,
      caret,
      placement: 'bottom',
      arrowOffset: 0,
    });

    // minTip = inset + r + half + 1 = 0.5 + 16 + 8 + 1 = 25.5
    expect(d).toContain('L 25.5 0.5');
  });
});
