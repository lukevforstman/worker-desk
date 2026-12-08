// Reproduces the v0.3 "Failed to fetch" observations in a real browser (Chrome via Playwright).
// Not part of CI. Needs Playwright installed globally and Chrome at /usr/bin/google-chrome.
// Usage: start `node baseline/v0.3/server.mjs` (DEMO_DB=/tmp/x.sqlite), then
//   node baseline/repro/fetch-failure.mjs served|localhost|file|stopped

import { createRequire } from 'node:module';
const require = createRequire('/opt/node22/lib/node_modules/');
const { chromium } = require('playwright');
const log = (...a) => console.log(...a);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
async function scenario(name, url, fn) {
  const page = await browser.newPage();
  const msgs = [];
  page.on('console', m => msgs.push(`console.${m.type()}: ${m.text()}`));
  page.on('requestfailed', r => msgs.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
  try {
    await page.goto(url, { timeout: 8000 });
    await page.waitForTimeout(800);
    if (fn) await fn(page);
    log(`\n## ${name} (${url})`);
    log('error box:', JSON.stringify(await page.textContent('#error').catch(() => 'n/a')));
    log('reply box:', JSON.stringify(await page.textContent('#reply').catch(() => 'n/a')));
    log('queue:', JSON.stringify((await page.textContent('#queue').catch(() => 'n/a'))?.slice(0, 200)));
  } catch (e) { log(`\n## ${name} (${url})\nnavigation error: ${e.message.split('\n')[0]}`); }
  msgs.forEach(m => log('  ' + m));
  await page.close();
}
const runFlows = async (page) => {
  await page.click('text=FAQ example'); await page.click('#submit'); await page.waitForTimeout(500);
  const faq = await page.textContent('#reply');
  await page.click('text=Payroll example'); await page.click('#submit'); await page.waitForTimeout(500);
  await page.click('text=Claim case'); await page.waitForTimeout(400);
  await page.check('.case input[type=checkbox]'); await page.click('text=Resolve case'); await page.waitForTimeout(400);
  log('FAQ flow reply:', JSON.stringify(faq.slice(0, 120)));
};
const which = process.argv[2];
if (which === 'served') await scenario('A served at 127.0.0.1', 'http://127.0.0.1:8787/', runFlows);
if (which === 'localhost') await scenario('B served via localhost', 'http://localhost:8787/');
if (which === 'file') await scenario('C index.html opened as a file', 'file://' + new URL('../v0.3/index.html', import.meta.url).pathname + '', async p => { await p.click('text=FAQ example'); await p.click('#submit'); await p.waitForTimeout(500); });
if (which === 'stopped') {
  const page = await browser.newPage(); const msgs=[];
  page.on('console', m => msgs.push(`console.${m.type()}: ${m.text()}`));
  await page.goto('http://127.0.0.1:8787/'); await page.waitForTimeout(500);
  console.log('READY'); await new Promise(r => process.stdin.once('data', r));
  await page.click('text=FAQ example'); await page.click('#submit'); await page.waitForTimeout(800);
  log('\n## D server stopped after page load');
  log('reply box:', JSON.stringify(await page.textContent('#reply'))); msgs.forEach(m => log('  ' + m));
}
await browser.close();
