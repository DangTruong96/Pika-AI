import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Prompt-template inventory: every template the app fetches must exist,
 * and every template file in prompts/ must actually be fetched by some
 * code path.
 *
 * Regression test for v2.0.3: 27 prompt files (87,488 bytes, including
 * eight 0-byte files) sat in prompts/ — and were copied into dist/prompts/
 * on every build — without any getPrompt() call ever fetching them. Some
 * were superseded versions (identityCoreV60, identityCoreV17_5, the V2.0
 * engine files), some belonged to removed features
 * (generateScannedDocumentWithCorners — Scan has no corner UI and uses
 * documentScan.txt; photoshootCriticalDirectiveStyleFile — the style file
 * is deliberately never sent to the model), and three one-click prompts
 * now live as translation strings, not files. A tuner editing any of them
 * to re-tune a tool (as the README invites) would change nothing.
 * The inventory below fails if a dead template is reintroduced.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function listPromptFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(dir, entry.name), rel);
      else if (entry.name.endsWith('.txt')) out.push(rel);
    }
  };
  walk('prompts', '');
  return out.sort();
}

/** All literal getPrompt('path') call sites in services/*.ts. */
function referencedPaths(): string[] {
  const paths = new Set<string>();
  for (const f of readdirSync(join(root, 'services')).filter((x) => x.endsWith('.ts'))) {
    const src = readFileSync(join(root, 'services', f), 'utf-8');
    for (const m of src.matchAll(/getPrompt\('([^']+)'/g)) paths.add(m[1]);
  }
  return [...paths].sort();
}

describe('prompt inventory', () => {
  it('every template fetched by code exists in prompts/', () => {
    const missing = referencedPaths().filter(
      (p) => !listPromptFiles().includes(p),
    );
    expect(missing).toEqual([]);
  });

  it('every template file in prompts/ is fetched by some code path (no orphans)', () => {
    const referenced = new Set(referencedPaths());
    const orphans = listPromptFiles().filter((p) => !referenced.has(p));
    expect(orphans).toEqual([]);
  });
});

/**
 * Placeholder/key integrity for the live templates: every {key} in a
 * fetched template must be supplied by the call site, and every key a
 * call site supplies must be used by the template. Keys are extracted
 * from the object literal at the call site (including shorthand keys);
 * a variable second argument is resolved from its `const` definition
 * in the same file.
 */
function braceMatch(src: string, openIdx: number): number {
  let d = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === '{') d++;
    else if (src[i] === '}') {
      d--;
      if (d === 0) return i;
    }
  }
  return -1;
}

function objectKeys(objText: string): Set<string> {
  const keys = new Set<string>();
  let depth = 0;
  let cur = '';
  const segs: string[] = [];
  for (const ch of objText) {
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    if (ch === '}' || ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      segs.push(cur);
      cur = '';
    } else cur += ch;
  }
  segs.push(cur);
  for (const seg of segs) {
    const t = seg.trim();
    if (!t) continue;
    const keyed = t.match(/^([A-Za-z_$][\w$]*)\s*:/);
    if (keyed) {
      keys.add(keyed[1]);
      continue;
    }
    const shorthand = t.match(/^([A-Za-z_$][\w$]*)$/);
    if (shorthand) keys.add(shorthand[1]);
  }
  return keys;
}

/** path -> keys supplied at its getPrompt call sites. */
function callSiteKeys(): Map<string, Set<string>> {
  const sites = new Map<string, Set<string>>();
  const callRe = /getPrompt\('([^']+)'\s*(?:,\s*(\{|[A-Za-z_$][\w$]*))?/g;
  for (const f of readdirSync(join(root, 'services')).filter((x) => x.endsWith('.ts'))) {
    const src = readFileSync(join(root, 'services', f), 'utf-8');
    for (const m of src.matchAll(callRe)) {
      const path = m[1];
      let keys = new Set<string>();
      if (m[2]) {
        if (m[2] === '{') {
          const absOpen = m.index + m[0].lastIndexOf('{');
          const close = braceMatch(src, absOpen);
          keys = objectKeys(src.slice(absOpen + 1, close));
        } else {
          const vm = src.match(new RegExp(`const ${m[2]}\\s*=\\s*\\{`));
          if (vm) {
            const openIdx = vm.index + vm[0].length - 1;
            const close = braceMatch(src, openIdx);
            keys = objectKeys(src.slice(openIdx + 1, close));
          }
        }
      }
      if (!sites.has(path)) sites.set(path, new Set());
      for (const k of keys) sites.get(path)!.add(k);
    }
  }
  return sites;
}

describe('prompt template placeholders', () => {
  it('every placeholder in a live template is supplied, every supplied key is used', () => {
    // Deliberate exception: identityCoreV70 names the other engines in
    // prose ("including {forensicReconstructionEngine}, ...") — those
    // braces are literal references to engine names, not placeholders to
    // substitute (unknown placeholders stay literal by design, v2.0.1).
    const ALLOW: Record<string, Set<string>> = {
      'cores/identityCoreV70_0_VI.txt': new Set([
        'forensicReconstructionEngine',
        'superResolutionEngine',
      ]),
    };
    const problems: string[] = [];
    for (const [path, keys] of [...callSiteKeys().entries()].sort()) {
      const tpl = readFileSync(join(root, 'prompts', path), 'utf-8');
      const present = new Set(
        [...tpl.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]),
      );
      const allow = ALLOW[path] ?? new Set<string>();
      const unsupplied = [...present].filter((k) => !keys.has(k) && !allow.has(k));
      const unused = [...keys].filter((k) => !present.has(k));
      if (unsupplied.length || unused.length) {
        problems.push(
          `${path}: unsupplied=${JSON.stringify(unsupplied)} unused=${JSON.stringify(unused)}`,
        );
      }
    }
    expect(problems).toEqual([]);
  });
});
