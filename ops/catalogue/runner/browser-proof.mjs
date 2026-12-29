import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { chromium } from 'playwright-core';
import { currentBrowserGraph } from './browser-gate.mjs';

const site = 'https://www.verdict.games';
const prefix = '/vg-catalogue/_next/static/';
const mime = { js:'text/javascript', css:'text/css', woff2:'font/woff2', png:'image/png', ico:'image/x-icon' };
const paths = ['/game/portal-2', '/developers/wooden-crow'];

// Replay the service-binding responses with the independently qualified
// asset set. No browser request, including a redirect, can reach a provider.
export async function inspectHydration(pages, receipt, directory, manifest) {
  assert.deepEqual(pages.map(p => p.path), paths);
  const entries = readdirSync(directory, {recursive:true, withFileTypes:true});
  assert.ok(entries.every(entry => entry.isFile() || entry.isDirectory()));
  const files = new Set(entries.filter(entry => entry.isFile()).map(entry =>
    relative(directory,join(entry.parentPath,entry.name)).replaceAll('\\','/')));
  assert.equal(files.size, receipt.client.files);
  const current = currentBrowserGraph(receipt, manifest, name => {
    assert.ok(files.has(name));
    return readFileSync(join(directory, name));
  });
  const browser = await chromium.launch({channel:'chrome', headless:true,
    args:['--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking']});
  const results = [];
  try {
    for (const [index, {path, html, headers}] of pages.entries()) {
      const target = site + path;
      const width = index ? 390 : 1366;
      const context = await browser.newContext({serviceWorkers:'block',viewport:{width,height:844}, reducedMotion:'reduce'});
      const errors = [];
      const assets = new Set();
      const timing = 'verdict-pilot;desc="' + receipt.generation + '"';
      assert.equal(headers['server-timing'],timing);
      assert.equal(headers['x-nextjs-deployment-id'],receipt.deployment);
      assert.ok(headers['content-security-policy']);
      let served = false;
      await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (request.method() !== 'GET' || url.origin !== site) return route.abort();
        if (request.isNavigationRequest() && url.href === target && !served) {
          served = true;
          return route.fulfill({body:html, headers:{'content-type':'text/html; charset=utf-8',
            'content-security-policy':headers['content-security-policy'], 'server-timing':timing,
            'x-nextjs-deployment-id':receipt.deployment, 'cache-control':'private, no-store'}});
        }
        if (url.pathname.startsWith(prefix)) {
          const name = url.pathname.slice(prefix.length);
          if (current(name, url.search) && Object.hasOwn(mime,name.split('.').at(-1))) {
            assets.add(name);
            return route.fulfill({body:readFileSync(join(directory,name)), contentType:mime[name.split('.').at(-1)]});
          }
          errors.push('asset');
        }
        return route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      page.on('pageerror',error => errors.push(error.name));
      page.on('console',event => {
        if (event.type() === 'error' && /hydration failed|Minified React error #(?:418|423|425)/i.test(event.text()))
          errors.push('hydration');
      });
      await page.goto(target,{waitUntil:'domcontentloaded'});
      assert.deepEqual(errors,[]);
      assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'),target);
      assert.ok(await page.title());
      assert.ok(await page.evaluate(gen => performance.getEntriesByType('navigation')[0].serverTiming
        .some(entry => entry.name === 'verdict-pilot' && entry.description === gen),receipt.generation));
      const button = page.getByRole('button',{name:index ? 'Open search' : 'Sign In',exact:true}).first();
      await button.click();
      const control = index ? page.getByLabel('Search games',{exact:true}).first() : page.getByRole('dialog').locator('#auth-email');
      await control.waitFor({state:'visible'});
      assert.equal(page.url(),target);
      assert.ok([...assets].some(n => n.endsWith('.js')) && [...assets].some(n => n.endsWith('.css')));
      assert.deepEqual(errors,[]);
      results.push({path,width,files:assets.size,control:index ? 'search' : 'login'});
      await context.close();
    }
    return {generation:receipt.generation,results};
  } finally {
    await browser.close();
  }
}
