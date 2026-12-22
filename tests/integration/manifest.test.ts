/**
 * The manifest and the code must agree: a function key that names a missing export only fails at
 * deploy or at first invocation, and a new scope changes what an administrator has to approve.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const manifest = readFileSync(resolve(root, 'manifest.yml'), 'utf8');
const entry = readFileSync(resolve(root, 'backend/index.ts'), 'utf8');

const all = (re: RegExp) => [...manifest.matchAll(re)].map((m) => m[1]!);

describe('manifest.yml', () => {
  it('every function handler is exported by the backend entry point', () => {
    const handlers = all(/^\s+handler: index\.(\w+)$/gm);
    expect(handlers.length).toBeGreaterThan(0);
    for (const name of handlers) {
      expect(entry, `backend/index.ts must export ${name}`).toMatch(new RegExp(`export (const|async function|function) ${name}\\b|export \\{[^}]*\\bas ${name}\\b[^}]*\\}`));
    }
  });

  it('every module refers to a declared function, and every declared function is used', () => {
    const declared = new Set(all(/^\s+- key: (\w+)\n\s+handler: index\./gm));
    const used = new Set(all(/^\s+function: (\w+)$/gm));
    expect([...used].filter((f) => !declared.has(f))).toEqual([]);
    expect([...declared].filter((f) => !used.has(f))).toEqual([]);
  });

  it('the agent lists exactly the declared actions', () => {
    const actionKeys = all(/^\s+- key: (cutrecall-[\w-]+)\n\s+name: [^\n]+\n\s+function: /gm).sort();
    const agentBlock = manifest.slice(manifest.indexOf('rovo:agent:'), manifest.indexOf('\n  action:'));
    const listed = [...agentBlock.matchAll(/^\s+- (cutrecall-[\w-]+)$/gm)].map((m) => m[1]!).sort();
    expect(listed).toEqual(actionKeys);
  });

  it('only the action that stores a draft is declared as a write', () => {
    const verbs = [...manifest.matchAll(/^\s+- key: (cutrecall-[\w-]+)\n\s+name: [^\n]+\n\s+function: \w+\n\s+actionVerb: (\w+)$/gm)].map((m) => [m[1]!, m[2]!]);
    expect(verbs.filter(([, verb]) => verb !== 'GET')).toEqual([['cutrecall-draft-restriction', 'CREATE']]);
  });

  it('requests exactly the documented scopes', () => {
    const block = manifest.slice(manifest.indexOf('  scopes:'), manifest.indexOf('\napp:'));
    const scopes = [...block.matchAll(/^\s+- (\S+)$/gm)].map((m) => m[1]!).sort();
    expect(scopes).toEqual(['read:graph:issue-status:jira', 'read:graph:issue:jira', 'read:jira-user', 'read:jira-work', 'storage:app', 'write:app-data:jira', 'write:jira-work']);
  });
});
