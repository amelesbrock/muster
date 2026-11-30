// Wound tracker in a game + Heroes of the Uprising detachment block on the Sanctus datasheet
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const p = await (await b.newContext({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true })).newPage();
const errs=[]; p.on('pageerror',e=>errs.push(e.message));
await p.goto('http://localhost:8765/'); await p.waitForTimeout(800);
await p.locator('[data-act=newList]').click(); await p.waitForTimeout(300);
await p.fill('#nlName','GSC'); await p.locator('[data-act=nlFaction][data-id=GC]').click(); await p.locator('[data-act=nlCreate]').click(); await p.waitForTimeout(800);
await p.evaluate(() => { const m=window.__muster; const l=m.S.lists.at(-1); const f=m.factions.get('GC');
  const d=f.detachments.find(x=>x.n==='Heroes of the Uprising'); l.detachments=[d.id]; l.disposition=d.fd?.[0];
  const U=n=>f.units.find(u=>u.n===n);
  const atj=U('Atalan Jackals'); const neo=U('Neophyte Hybrids');
  l.units=[{uid:'a',unitId:neo.id,name:'Neophyte Hybrids',cost:neo.c.findIndex(c=>c.models===10),wg:{}},{uid:'b',unitId:U('Sanctus').id,name:'Sanctus',cost:0,wg:{},attachTo:'a'},{uid:'c',unitId:atj.id,name:'Atalan Jackals',cost:0,wg:{}},{uid:'d',unitId:U('Goliath Rockgrinder').id,name:'Goliath Rockgrinder',cost:0,wg:{}}]; });
// datasheet with detachment block
await p.locator('[data-act=tab][data-tab=battle]').click(); await p.waitForTimeout(200); await p.locator('[data-act=tab][data-tab=army]').click(); await p.waitForTimeout(400);
await p.locator('.entry:has-text("Sanctus")').click(); await p.waitForTimeout(400);
console.log('det block:', (await p.locator('.detfx').first().innerText()).replace(/\s+/g,' '));
await p.screenshot({path:'/tmp/det.png'});
await p.goBack(); await p.waitForTimeout(300);
// start game
await p.locator('[data-act=tab][data-tab=battle]').click(); await p.waitForTimeout(300);
await p.locator('[data-act=newGame]').click(); await p.waitForTimeout(400);
await p.selectOption('#ngList0', { label: await p.locator('#ngList0 option').nth(1).innerText() }).catch(()=>{});
await p.locator('[data-act=ngStart]').click(); await p.waitForTimeout(800);
await p.locator('[data-act=woundOpen][data-i="0"]').click(); await p.waitForTimeout(500);
const hit = async (uid, n, v='hit') => { for (let k=0;k<n;k++){ await p.locator(`[data-act=wnd][data-uid=${uid}][data-v=${v}]`).click(); await p.waitForTimeout(60);} };
await hit('c', 3); await hit('d', 8); await hit('a', 10, 'model'); await hit('b', 3);
console.log('rows:', (await p.locator('.wdrow').allInnerTexts()).map(x=>x.replace(/\s+/g,' ').replace(/↺.*$/,'')).join(' || '));
await p.screenshot({path:'/tmp/wt.png', fullPage:false});
await p.goBack(); await p.waitForTimeout(300);
console.log('card link:', await p.locator('[data-act=woundOpen][data-i="0"]').innerText());
console.log('errors', errs); await b.close();
