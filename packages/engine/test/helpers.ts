import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadSample, type SampleBundle } from '../src/index.ts';

export const root = resolve(import.meta.dirname, '..', '..', '..');

export function bundle(name: 'racing' | 'documentary'): SampleBundle {
  return JSON.parse(readFileSync(resolve(root, 'static', 'workbench', 'public', 'samples', `${name}.json`), 'utf8')) as SampleBundle;
}

export const racing = () => loadSample(bundle('racing'));
