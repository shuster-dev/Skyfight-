import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 4700 + Math.floor(Math.random() * 90);
const srv = spawn(process.execPath, ['src/server/index.js'], { env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test' }, stdio: 'ignore' });
await wait(2000);
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
await page.waitForSelector('#btn-go:not([disabled])', { timeout: 60000 });
await page.addStyleTag({ content: '.screen, #corner { display: none !important }' });
await page.evaluate(() => { const S = window.__sky; S.mode = 'look'; S.camera.position.set(-80, 160, -40); S.camera.up.set(0, 1, 0); S.camera.lookAt(380, 60, -380); });
for (const q of ['low', 'med', 'high']) {
  await page.evaluate((q) => { const s = document.querySelector('#set-quality'); s.value = q; s.dispatchEvent(new Event('change')); }, q);
  await wait(3000);
  await page.screenshot({ path: `${process.argv[2]}/w-${q}.png` });
}
await browser.close(); srv.kill();
