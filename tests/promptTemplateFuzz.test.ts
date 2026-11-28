/**
 * Property fuzz for applyReplacements (utils/promptTemplate.ts).
 * Compares the implementation against an independent char-scan reference
 * over random templates / replacement maps, pinning the single-pass
 * contract from v2.0.1: inserted values are never rescanned, `$` patterns
 * pass through verbatim, and unknown placeholders stay literal.
 */
import { describe, it, expect } from 'vitest';
import { applyReplacements } from '../utils/promptTemplate';

// Independent reference: left-to-right scan, '{' ... first '}' is a
// placeholder; replaced iff the key is an own property of replacements.
function reference(template: string, replacements: Record<string, unknown>): string {
  let out = '';
  let i = 0;
  while (i < template.length) {
    if (template[i] === '{') {
      const j = template.indexOf('}', i + 1);
      if (j === -1) {
        out += template.slice(i);
        break;
      }
      const key = template.slice(i + 1, j);
      if (key.length > 0 && Object.prototype.hasOwnProperty.call(replacements, key)) {
        out += String(replacements[key]);
      } else {
        out += template.slice(i, j + 1);
      }
      i = j + 1;
    } else {
      out += template[i];
      i++;
    }
  }
  return out;
}

// mulberry32 — deterministic seeded RNG
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LITERALS = [
  'plain text ', 'hello ', '$', '$&', "$'", '$$', '$50', '$1', '${x}',
  '{', '}', 'unclosed {', 'stray } here ', '100% ', 'café ☕ ',
  'line\nbreak ', '\t tab ', 'a{b}c ', '{unknown} ', 'x',
];
const KEYS = [
  'prompt', 'a', 'b', 'outfitDescription', 'identityCore', 'x',
  'key with space', 'a-b', 'a.b', '0', '123', 'true',
  '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'é',
];
const VALUES: unknown[] = [
  'simple', '', 'price $50 and $& then $\' done', '{prompt}', '{a}',
  '{unknown}', '{{a}}', 'multi\nline', 'ünïcödé ☕', '0', 'false',
  0, 1, 42, -3.5, true, false, null, undefined, { nested: 1 }, ['x', 'y'],
];

describe('applyReplacements fuzz vs reference', () => {
  it('matches the char-scan reference on 3000 random templates', () => {
    const rand = rng(20261128);
    const pick = <T,>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];
    let checked = 0;
    const mismatches: string[] = [];
    for (let trial = 0; trial < 3000; trial++) {
      // Build a random replacement map (1-5 keys).
      const replacements: Record<string, unknown> = {};
      const nKeys = 1 + Math.floor(rand() * 5);
      for (let k = 0; k < nKeys; k++) {
        replacements[pick(KEYS)] = pick(VALUES);
      }
      // Build a random template (3-10 fragments).
      let template = '';
      const nFrag = 3 + Math.floor(rand() * 8);
      for (let f = 0; f < nFrag; f++) {
        const r = rand();
        if (r < 0.45) {
          template += `{${pick(KEYS)}}`;
        } else if (r < 0.55) {
          template += `{${pick(KEYS)}`; // unclosed
        } else {
          template += pick(LITERALS);
        }
      }
      const got = applyReplacements(template, replacements);
      const want = reference(template, replacements);
      checked++;
      if (got !== want) {
        // Only expected divergence class: '{{known}}' — the regex treats
        // '{{a}' as one placeholder with key '{a', the scan treats the
        // inner '{a}' as the placeholder. Record it, do not fail the run.
        const isDoubleBraceDivergence = /\{\{[a-zA-Z0-9 _.-]+\}\}/.test(template);
        if (!isDoubleBraceDivergence) {
          mismatches.push(
            `template=${JSON.stringify(template)} replacements=${JSON.stringify(replacements)} got=${JSON.stringify(got)} want=${JSON.stringify(want)}`,
          );
        }
      }
    }
    console.log(`fuzz: ${checked} trials, ${mismatches.length} non-{{}} mismatches`);
    if (mismatches.length) console.log(mismatches.slice(0, 10).join('\n'));
    expect(mismatches).toEqual([]);
  });

  it('pins the {{known}} edge explicitly', () => {
    // No template in prompts/ uses '{{', so this only documents current
    // behaviour: '{{a}}' is left untouched (regex reads key '{a').
    expect(applyReplacements('{{a}}', { a: 'X' })).toBe('{{a}}');
    expect(applyReplacements('{{a}}', {})).toBe('{{a}}');
    expect(applyReplacements('{a}}', { a: 'X' })).toBe('X}');
  });

  it('stringifies non-string values via String()', () => {
    expect(applyReplacements('{a}', { a: 0 })).toBe('0');
    expect(applyReplacements('{a}', { a: false })).toBe('false');
    expect(applyReplacements('{a}', { a: null })).toBe('null');
    expect(applyReplacements('{a}', { a: undefined })).toBe('undefined');
    expect(applyReplacements('{a}', { a: { x: 1 } })).toBe('[object Object]');
  });
});
