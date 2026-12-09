import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCROLLER_FONTS } from '../src/app/assets/scrollerBitmapFont.js';
import { APP_VERSION } from '../src/shared/types.js';

const SCROLL_TEXT =
  '   CONVERSATION MANAGER   ***   BY MICHAEL NIOTIS   ***   GITHUB.COM/MICHAELNIOTIS/ANTIGRAVITY-CONVERSATION-MANAGER   ***   ANTIGRAVITY VAULT & SQLITE ORGANIZER   ';

describe('Scroller bitmap fonts & version parity', () => {
  it('provides glyphs for every non-space character in SCROLL_TEXT across both bitmap fonts', () => {
    const uniqueChars = Array.from(new Set(SCROLL_TEXT.replace(/\s+/g, '').split('')));
    const bitmapFonts = SCROLLER_FONTS.filter((f) => f.id !== 'chrome-vector');
    expect(bitmapFonts).toHaveLength(2);

    for (const font of bitmapFonts) {
      expect(font.dataUrl).toMatch(/^data:image\/png;base64,/);
      expect(font.glyphMap).toBeDefined();
      for (const ch of uniqueChars) {
        expect(font.glyphMap?.[ch.toUpperCase()], `${font.id} missing "${ch}"`).toBeDefined();
      }
    }
  });

  it('keeps APP_VERSION aligned with package.json and plugin/plugin.json', () => {
    const root = path.resolve(process.cwd());
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      version: string;
    };
    const plugin = JSON.parse(
      fs.readFileSync(path.join(root, 'plugin', 'plugin.json'), 'utf8'),
    ) as { version: string };
    expect(pkg.version).toBe(APP_VERSION);
    expect(plugin.version).toBe(APP_VERSION);
  });
});
