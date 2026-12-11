import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const origin = 'https://chameleonjp-lab.github.io';
const root = origin + '/kakomare-fixture/';
const shared = origin + '/chameleonjp_lab/play-start.js';
const modules = ['start-capture.mjs', 'start-backup.mjs', 'start-handoff.mjs'];
type FixtureWindow = Window & { saveStart: boolean; capture: { recordStart(): void } };
const id = '00000000-0000-4000-8000-000000000050';
const time = Date.parse('2026-12-31T23:59:59+09:00');
const legacy = 'chameleonjp-lab:pre-client-start:v1:kakomare:' + id;
const staged = 'chameleonjp-lab:pre-client-start:v2:kakomare:' + id;

for (const fault of ['recovered-before-close', 'opposite-route', 'still-refused', 'existing-legacy']) {
  test('anonymous start at pagehide: ' + fault, async ({ context, page }) => {
    const received: unknown[] = [];
    const unexpected: string[] = [];
    const source = new Map(await Promise.all(modules.map(async name =>
      [root + name, await readFile('src/app/' + name, 'utf8')] as const)));
    await context.exposeFunction('acceptFixtureStart', (slug: string, receipt: unknown) => {
      received.push({ slug, receipt });
      return true;
    });
    await context.addInitScript(({ startedAt, uuid }) => {
      const initial = location.search === '?start';
      (window as FixtureWindow).saveStart = !initial;
      Object.defineProperty(navigator, 'onLine', { get: () => !initial });
      Object.defineProperty(window, 'indexedDB', { get() { throw new Error('fixture storage unavailable'); } });
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (!(window as FixtureWindow).saveStart && key.startsWith('chameleonjp-lab:pre-client-start:')) {
          throw new Error('fixture localStorage writes denied');
        }
        return original.call(this, key, value);
      };
      Object.defineProperty(crypto, 'randomUUID', { value: () => uuid });
      Date.now = () => startedAt + (initial ? 0 : 5000);
    }, { startedAt: time, uuid: id });
    await context.route('**/*', route => {
      const url = route.request().url();
      const body = source.get(url);
      if (body) return route.fulfill({ contentType: 'text/javascript', body });
      if (url === shared) return route.fulfill({
        contentType: 'text/javascript',
        body: 'export const recordPlayStart = (...args) => window.acceptFixtureStart(...args); recordPlayStart.durable = recordPlayStart; recordPlayStart.batchOnlyProtocol = 1;',
      });
      if (url === root || url === root + '?start') return route.fulfill({
        contentType: 'text/html',
        body: '<script type="module">import {createKakomareLegacyAnonymousCapture} from "./start-capture.mjs"; window.capture = createKakomareLegacyAnonymousCapture();</script>',
      });
      if (url === origin + '/favicon.ico') return route.fulfill({ status: 204 });
      unexpected.push(url);
      return route.abort();
    });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(root + '?start');
    await page.waitForFunction(() => Boolean((window as FixtureWindow).capture));
    await page.evaluate(() => (window as FixtureWindow).capture.recordStart());
    expect(await page.evaluate(key => localStorage.getItem(key), legacy)).toBeNull();
    const secondRow = JSON.stringify({ id, slug: 'kakomare', mode: 'endless', startedAt: time });
    const existingRow = JSON.stringify({ id, slug: 'kakomare', startedAt: time - 23 });
    await page.evaluate(({ fault, staged, secondRow, legacy, existingRow }) => {
      if (fault !== 'still-refused') (window as FixtureWindow).saveStart = true;
      if (fault === 'opposite-route') localStorage.setItem(staged, secondRow);
      if (fault === 'existing-legacy') localStorage.setItem(legacy, existingRow);
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('pagehide'));
    }, { fault, staged, secondRow, legacy, existingRow });
    const saved = await page.evaluate(key => localStorage.getItem(key), legacy);
    if (fault === 'recovered-before-close') {
      expect(JSON.parse(saved!)).toEqual({ id, slug: 'kakomare', startedAt: time });
    } else if (fault === 'existing-legacy') {
      expect(saved).toBe(existingRow);
    } else expect(saved).toBeNull();
    expect(received).toEqual([]);
    await page.close();
    const reopened = await context.newPage();
    reopened.on('pageerror', error => errors.push(String(error)));
    await reopened.goto(root);
    await reopened.waitForFunction(() => Boolean((window as FixtureWindow).capture));
    if (fault === 'recovered-before-close' || fault === 'existing-legacy') {
      const startedAt = fault === 'existing-legacy' ? time - 23 : time;
      await expect.poll(() => ({ received, unexpected, errors })).toEqual({
        received: [{ slug: 'kakomare', receipt: { id, startedAt, legacyOwned: true } }], unexpected: [], errors: [],
      });
      await expect.poll(() => reopened.evaluate(key => localStorage.getItem(key), legacy)).toBeNull();
      await reopened.reload();
      await reopened.waitForFunction(() => Boolean((window as FixtureWindow).capture));
      expect(received).toHaveLength(1);
    } else {
      expect(await reopened.evaluate(key => localStorage.getItem(key), legacy)).toBeNull();
      if (fault === 'opposite-route') expect(await reopened.evaluate(key => localStorage.getItem(key), staged)).toBe(secondRow);
      expect(received).toEqual([]);
    }
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });
}
