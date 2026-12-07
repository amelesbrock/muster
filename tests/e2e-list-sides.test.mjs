// My lists / Enemy lists split; imported lists default to Enemy
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const p = await (await b.newContext({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true })).newPage();
const errs=[]; p.on('pageerror',e=>errs.push(e.message));
await p.goto('http://localhost:8765/'); await p.waitForTimeout(800);
await p.locator('[data-act=newList]').click(); await p.waitForTimeout(300);
await p.fill('#nlName','My GSC'); await p.locator('[data-act=nlFaction][data-id=GC]').click(); await p.locator('[data-act=nlCreate]').click(); await p.waitForTimeout(800);
const code = await p.evaluate(()=>{const m=window.__muster; return m.encodeList(m.S.lists.at(-1));});
await p.goBack(); await p.waitForTimeout(400);
await p.locator('[data-act=importList]').click(); await p.waitForTimeout(300);
await p.locator('.sheet textarea, .sheet input').first().fill(code); await p.locator('.sheet button:has-text("Import")').click(); await p.waitForTimeout(1200);
await p.goto('http://localhost:8765/'); await p.waitForTimeout(800);
console.log('seg:', (await p.locator('[data-act=listSide]').allInnerTexts()).join(' | '), '· mine cards:', await p.locator('.list-card').count());
await p.locator('[data-act=listSide][data-v=enemy]').click(); await p.waitForTimeout(300);
console.log('enemy cards:', (await p.locator('.list-card .lc-name').allInnerTexts()).join(','));
await p.screenshot({path:'/tmp/ls.png'});
console.log('errors', errs); await b.close();
