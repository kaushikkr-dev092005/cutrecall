import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalJson, digestOf, sha256Bytes, sha256Text } from '../src/index.ts';

const node = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const bytes = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 0xff);

describe('sha256Bytes matches Node crypto', () => {
  it.each([0, 1, 3, 54, 55, 56, 57, 63, 64, 65, 118, 119, 120, 121, 127, 128, 129, 4095, 4096, 4097, 100_000])('length %i', (n) => {
    const b = bytes(n);
    expect(sha256Bytes(b)).toBe(node(b));
  });

  it('all-zero and all-ones blocks', () => {
    for (const n of [55, 56, 64, 120]) {
      expect(sha256Bytes(new Uint8Array(n))).toBe(node(new Uint8Array(n)));
      expect(sha256Bytes(new Uint8Array(n).fill(0xff))).toBe(node(new Uint8Array(n).fill(0xff)));
    }
  });

  it('known vectors', () => {
    expect(sha256Text('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Text('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('text is hashed as UTF-8', () => {
    const s = 'Caf\u00e9 \u2713 \u{1F3AC}';
    expect(sha256Text(s)).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
  });

  it('does not modify its input', () => {
    const b = bytes(70);
    const copy = Uint8Array.from(b);
    sha256Bytes(b);
    expect(b).toEqual(copy);
  });
});

describe('canonicalJson', () => {
  it('sorts keys, drops undefined and is order independent', () => {
    expect(canonicalJson({ b: 1, a: [undefined, { d: 1, c: undefined }] })).toBe('{"a":[null,{"d":1}],"b":1}');
    expect(digestOf({ a: 1, b: 2 })).toBe(digestOf({ b: 2, a: 1 }));
  });
  it('rejects values that have no canonical form', () => {
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJson(Infinity)).toThrow(TypeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
  });
});
