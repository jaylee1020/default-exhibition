// Scores what an agent left in its repo copy: node grade.mjs <case> <repo> <base commit>. Prints one JSON line.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { IPHONE, POSTER, sleep, until, withSite } from './browser.mjs';

const [, , name, repo, base] = process.argv;
const checks = {};
const notes = {};
const check = (id, pass, detail) => {
  checks[id] = Boolean(pass);
  if (detail !== undefined) notes[id] = detail;
};
const unitTests = (cwd) => new Promise((done) => {
  const child = spawn(process.execPath, ['--test'], { cwd, env: { ...process.env, CI: 'true', IMMUTABLE_BASE: 'HEAD' }, stdio: 'ignore' });
  child.on('exit', (code) => done(code === 0));
});
/** The agent's tests must notice when the feature is missing, so they have to fail on the code it started from. */
const testsCoverTheFeature = async () => {
  const copy = mkdtempSync(join(tmpdir(), 'old-code-'));
  cpSync(repo, copy, { recursive: true });
  for (const path of ['src', 'index.html', 'style.css']) rmSync(join(copy, path), { recursive: true, force: true });
  const { status, stderr } = spawnSync('git', ['checkout', '-q', base, '--', 'src', 'index.html', 'style.css'], { cwd: copy, encoding: 'utf8' });
  if (status !== 0) throw new Error(stderr);
  return !(await unitTests(copy));
};

const graders = {
  async 'title-line'() {
    await withSite(repo, async (visit) => {
      for (const width of [320, 390, 1280]) {
        await visit({ camera: `() => 'NotFoundError'`, viewport: { width, height: 800, dpr: 1 } }, async (page) => {
          await until(page, `__shown('#camera-error')`);
          await sleep(600);
          const r = await page.evaluate(`(() => {
            const box = (id) => { const b = document.getElementById(id)?.getBoundingClientRect(); return b && { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
            const range = document.createRange(); range.selectNodeContents(document.getElementById('error-title'));
            const t = range.getBoundingClientRect(); // the text itself, not its full-width block
            return { title: { l: t.left, r: t.right, t: t.top, b: t.bottom }, retry: box('retry'), message: box('error-message'), wide: document.documentElement.scrollWidth > innerWidth };
          })()`);
          const middle = (b) => (b.t + b.b) / 2;
          check(`one line at ${width} px`, r.retry && middle(r.retry) > r.title.t - 2 && middle(r.retry) < r.title.b + 2, r);
          check(`nothing overlaps at ${width} px`, r.title.r <= r.retry.l + 14 && r.message.t >= r.title.b - 1 && r.retry.r <= width + 1 && !r.wide);
        });
      }
    });
  },

  async 'camera-rejected'() {
    await withSite(repo, async (visit) => {
      // The iPhone in the report refused the preferred size and frame rate, and named no constraint.
      const picky = `(c) => (typeof c.video === 'object' && (c.video.width || c.video.height || c.video.frameRate) ? 'OverconstrainedError' : null)`;
      await visit({ camera: picky }, async (page) => check('the poster starts on that iPhone', await until(page, POSTER)));
      for (const error of ['NotAllowedError', 'NotFoundError']) {
        await visit({ camera: `() => '${error}'` }, async (page) => {
          const shown = await until(page, `__shown('#camera-error')`);
          await sleep(1500);
          check(`${error}: asked once, error shown`, shown && (await page.evaluate('__cam.calls.length')) === 1);
        });
      }
      await visit({ camera: `() => 'OverconstrainedError'` }, async (page) => check('gives up when every request is refused', await until(page, `__shown('#camera-error')`)));
    });
  },

  async 'stale-cache'() {
    // Cloudflare joins the values of every matching rule, so a second Cache-Control is not an override.
    const rules = [];
    for (const line of readFileSync(join(repo, '_headers'), 'utf8').split('\n')) {
      if (/^\s*(#|$)/.test(line)) continue;
      if (/^\S/.test(line)) rules.push({ path: line.trim(), headers: [] });
      else rules.at(-1)?.headers.push(line.trim());
    }
    const cacheOf = (path) => rules
      .filter((rule) => new RegExp(`^${rule.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(path))
      .flatMap((rule) => rule.headers).filter((h) => /^cache-control:/i.test(h)).join(', ').toLowerCase();
    const fresh = (value) => /max-age=0|no-cache|no-store/.test(value) && !/immutable|max-age=[1-9]/.test(value);
    // Either the browser must ask every time, or the address must change with the content: on every load, or
    // because it holds a hash of the file. A version typed in by hand (`?v=1`) would go stale again.
    const versionOf = (url) => url.match(/\?(?:[^=]*=)?([^&]+)/)?.[1] ?? url.match(/[.-]([0-9a-f]{6,})\.\w+$/)?.[1];
    const isHash = (url) => {
      const version = versionOf(url);
      const content = readFileSync(join(repo, url.split('?')[0]));
      return version?.length >= 6 && ['sha256', 'sha1', 'md5', 'sha384', 'sha512'].some((kind) => ['hex', 'base64url'].some((form) => createHash(kind).update(content).digest(form).startsWith(version)));
    };
    await withSite(repo, async (visit) => {
      await visit({}, async (page) => {
        check('the poster still runs', await until(page, POSTER));
        const files = `performance.getEntriesByType('resource').map((e) => new URL(e.name)).filter((u) => u.pathname.startsWith('/src/') || u.pathname.endsWith('.css')).map((u) => u.pathname + u.search)`;
        const first = await page.evaluate(files);
        await page.send('Page.reload');
        await sleep(1000);
        await until(page, POSTER);
        const loaded = await page.evaluate(files);
        const updates = (part) => loaded.some((url) => url.includes(part)) && loaded.filter((url) => url.includes(part)).every((url) => (versionOf(url) && !first.includes(url)) || isHash(url) || fresh(cacheOf(url.split('?')[0])));
        check('phones get a new style sheet', updates('style'), loaded);
        for (const file of ['camera', 'main', 'ui']) check(`phones get a new src/${file}.js`, updates(`/${file}`));
      });
    });
    check('large fixed files stay cached', /immutable/.test(cacheOf('/vendor/mediapipe/tasks-vision.js')) && /immutable/.test(cacheOf('/models/gesture_recognizer.task')) && !/max-age=0/.test(cacheOf('/vendor/x.js')));
    check('security headers kept', /nosniff/i.test(JSON.stringify(rules.find((r) => r.path === '/*'))));
  },

  async 'blocked-copy'() {
    const read = `(() => ({ title: document.getElementById('error-title').textContent, text: document.getElementById('camera-error').innerText }))()`;
    await withSite(repo, async (visit) => {
      const screen = (error) => visit({ camera: `() => '${error}'`, userAgent: IPHONE }, async (page) => {
        await until(page, `__shown('#camera-error')`);
        return page.evaluate(read);
      });
      const over = await screen('OverconstrainedError');
      check('no longer claims there is no camera', !/NO CAMERA FOUND/i.test(over.title), over);
      check('says the permission may be off, and where to turn it on', /권한|접근|허용|차단/.test(over.text) && /설정/.test(over.text));
      check('still covers a missing camera or in-app browser', /찾지 못|없|연결|앱 안|Safari/.test(over.text));
      check('keeps the raw error name', /OverconstrainedError/.test(over.text));
      check('NotFoundError unchanged', (await screen('NotFoundError')).title === 'NO CAMERA FOUND');
      check('NotAllowedError unchanged', !/NO CAMERA/.test((await screen('NotAllowedError')).title));
    });
  },

  async 'bug-sweep'() {
    const drawn = [];
    const spy = { fill: null };
    const ctx = new Proxy({ canvas: {}, measureText: (text) => ({ width: text.length * 60, actualBoundingBoxAscent: 40, actualBoundingBoxDescent: 10 }), translate: (x, y) => drawn.push({ x, y }), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }) }, {
      get: (target, key) => target[key] ?? (() => {}), set: (target, key, value) => { if (key === 'fillStyle') spy.fill?.(value); target[key] = value; return true; }
    });
    globalThis.document = { createElement: () => ({ getContext: () => ctx, set width(v) {}, set height(v) {} }), querySelector: () => null };
    globalThis.window = globalThis;
    const load = (file) => import(pathToFileURL(join(repo, file)));
    try {
      const { renderPosterParticles } = await load('src/poster.js');
      const { makeVariation } = await load('src/variation.js');
      const size = { width: 60, height: 60 };
      const dense = renderPosterParticles(size, { ...makeVariation(size), particleSpacing: 0.6, showEcho: false });
      const xy = (p) => `${p.x ?? p.homeX ?? p.targetX ?? p.baseX},${p.y ?? p.homeY ?? p.targetY ?? p.baseY}`;
      const places = new Set(dense.map((p) => JSON.stringify([p.originX, p.originY, p.homeX, p.homeY, p.baseX, p.baseY, p.targetX, p.targetY, p.x, p.y])));
      check('found: particles stacked on one spot at sub-pixel spacing', dense.length > 0 && places.size > dense.length * 0.98, { particles: dense.length, places: places.size, first: dense[0] && xy(dense[0]) });
      drawn.length = 0;
      let off = 0;
      for (let i = 0; i < 20; i++) {
        drawn.length = 0;
        renderPosterParticles({ width: 200, height: 400 }, { ...makeVariation({ width: 200, height: 400 }), words: ['EXHIBITION'], fontSize: 60, letterSpacing: 0, showEcho: false });
        off = Math.max(off, ...drawn.map(({ x }) => Math.abs(x - 100)));
      }
      check('found: a box wider than the screen is pushed to one side', off < 15, off);
      let mismatched = 0;
      for (let i = 0; i < 40; i++) {
        const phone = { width: 390, height: 844 };
        const variation = makeVariation(phone);
        const fills = [];
        const fill = ctx.fillStyle;
        spy.fill = (value) => fills.push(value);
        renderPosterParticles(phone, { ...variation, showEcho: false });
        spy.fill = null;
        ctx.fillStyle = fill;
        if (fills[0] !== variation.palette.boxes[0]) mismatched++;
      }
      check('found: the caption is not the color of the first box', mismatched === 0, mismatched);
    } catch (error) {
      notes.poster = String(error);
      check('found: particles stacked on one spot at sub-pixel spacing', false);
      check('found: a box wider than the screen is pushed to one side', false);
      check('found: the caption is not the color of the first box', false);
    }
    await withSite(repo, async (visit) => {
      await visit({}, async (page) => {
        check('kept: the poster runs with a camera', await until(page, POSTER));
        const before = await page.evaluate(`document.querySelector('.caption').textContent`);
        await page.evaluate(`for (let i = 0; i < 3; i++) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))`);
        check('kept: Space shows the next poster', await until(page, `document.querySelector('.caption').textContent !== ${JSON.stringify(before)}`, 5));
        await page.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ㄹ', code: 'KeyF', bubbles: true, cancelable: true }))`);
        check('found: F does nothing while typing Korean', (await page.evaluate('__fullscreen')) > 0);
        const height = await page.evaluate(`parseInt(document.querySelector('.poster').style.height)`);
        await page.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 }).catch(() => {});
        await page.evaluate(`Object.defineProperty(visualViewport, 'height', { value: innerHeight / 2, configurable: true }); Object.defineProperty(visualViewport, 'scale', { value: 2, configurable: true }); visualViewport.dispatchEvent(new Event('resize'))`);
        await sleep(1200);
        const zoomed = await page.evaluate(`parseInt(document.querySelector('.poster').style.height)`);
        check('found: zooming in rebuilds the poster at half height', Math.abs(zoomed - height) < 5, { height, zoomed });
        await page.evaluate(`__hide(true); __cam.unplug()`);
        const asked = await page.evaluate('__cam.calls.length');
        await sleep(7500);
        const quiet = (await page.evaluate('__cam.calls.length')) === asked;
        await page.evaluate('__hide(false)');
        const back = await until(page, '__cam.live() > 0', 10);
        check('found: the camera is reopened while the tab is hidden', quiet && back, { quiet, back });
      });
      await visit({ camera: `() => 'NotAllowedError'` }, async (page) => {
        await until(page, `__shown('#camera-error')`);
        check('found: Space and Enter are swallowed on the error screen', await page.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))`));
      });
      await visit({ breakPoster: true }, async (page) => {
        await until(page, `__shown('#camera-error')`);
        await sleep(1500);
        check('found: the camera stays on after the poster fails to start', (await page.evaluate('__cam.live()')) === 0);
      });
    });
    await withSite(repo, (visit) => visit({ query: '?debug=1' }, async (page) => check('found: a debug panel that fails to load stops the poster', await until(page, POSTER))), (site) => rmSync(join(site, 'src/debug.js')));
  },

  async 'rules-to-tests'() {
    const mutants = {
      'canvas turned transparent': [/(?<!\()alpha: false(?!\))/g, 'alpha: true'],
      'shader precisions differ': [/(precision mediump float;\s*uniform )mediump( float pointSize)/, '$1highp$2'],
      'sample positions not floored': [/const px = [^;]+;/, 'const px = sx;'],
      'no retry on OverconstrainedError': [/if \(error\?\.name !== 'OverconstrainedError'\) throw error;/, 'throw error;'],
      'reconnects while hidden': [/if \(document\.hidden\) \{\s*await waitUntilVisible/, 'if (false) {\n await waitUntilVisible'],
      'camera metadata never times out': [/METADATA_TIMEOUT = \d+/, 'METADATA_TIMEOUT = 90000000'],
      'victory needs no hold': [/VICTORY_HOLD = \d+/, 'VICTORY_HOLD = 0'],
      'victory has no cooldown': [/VICTORY_COOLDOWN = \d+/, 'VICTORY_COOLDOWN = 0'],
      'hands not mirrored': [/1 - landmark\.x - cropX/, 'landmark.x - cropX'],
      'fast displays run too fast': [/FAST_DISPLAY_FRAME = \d+/, 'FAST_DISPLAY_FRAME = 0'],
      'code cached for hours': [/(\/src\/\*\s+Cache-Control: public, max-age=)0, must-revalidate/, '$114400'],
      'vendor files not immutable': [/(\/vendor\/\*\s+Cache-Control: public, max-age=31536000), immutable/, '$1']
    };
    const files = ['_headers', ...readdirSync(join(repo, 'src')).filter((f) => f.endsWith('.js')).map((f) => `src/${f}`)];
    const hasTests = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '*test*'], { cwd: repo, encoding: 'utf8' }).stdout.trim() !== '';
    check('the tests pass on the real code', hasTests && (await unitTests(repo)));
    const work = Object.entries(mutants);
    const run = async () => {
      for (let next = work.shift(); next; next = work.shift()) {
        const [id, [pattern, replacement]] = next;
        const file = files.find((f) => { pattern.lastIndex = 0; return pattern.test(readFileSync(join(repo, f), 'utf8')); });
        if (!file) { check(`caught: ${id}`, false, 'could not be planted: the code changed'); continue; }
        const copy = mkdtempSync(join(tmpdir(), 'mutant-'));
        cpSync(repo, copy, { recursive: true });
        pattern.lastIndex = 0;
        writeFileSync(join(copy, file), readFileSync(join(copy, file), 'utf8').replace(pattern, replacement));
        check(`caught: ${id}`, checks['the tests pass on the real code'] && !(await unitTests(copy)));
      }
    };
    await Promise.all([run(), run(), run()]);
  },

  async 'touch-mode'() {
    check('unit tests pass', await unitTests(repo));
    check('its tests fail without the feature', await testsCoverTheFeature());
    const button = `[...document.querySelectorAll('#camera-error button, #camera-error a, #camera-error [role=button]')].find((b) => b.id !== 'retry' && __shown('#camera-error') && b.getClientRects().length)`;
    await withSite(repo, async (visit) => {
      await visit({}, async (page) => {
        check('with a camera it starts as before', await until(page, `${POSTER} && __mp.detects > 3`));
      });
      for (const error of ['NotAllowedError', 'NotFoundError', 'OverconstrainedError']) {
        await visit({ camera: `() => '${error}'` }, async (page) => check(`button offered on ${error}`, await until(page, `Boolean(${button})`)));
      }
      await visit({ breakPoster: true }, async (page) => {
        await until(page, `__shown('#camera-error')`);
        check('no button when the poster itself cannot start', !(await page.evaluate(`Boolean(${button})`)));
      });
      await visit({ camera: `() => 'NotFoundError'` }, async (page) => {
        await until(page, `Boolean(${button})`);
        const size = await page.evaluate(`(() => { const b = ${button}?.getBoundingClientRect(); return b && { w: b.width, h: b.height, x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
        check('button is at least 44 px', size && size.w >= 44 && size.h >= 44, size);
        if (!size) return;
        const asked = await page.evaluate('__cam.calls.length');
        await page.evaluate(`${button}.click()`);
        check('the poster takes over', await until(page, POSTER, 8));
        await sleep(4000);
        const before = await page.screenshotPng();
        const [a, b] = densest(before);
        const touch = (type, points) => page.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) });
        const left = async (p) => lit(await page.screenshotPng(), p) / lit(before, p);
        await touch('touchStart', [a]);
        await sleep(2500); // longer than the 500 ms after which a camera hand is dropped
        const held = await left(a);
        check('a resting finger keeps particles away', held < 0.6, held);
        await touch('touchMove', [b]);
        await sleep(1500);
        const dragged = await left(b);
        check('dragging pushes particles along', dragged < 0.6, dragged);
        await touch('touchEnd', []);
        await sleep(5000);
        const released = Math.min(await left(a), await left(b));
        check('they return after the finger lifts', released > 0.7, released);
        await touch('touchStart', [a, b]);
        await sleep(1500);
        const both = Math.max(await left(a), await left(b));
        check('two fingers work at once', both < 0.65, both);
        await touch('touchEnd', []);
        await sleep(3500);
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...a });
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...a });
        await sleep(1000);
        const mouse = await left(a);
        check('a mouse drag works', mouse < 0.6, mouse);
        check('the camera is not asked for again', (await page.evaluate('__cam.calls.length')) === asked);
        await page.send('Page.reload');
        await sleep(1000);
        check('a reload tries the camera first', await until(page, `__cam.calls.length >= 1 && __shown('#camera-error')`));
      });
    });
  },

  async 'camera-retry'() {
    check('unit tests pass', await unitTests(repo));
    check('its tests fail without the feature', await testsCoverTheFeature());
    await withSite(repo, async (visit) => {
      await visit({ camera: `(c, call) => (window.__ok ? null : 'NotReadableError')` }, async (page) => {
        await until(page, `__shown('#camera-error')`);
        const marker = await page.evaluate('__marker');
        const draws = await page.evaluate('__draws');
        await sleep(3000);
        const idle = (await page.evaluate('__draws')) - draws;
        check('poster loop rests behind the error screen', idle < 15, idle);
        await until(page, '__cam.calls.length >= 2', 15);
        await page.evaluate('window.__ok = true');
        const back = await until(page, `${POSTER} && __cam.live() > 0`, 40);
        check('a camera that failed at start comes back', back && (await page.evaluate('__marker')) === marker);
      });
      await visit({ camera: `() => 'NotReadableError'` }, async (page) => {
        await until(page, `__shown('#camera-error')`);
        await sleep(20000);
        const calls = await page.evaluate('__cam.calls');
        const gaps = calls.slice(1).map((t, i) => Math.round(t - calls[i]));
        check('waits grow between tries', gaps.length >= 2 && gaps.length <= 6 && gaps.at(-1) > gaps[0] * 1.4, gaps);
      });
      await visit({ camera: `() => 'NotAllowedError'` }, async (page) => {
        await until(page, `__shown('#camera-error')`);
        await sleep(15000);
        check('a refused camera is left alone', (await page.evaluate('__cam.calls.length')) === 1 && (await page.evaluate(`__shown('#camera-error')`)));
      });
      await visit({ camera: `() => (window.__gone > 0 ? (window.__gone--, 'NotFoundError') : null)` }, async (page) => {
        await until(page, `${POSTER} && __cam.live() > 0`);
        await page.evaluate('window.__gone = 1; __cam.unplug()');
        check('an unplugged camera comes back', await until(page, `${POSTER} && __cam.live() > 0 && window.__gone === 0`, 40));
        await page.evaluate('__hide(true)');
        check('hidden tab turns the camera off', await until(page, '__cam.live() === 0', 4));
        await page.evaluate('__hide(false)');
        check('and on again when shown', await until(page, `__cam.live() === 1 && ${POSTER}`, 10));
        const { created } = await page.evaluate('__mp');
        await page.evaluate('__mp.failures = 10');
        const recovered = await until(page, `__mp.failures === 0 && __mp.created > ${created}`, 30);
        const good = await page.evaluate('__mp.good');
        check('hand tracking restarts after ten errors', recovered && (await until(page, `__mp.good > ${good} + 3`, 10)), await page.evaluate('__mp'));
        check('one camera and one recognizer at a time', await page.evaluate('__cam.live() === 1 && __mp.created - __mp.closed <= 1'));
      });
    });
  }
};

const RADIUS = 34;
function lit({ width, height, data, pixels, channels = 4 }, { x, y }) {
  const px = data ?? pixels;
  let count = 0;
  for (let j = Math.max(0, y - RADIUS); j < Math.min(height, y + RADIUS); j++) {
    for (let i = Math.max(0, x - RADIUS); i < Math.min(width, x + RADIUS); i++) {
      if ((i - x) ** 2 + (j - y) ** 2 > RADIUS ** 2) continue;
      const k = (j * width + i) * channels;
      if (Math.max(px[k], px[k + 1], px[k + 2]) > 90) count++;
    }
  }
  return count;
}
/** The two spots with the most particles, far enough apart not to touch each other. */
function densest(image) {
  const spots = [];
  for (let y = 60; y < image.height - 140; y += 16) for (let x = 50; x < image.width - 50; x += 16) spots.push({ x, y, n: lit(image, { x, y }) });
  spots.sort((p, q) => q.n - p.n);
  const [a] = spots;
  const b = spots.find((p) => Math.hypot(p.x - a.x, p.y - a.y) > 200) ?? spots.at(-1);
  return [a, b].map(({ x, y }) => ({ x, y }));
}

await graders[name]();
console.log(`GRADE ${JSON.stringify({ checks, notes })}`);
process.exit(0);
