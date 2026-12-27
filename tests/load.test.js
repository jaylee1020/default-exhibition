import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importRetrying } from '../src/load.js';

/** Like Safari: a URL that failed once keeps failing, even when the network is back. */
function createBrowser() {
  const remembered = new Set();
  const asked = [];
  const browser = {
    online: false,
    asked,
    async load(url) {
      asked.push(url);
      if (!browser.online) remembered.add(url);
      if (remembered.has(url)) throw new TypeError('Importing a module script failed.');
      return { url };
    }
  };
  return browser;
}

test('a module that failed to load works once the network is back', async () => {
  const browser = createBrowser();
  await assert.rejects(importRetrying('./a.js', browser.load));
  await assert.rejects(importRetrying('./a.js', browser.load));
  browser.online = true;
  assert.deepEqual(await importRetrying('./a.js', browser.load), { url: './a.js?retry=2' });
  // It loaded, so it is not loaded a second time under yet another URL.
  assert.deepEqual(await importRetrying('./a.js', browser.load), { url: './a.js?retry=2' });
});

test('a module that never failed keeps its plain URL', async () => {
  const browser = createBrowser();
  browser.online = true;
  await importRetrying('./b.js', browser.load);
  await importRetrying('./b.js', browser.load);
  assert.deepEqual(browser.asked, ['./b.js', './b.js']);
});
