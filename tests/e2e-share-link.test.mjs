// Short share links: compact round trip, pasted inside a message, and import on opening the link
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const ctx = await b.newContext({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true });
const p = await ctx.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(e.message));
await p.goto('http://localhost:8765/'); await p.waitForTimeout(800);
const r = await p.evaluate(async () => { const m=window.__muster; const f=await m.getFaction('GC');
  const pick=(n)=>f.units.find(u=>u.n===n)||f.units[n.length%f.units.length];
  const names=['Neophyte Hybrids','Acolyte Hybrids with Autopistols','Primus','Sanctus','Kelermorph','Goliath Rockgrinder','Atalan Jackals','Aberrants','Abominant','Biophagus','Jackal Alphus','Goliath Truck','Achilles Ridgerunners','Purestrain Genestealers','Magus','Patriarch'];
  const l={id:'x',name:'Cult of the Four-Armed Emperor',factionId:'GC',factionName:f.n,size:'strike',limits:{pts:2000,dup:3,dp:3},detachments:[f.detachments[0].id],disposition:'',units:names.map((n,k)=>({uid:'u'+k,unitId:pick(n).id,cost:0,enh:'',warlord:k===2,attachTo:k===3?'u0':'',wg:{},ex:[],name:n,notes:''}))};
  l.limits = {...l.limits};
  const link = await m.shareLink ? '' : '';
  const code = await m.encodeList(l);
  const back = await m.decodeList('Here you go! https://amelesbrock.github.io/muster/#i='+code+' cheers');
  const back2 = await m.decodeList(code);
  const oldLen = ('MUSTER2:'+btoa(unescape(encodeURIComponent(JSON.stringify({v:2,n:l.name,f:l.factionId,s:l.size,L:l.limits,d:l.detachments,fd:'',u:l.units.map(e=>[e.unitId,0,'',e.warlord?1:0,'',e.name,null,e.uid,e.attachTo,[],{}])}))))).length;
  return {len: code.length, oldLen, units: back.u.length, attach: back.u[3][8], warlord: back.u[2][3], same: JSON.stringify(back)===JSON.stringify(back2), f: back.f, n: back.n};
});
console.log(r);
// link import flow
const code = await p.evaluate(async()=>{const m=window.__muster; const f=await m.getFaction('LoV'); return m.encodeList({id:'y',name:'Votann test',factionId:'LoV',size:'strike',limits:{pts:2000},detachments:[],disposition:'',units:[{uid:'a',unitId:f.units[5].id,cost:0,wg:{},ex:[]}]});});
const p2 = await ctx.newPage(); p2.on('pageerror',e=>errs.push(e.message)); await p2.goto('http://localhost:8765/#i='+code); await p2.waitForTimeout(1500);
console.log('prompt:', (await p2.locator('.sheet').last().innerText()).replace(/\s+/g,' ')); await p2.locator('.sheet button:has-text("Import")').last().click(); await p2.waitForTimeout(1500);
console.log('after link:', await p2.evaluate(()=>window.__muster.S.lists.map(l=>l.name+'/'+l.owner+'/'+l.units.length).join(', ')), 'url', p2.url());
console.log('errors', errs); await b.close();
