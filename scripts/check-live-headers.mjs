#!/usr/bin/env node
// Checks the deployed site's cache headers against _headers. A mismatch on style.css or
// /src/* usually means the Cloudflare zone's Browser Cache TTL is overriding them (it must be
// "Respect Existing Headers"), which lets a new index.html run with an old stylesheet and modules.
//
//   node scripts/check-live-headers.mjs [origin]

const origin = process.argv[2] ?? 'https://default.o5102o.com';

const EXPECTED = [
  ['/style.css', /max-age=0\b.*must-revalidate/],
  ['/src/main.js', /max-age=0\b.*must-revalidate/],
  ['/vendor/mediapipe/tasks-vision.js', /immutable/],
  ['/fonts/schibsted-grotesk-var-basic-latin.woff2', /immutable/]
];

let failed = 0;
for (const [path, pattern] of EXPECTED) {
  const response = await fetch(origin + path, { method: 'HEAD', redirect: 'follow' });
  const cacheControl = response.headers.get('cache-control') ?? '';
  const ok = response.ok && pattern.test(cacheControl);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${path}  ${response.status}  cache-control: ${cacheControl || '(none)'}`);
}
process.exitCode = failed ? 1 : 0;
