/**
 * Политика перестановки — вариант A (E10-S3, AC1; AD-4, AD-38, AD-43, AD-50).
 *
 * Доказывается таблицей истинности и статическим стражем чистоты: функция не
 * импортирует `yjs`, `realtime` и сущности, не читает документ, не пишет и не
 * бросает. Это единственное место, где решается «можно ли переставлять», поэтому
 * проверять его через дверь записи или экран значило бы доказывать чужой код.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { REORDER_POLICY_REFUSAL_CODES, resolveReorderPolicy } from '../policy';

const POLICY_SOURCE = fileURLToPath(new URL('../policy.ts', import.meta.url));

describe('resolveReorderPolicy: таблица истинности (AC1)', () => {
  it('один клиент и валидный документ: перестановка разрешена, кода нет', () => {
    expect(resolveReorderPolicy({ peerCount: 0, documentValid: true })).toEqual({
      allowed: true,
      code: null,
    });
  });

  it('второй клиент: REORDER_BLOCKED_PEER при валидном документе', () => {
    expect(resolveReorderPolicy({ peerCount: 1, documentValid: true })).toEqual({
      allowed: false,
      code: 'REORDER_BLOCKED_PEER',
    });
    expect(resolveReorderPolicy({ peerCount: 2, documentValid: true })).toEqual({
      allowed: false,
      code: 'REORDER_BLOCKED_PEER',
    });
  });

  it('документ вне схемы: DOCUMENT_SCHEMA_INVALID, даже когда клиент один', () => {
    expect(resolveReorderPolicy({ peerCount: 0, documentValid: false })).toEqual({
      allowed: false,
      code: 'DOCUMENT_SCHEMA_INVALID',
    });
  });

  it('оба нарушения: код первого правила — сначала «есть другой клиент»', () => {
    // Порядок не косметика: пользователь обязан увидеть причину, которая исчезнет
    // вместе с уходом соседа, а не «документ вне схемы» (AC1, Design Notes).
    expect(resolveReorderPolicy({ peerCount: 1, documentValid: false })).toEqual({
      allowed: false,
      code: 'REORDER_BLOCKED_PEER',
    });
    expect(resolveReorderPolicy({ peerCount: 5, documentValid: false })).toEqual({
      allowed: false,
      code: 'REORDER_BLOCKED_PEER',
    });
  });

  it('полная таблица: четыре исхода и ровно два кода', () => {
    const outcomes = [];

    for (const peerCount of [0, 1, 2]) {
      for (const documentValid of [true, false]) {
        outcomes.push(resolveReorderPolicy({ peerCount, documentValid }));
      }
    }

    expect(outcomes).toEqual([
      { allowed: true, code: null },
      { allowed: false, code: 'DOCUMENT_SCHEMA_INVALID' },
      { allowed: false, code: 'REORDER_BLOCKED_PEER' },
      { allowed: false, code: 'REORDER_BLOCKED_PEER' },
      { allowed: false, code: 'REORDER_BLOCKED_PEER' },
      { allowed: false, code: 'REORDER_BLOCKED_PEER' },
    ]);
    expect(new Set(outcomes.map((outcome) => outcome.code))).toEqual(
      new Set([null, 'DOCUMENT_SCHEMA_INVALID', 'REORDER_BLOCKED_PEER']),
    );
  });

  it('отрицательное и нечисловое число клиентов трактуются как «никого»', () => {
    // Дефект вызывающего не должен запирать единственного участника навсегда:
    // неизвестное не маппится в известное, но и не блокирует правку (AD-38).
    expect(resolveReorderPolicy({ peerCount: -1, documentValid: true }).allowed).toBe(true);
    expect(resolveReorderPolicy({ peerCount: Number.NaN, documentValid: true }).allowed).toBe(
      true,
    );
  });

  it('allowed: true ничего не пишет и не бросает: решение, а не действие', () => {
    const input = { peerCount: 0, documentValid: true };

    expect(() => resolveReorderPolicy(input)).not.toThrow();
    expect(resolveReorderPolicy(input)).toEqual(resolveReorderPolicy(input));
    // Вход не меняется: политика не «правит» переданные значения.
    expect(input).toEqual({ peerCount: 0, documentValid: true });
  });
});

describe('политика чистая и не знает движка (AC1; AD-50)', () => {
  it('не импортирует yjs, realtime, entities и не читает документ', () => {
    const source = readFileSync(POLICY_SOURCE, 'utf8');

    expect(source).not.toContain("from 'yjs'");
    expect(source).not.toContain('@/shared/lib/realtime');
    expect(source).not.toContain('@/entities');
    expect(source).not.toContain('Y.Doc');
    expect(source).not.toContain('applyUpdate');
    expect(source).not.toContain('transact(');
  });

  it('кодов отказа ровно два, и оба названы контрактом (AD-38)', () => {
    expect(REORDER_POLICY_REFUSAL_CODES).toEqual([
      'REORDER_BLOCKED_PEER',
      'DOCUMENT_SCHEMA_INVALID',
    ]);
  });
});
