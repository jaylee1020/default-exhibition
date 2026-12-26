#!/usr/bin/env node
// Compresses the large hand-tracking files as far as brotli goes, which takes a minute. Cloudflare compresses on the
// fly and stops much earlier. `_redirects` serves each copy in place of its original, and `_headers` says it is brotli;
// Cloudflare unpacks it for a client that cannot. Local servers know neither file and send the originals.
//
//   node scripts/compress.mjs     # after replacing one of the originals (tests/static.test.js notices)

import { readFileSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';

const root = new URL('..', import.meta.url);
const originals = readFileSync(new URL('_redirects', root), 'utf8').split('\n').map((line) => line.split(' ')).filter(([, to]) => to?.endsWith('.br')).map(([from]) => from.slice(1));

await Promise.all(originals.map(async (path) => {
  const file = readFileSync(new URL(path, root));
  const packed = await promisify(brotliCompress)(file, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: file.length }
  });
  writeFileSync(new URL(`${path}.br`, root), packed);
  console.log(`${path}: ${file.length} -> ${packed.length} bytes`);
}));
