import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Cascade guard for `globals.css`.
 *
 * Everything in that file is unlayered, and Tailwind's utilities live in
 * `@layer utilities`. Unlayered declarations beat layered ones regardless of
 * specificity, so any property this file sets on a shared class silently
 * overrides the corresponding Tailwind utility everywhere that class is used.
 *
 * That is fine for properties no utility competes for (font-family here,
 * letter-spacing, the bevel borders). It is not fine for `font-size`: a floor
 * added to `.hud` collapsed the entire HUD type scale — `text-2xl` on the
 * wordmark and `text-lg` on every heading stopped applying, and because `em` in
 * a `font-size` resolves against the parent, headings and chrome converged on
 * one size. Nothing failed; it just looked wrong.
 *
 * Moving the rule into a layer does not fix it either — `utilities` would then
 * win and the floor would apply never. So the rule is: no `font-size` in this
 * file outside a layer.
 */

const CSS = readFileSync(fileURLToPath(new URL('./globals.css', import.meta.url)), 'utf8');

/** Strip comments, then every `@layer …{…}` block, leaving unlayered rules. */
function unlayered(css: string): string {
  let out = css.replace(/\/\*[\s\S]*?\*\//g, '');

  for (;;) {
    const at = out.search(/@layer[^{;]*\{/);
    if (at === -1) break;
    const open = out.indexOf('{', at);
    let depth = 0;
    let close = -1;
    for (let i = open; i < out.length; i++) {
      if (out[i] === '{') depth++;
      else if (out[i] === '}' && --depth === 0) {
        close = i;
        break;
      }
    }
    if (close === -1) break;
    out = out.slice(0, at) + out.slice(close + 1);
  }
  return out;
}

describe('globals.css cascade', () => {
  it('sets no font-size outside a layer, where it would beat every text-* utility', () => {
    const declarations = unlayered(CSS).match(/(^|[;{])\s*font-size\s*:/g) ?? [];
    expect(declarations).toEqual([]);
  });

  it('still defines the .hud face, which is what the class is actually for', () => {
    expect(CSS).toMatch(/\.hud\s*\{[^}]*font-family:\s*var\(--font-display\)/);
    expect(CSS).toMatch(/\.hud\s*\{[^}]*text-transform:\s*uppercase/);
  });

  it('detects a reintroduced floor', () => {
    // The guard is only worth having if it actually trips — this is the exact
    // shape of the rule that caused the regression.
    const withFloor = CSS.replace(
      /(\.hud\s*\{[^}]*)\}/,
      '$1  font-size: max(11px, 1em);\n}',
    );
    expect(unlayered(withFloor)).toMatch(/font-size\s*:/);
  });

  it('does not count a font-size that is safely inside a layer', () => {
    const layered = `${CSS}\n@layer utilities {\n  .x { font-size: 11px; }\n}\n`;
    expect(unlayered(layered).match(/(^|[;{])\s*font-size\s*:/g) ?? []).toEqual([]);
  });
});
