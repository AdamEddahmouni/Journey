import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const backdropScript = readFileSync(new URL('./overlay-backdrop.ps1', import.meta.url), 'utf8');
const checkScript = readFileSync(new URL('../check-overlay-capture.mjs', import.meta.url), 'utf8');

describe('overlay capture backdrop z-order', () => {
  it('keeps the backdrop topmost directly behind the shipping overlay', () => {
    // A normal backdrop can be covered between captures, so once its handle
    // exists it becomes topmost and is inserted directly below the overlay.
    expect(backdropScript).toContain('[long]$BelowHwnd = 0');
    const shown = backdropScript.slice(backdropScript.indexOf('$form.Add_Shown({'));
    expect(shown).toContain('$form.TopMost = $true');
    expect(shown).toContain('if ($BelowHwnd -ne 0)');
    expect(shown).toContain('SetWindowPos($form.Handle, [IntPtr]$BelowHwnd, 0, 0, 0, 0, 0x0013)');
  });

  it('passes the shipping overlay handle to the backdrop', () => {
    expect(checkScript).toMatch(/-BelowHwnd',\s*String\(overlay\.hwnd\)/);
  });
});
