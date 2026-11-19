import { describe, expect, it } from 'vitest';

import { resolvePopoverPosition } from '../position';

const viewport = { width: 400, height: 800 };
const menu = { width: 200, height: 120 };

describe('позиция поповера', () => {
  it('по умолчанию открывается вниз под якорем', () => {
    const result = resolvePopoverPosition({
      anchor: { x: 180, y: 100, width: 40, height: 40 },
      menu,
      viewport,
    });

    expect(result.placement).toBe('bottom');
    expect(result.top).toBe(146);
    expect(result.left).toBe(20);
    // Центр якоря 200 − left 20 = 180; зажат в [16, 184].
    expect(result.arrowOffset).toBe(180);
  });

  it('переворачивается вверх, если снизу не помещается', () => {
    const result = resolvePopoverPosition({
      anchor: { x: 180, y: 640, width: 40, height: 40 },
      menu,
      viewport,
    });

    expect(result.placement).toBe('top');
    expect(result.top).toBe(514);
  });

  it('учитывает зарезервированную полосу таб-бара', () => {
    const result = resolvePopoverPosition({
      anchor: { x: 180, y: 560, width: 40, height: 40 },
      menu,
      viewport,
      reservedBottom: 100,
    });

    expect(result.placement).toBe('top');
  });

  it('прижимает к правому краю и caret внутрь меню', () => {
    const result = resolvePopoverPosition({
      anchor: { x: 360, y: 100, width: 32, height: 32 },
      menu,
      viewport,
    });

    expect(result.left).toBe(viewport.width - menu.width - 12);
    // Центр якоря правее меню — caret у правого inset.
    expect(result.arrowOffset).toBe(menu.width - 16);
  });

  it('если не помещается никуда — берёт сторону с большим запасом', () => {
    const result = resolvePopoverPosition({
      anchor: { x: 100, y: 300, width: 40, height: 40 },
      menu: { width: 200, height: 700 },
      viewport,
    });

    expect(result.placement).toBe('bottom');
    expect(result.top).toBe(88);
  });
});
