import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 4700 + Math.floor(Math.random() * 90);
const srv = spawn(process.execPath, ['src/server/index.js'], { env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test' }, stdio: 'ignore' });
await wait(2000);
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
const mobile = process.env.MOB === '1';
const page = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: mobile, isMobile: mobile });
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
await page.waitForSelector('#btn-go:not([disabled])', { timeout: 60000 });
await page.fill('#in-name', 'Ace');
await page.$eval('#btn-go', (el) => el.click());
await page.waitForSelector('#screen-hangar:not(.hidden)', { timeout: 60000 });
await page.addStyleTag({ content: '#screen-hangar > *:not(canvas) { visibility: hidden !important }' });
for (const q of (process.env.QS || 'low,med,high').split(',')) {
  await page.evaluate((q) => { const s = document.querySelector('#set-quality'); s.value = q; s.dispatchEvent(new Event('change')); }, q);
  if (process.env.ENVI) await page.evaluate((v) => (window.__sky.hangar.scene.environmentIntensity = +v), process.env.ENVI);
  await wait(3500);
  await page.screenshot({ path: `${process.argv[2]}/h-${q}.png` });
}
await browser.close(); srv.kill();
