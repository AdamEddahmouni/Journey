import { describe, expect, it } from 'vitest';
import {
  KEYBOARD_PROTOCOL_EVALUATION,
  KEYBOARD_PRESS_KEYS,
  keyboardPressPolicy,
  keyboardPressStepSchema,
  supportsKeyboardPress,
} from './keyboard.js';

const base = {
  id: 'step-006',
  action: 'press' as const,
  target: { strategy: 'label' as const, name: 'New todo' },
};

describe('keyboard press prototype (ADR 0005)', () => {
  it('accepts a closed key set with a mandatory grounded target', () => {
    expect(KEYBOARD_PRESS_KEYS).toEqual([
      'Enter',
      'Escape',
      'Space',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
    ]);
    expect(keyboardPressStepSchema.safeParse({ ...base, key: 'Enter' }).success).toBe(true);
    expect(keyboardPressStepSchema.safeParse({ ...base, key: 'Tab' }).success).toBe(false);
    expect(keyboardPressStepSchema.safeParse({ ...base, key: 'Delete' }).success).toBe(false);
    expect(
      keyboardPressStepSchema.safeParse({ ...base, key: 'Enter', target: undefined }).success,
    ).toBe(false);
  });

  it('never presses a sensitive field', () => {
    expect(keyboardPressPolicy({ key: 'Enter', role: 'textbox', sensitive: true }).allowed).toBe(
      false,
    );
  });

  it('treats Enter as a potential submission', () => {
    expect(
      keyboardPressPolicy({
        key: 'Enter',
        role: 'textbox',
        submitter: { name: 'Send message', consequential: true },
      }).allowed,
    ).toBe(false);
    expect(
      keyboardPressPolicy({
        key: 'Enter',
        role: 'textbox',
        submitter: { name: 'Send message', consequential: true },
        allowConsequential: true,
      }).allowed,
    ).toBe(true);
    expect(keyboardPressPolicy({ key: 'Enter', role: 'textbox' }).allowed).toBe(true);
  });

  it('restricts arrows and Space to the roles where they are documented', () => {
    expect(keyboardPressPolicy({ key: 'ArrowRight', role: 'slider' }).allowed).toBe(true);
    expect(keyboardPressPolicy({ key: 'ArrowRight', role: 'tablist' }).allowed).toBe(true);
    expect(keyboardPressPolicy({ key: 'ArrowRight', role: 'textbox' }).allowed).toBe(false);
    expect(keyboardPressPolicy({ key: 'ArrowRight', role: 'generic' }).allowed).toBe(false);
    expect(keyboardPressPolicy({ key: 'Space', role: 'checkbox' }).allowed).toBe(true);
    expect(keyboardPressPolicy({ key: 'Space', role: 'textbox' }).allowed).toBe(false);
  });

  it('lets Escape dismiss anything but never confirm', () => {
    for (const role of ['dialog', 'menu', 'textbox', 'button']) {
      expect(keyboardPressPolicy({ key: 'Escape', role }).allowed).toBe(true);
    }
  });

  it('records the compatibility facts instead of assuming them', () => {
    expect(supportsKeyboardPress(1)).toBe(false);
    expect(supportsKeyboardPress(2)).toBe(true);
    expect(KEYBOARD_PROTOCOL_EVALUATION.writesSchemaV1).toBe(false);
    expect(KEYBOARD_PROTOCOL_EVALUATION.readsSchemaV1).toBe(true);
  });
});
