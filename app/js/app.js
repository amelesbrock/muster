// Muster — 11th edition army builder, battle tracker and stratagem reference.
// Data: Wahapedia export, compiled at build time into ./data (see scripts/compile.py).
import * as store from './store.js';
import * as data from './data.js';
import { weaponCounts, wargearPts, optionMax, starMax, modelTypes } from './wargear.js';

// ================================================================= state
const SIZES = {
  incursion: { label: 'Incursion', pts: 1000, dp: 2, enh: 2, unit: 2 },
  strike: { label: 'Strike Force', pts: 2000, dp: 3, enh: 4, unit: 3 },
};
const PHASES = [
  { k: 'command', label: 'Command' },
  { k: 'movement', label: 'Movement' },
  { k: 'shooting', label: 'Shooting' },
  { k: 'charge', label: 'Charge' },
  { k: 'fight', label: 'Fight' },
];

const S = {
  tab: 'army',
  openListId: null,
  lists: [],
  games: [],
  activeGameId: null,
  index: null,
  core: null,
  cached: [], // faction ids on this device
  settings: {
    caps: { primary: 50, secondary: 45, secondaryRound: 15, battleReady: 10, total: 100 },
    showLegends: false,
    keepAwake: true,
  },
  strat: { side: 'mine', listId: '', oppFaction: '', oppDets: [], allDets: false, core: true, phase: '', turn: '', q: '', open: {} },
  showIssues: true,
  collection: {}, // { [datasheet name key]: { n: models owned, note } }
  collView: null, // { factionId, q, open: {} } while the collection screen is open
  pickOwned: false,
};
const factions = new Map();
let deferredInstall = null;

// ================================================================= utils
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? String(iso).slice(0, 10) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

// Wahapedia descriptions are HTML: keep simple formatting, drop links, scripts and attributes
const ALLOWED = new Set(['B', 'STRONG', 'I', 'EM', 'BR', 'P', 'UL', 'OL', 'LI', 'SPAN', 'DIV', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'SUP', 'SUB']);
const sanCache = new Map();
// Wahapedia sets keywords in a small-caps font, so its text has words like "MAgUS" or "INFANTRy" that look
// right there but not here: upper-case any word that is already mostly capitals
const CAPS_KEEP = new Set(['LoV', 'AdM', 'AoI']);
function fixCaps(t) {
  return t.replace(/[A-Za-z’']{3,}/g, (w) => {
    if (CAPS_KEEP.has(w) || /^[A-Z]+s$/.test(w)) return w;
    const up = (w.match(/[A-Z]/g) || []).length;
    const lo = (w.match(/[a-z]/g) || []).length;
    return lo && up / (up + lo) >= 0.6 ? w.toUpperCase() : w;
  });
}
function rich(html) {
  if (!html) return '';
  if (sanCache.has(html)) return sanCache.get(html);
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const walk = (n) => {
    for (const c of [...n.childNodes]) {
      if (c.nodeType === 1) {
        if (!ALLOWED.has(c.tagName)) {
          if (['SCRIPT', 'STYLE', 'IMG', 'IFRAME', 'OBJECT'].includes(c.tagName)) c.remove();
          else {
            walk(c);
            c.replaceWith(...c.childNodes);
          }
          continue;
        }
        const cls = c.getAttribute('class') || '';
        for (const a of [...c.attributes]) c.removeAttribute(a.name);
        if (/kwb/.test(cls)) c.setAttribute('class', 'kwd');
        if (/hi_custom/.test(cls)) c.setAttribute('class', 'subh');
        if (/redExample|blackComment/.test(cls)) c.setAttribute('class', 'callout');
        const keep = cls.split(/\s+/).filter((x) => /^caPm\w+$/.test(x));
        if (keep.length) c.setAttribute('class', keep.join(' '));
        if (/ShowFluff|legend/.test(cls)) c.setAttribute('class', 'fluff');
        walk(c);
      } else if (c.nodeType === 3) c.nodeValue = fixCaps(c.nodeValue);
      else c.remove();
    }
  };
  const root = doc.body.firstChild;
  walk(root);
  const out = root.innerHTML;
  if (sanCache.size > 3000) sanCache.clear();
  sanCache.set(html, out);
  return out;
}
const plain = (html) => {
  const d = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
  return fixCaps(d.body.textContent || '');
};

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    showSheet(() => `${head('Copy this')}<div class="sheet-body"><textarea class="copybox" readonly>${esc(text)}</textarea></div>`);
  }
}
async function shareText(title, text) {
  if (navigator.share) {
    try {
      await navigator.share({ title, text });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  copyText(text);
}

function showBusy(msg) {
  $('#busy .busy-msg').textContent = msg;
  $('#busy').classList.add('show');
}
const hideBusy = () => $('#busy').classList.remove('show');

// ================================================================= persistence
async function save(what) {
  if (!what || what === 'lists') await store.set('kv', 'lists', S.lists);
  if (!what || what === 'games') await store.set('kv', 'games', S.games);
  if (!what || what === 'collection') await store.set('kv', 'collection', S.collection);
  if (!what || what === 'settings') await store.set('kv', 'settings', { ...S.settings, activeGameId: S.activeGameId, strat: { ...S.strat, open: {}, q: '' } });
}

async function getFaction(id) {
  if (!id) return null;
  if (factions.has(id)) return factions.get(id);
  const f = await data.cachedFaction(id);
  if (f) factions.set(id, f);
  return f;
}

async function ensureIndex() {
  if (S.index) return S.index;
  showBusy('Getting faction list…');
  try {
    S.index = await data.fetchIndex();
  } finally {
    hideBusy();
  }
  return S.index;
}

async function ensureFaction(id) {
  const f = await getFaction(id);
  if (f) return f;
  const idx = await ensureIndex();
  const name = idx.factions.find((x) => x.id === id)?.n || id;
  showBusy(`Downloading ${name}…`);
  try {
    const nf = await data.downloadFaction(id, idx.built);
    factions.set(id, nf);
    S.cached = await data.cachedFactionIds();
    if (!S.core) S.core = await data.downloadCore().catch(() => null);
    if (!S.missions) S.missions = await data.downloadMissions().catch(() => null);
    return nf;
  } finally {
    hideBusy();
  }
}

// ================================================================= list maths
const ROLE_ORDER = ['Attached units', 'Epic Hero', 'Character', 'Battleline', 'Infantry', 'Mounted', 'Monster', 'Vehicle', 'Dedicated Transport', 'Fortification', 'Other'];
// Slimmed-down sections: characters first, then by battlefield role.
// Vehicles with a transport capacity stay Vehicles; only true Dedicated Transports get their own section.
function roleGroup(u) {
  if (!u) return 'Other';
  const r = (u.role || '').toLowerCase();
  const kw = u.kw.map((k) => k.toLowerCase());
  if (u.epic || r.includes('epic hero')) return 'Epic Hero';
  if (u.character || r.includes('character')) return 'Character';
  if (u.battleline || r === 'battleline') return 'Battleline';
  if (u.dt || r.startsWith('dedicated')) return 'Dedicated Transport';
  if (r.startsWith('fortification') || kw.includes('fortification')) return 'Fortification';
  if (kw.includes('monster') || r.startsWith('monster')) return 'Monster';
  if (/vehicle|walker|transport|aircraft|titanic|artillery/.test(r) || kw.includes('vehicle')) return 'Vehicle';
  if (/mounted|beast|cavalry/.test(r) || kw.includes('mounted')) return 'Mounted';
  if (/infantry|swarm/.test(r) || kw.includes('infantry')) return 'Infantry';
  return 'Other';
}
const roleRank = (r) => {
  const i = ROLE_ORDER.indexOf(r);
  return i < 0 ? ROLE_ORDER.length - 2 : i;
};

const limitsOf = (l) => l.limits || SIZES.strike;
const sizeKey = (l) => (SIZES[l.size] ? l.size : 'strike');

// Which copy of this datasheet is the entry (1st, 2nd, 3rd…) — stepped costs depend on it
function copyNo(e, l) {
  if (!l) return 1;
  let n = 0;
  for (const x of l.units) {
    if (x.unitId === e.unitId) n++;
    if (x.uid === e.uid) return n;
  }
  return 1;
}
function costOpt(u, e, l) {
  if (!u || !u.c.length) return { pts: 0, d: '' };
  const base = u.c[Math.min(e.cost || 0, u.c.length - 1)];
  const n = copyNo(e, l);
  const step = (u.cs || []).filter((s) => s.from <= n).sort((a, b) => b.from - a.from)[0];
  if (!step) return base;
  const row = step.rows.find((r) => r.models != null && r.models === base.models) || step.rows[Math.min(e.cost || 0, step.rows.length - 1)];
  return row ? { ...row, step: step.label } : base;
}
function entryPts(e, f, l) {
  if (e.ptsOverride != null && e.ptsOverride !== '') return +e.ptsOverride || 0;
  const u = f && f.unitById.get(e.unitId);
  if (!u) return e.lastPts || 0;
  let p = costOpt(u, e, l).pts;
  p += entryWargear(e, u, l).pts;
  for (const k of e.ex || []) {
    const [b, r] = k.split(':').map(Number);
    p += u.cx?.[b]?.rows?.[r]?.pts || 0;
  }
  const en = e.enh && f.enhById.get(e.enh);
  if (en) p += en.pts;
  return p;
}
// Model count of an entry (from the chosen size, else the smallest composition)
function entryModels(e, u, l) {
  const c = costOpt(u, e, l);
  if (c.models) return c.models;
  const m = /(\d+)\s+models?/.exec(c.d || '');
  return m ? +m[1] : 1;
}
function entryWargear(e, u, l) {
  const wc = weaponCounts(u, entryModels(e, u, l), e.wg || {});
  const wp = wargearPts(u, wc.counts);
  return { ...wc, pts: wp.pts, lines: wp.lines };
}
const isUnlocked = (u, l) => !u.xg || !(u.xu || []).length || (l.detachments || []).some((d) => u.xu.includes(d));
const listPts = (l, f) => l.units.reduce((t, e) => t + entryPts(e, f, l), 0);
const listDp = (l, f) => (l.detachments || []).reduce((t, id) => t + (f.detById.get(id)?.dp || 0), 0);

function validate(l, f) {
  const out = [];
  if (!f) return [{ level: 'warn', msg: 'Faction data not on this device yet.' }];
  const L = limitsOf(l);
  const pts = listPts(l, f);
  if (pts > L.pts) out.push({ level: 'error', msg: `Over the points limit by ${pts - L.pts}.` });
  const dp = listDp(l, f);
  if (!l.detachments.length) out.push({ level: 'warn', msg: 'No detachment chosen.' });
  if (dp > L.dp) out.push({ level: 'error', msg: `Detachments cost ${dp} DP — limit is ${L.dp}.` });
  // per-unit detachment keyword (e.g. Marks of Chaos): every eligible unit needs one, attached characters must match
  for (const e of l.units) {
    const u = f.unitById.get(e.unitId);
    const mi = markInfo(u, l, f);
    if (!mi) continue;
    const mk = entryMark(e, u, l, f);
    if (!mk) out.push({ level: 'warn', msg: `${e.name}: pick a keyword for ${mi.name}.` });
    const host = e.attachTo && l.units.find((x) => x.uid === e.attachTo);
    const hu = host && f.unitById.get(host.unitId);
    const hm = hu && markInfo(hu, l, f) ? entryMark(host, hu, l, f) : '';
    if (mk && hm && mk !== hm) out.push({ level: 'error', msg: `${e.name} (${titleKw(mk)}) can't lead ${host.name} (${titleKw(hm)}) — ${mi.name} must match.` });
  }
  const tagSeen = new Map();
  for (const id of l.detachments) {
    const d = f.detById.get(id);
    for (const t of d?.tags || []) {
      if (tagSeen.has(t)) out.push({ level: 'error', msg: `${tagSeen.get(t)} and ${d.n} both have the ${t} tag — they can't be combined.` });
      else tagSeen.set(t, d.n);
    }
    for (const x of d?.restrict || []) {
      if (/ tag /i.test(x)) continue;
      // "You cannot include units with any of the following keywords …: AIRCRAFT ; COMMISSAR ; EPIC HERO"
      const ban = /cannot include units with any of the following keywords[^:]*:\s*(.+)$/i.exec(x);
      if (ban) {
        const kws = ban[1].split(/\s*[;,]\s*/).map((k) => k.replace(/\.$/, '').trim().toLowerCase()).filter(Boolean);
        const borrowed = (f.crossovers || []).filter((c) => c.unlock.includes(d.id)).map((c) => c.n);
        for (const e of l.units) {
          const u = f.unitById.get(e.unitId);
          if (!u || (borrowed.length && !borrowed.includes(u.xg))) continue;
          const hit = kws.find((k) => u.kw.some((kw) => kw.toLowerCase() === k) || u.n.toLowerCase() === k);
          if (hit) out.push({ level: 'error', msg: `${u.n} can't be taken through ${d.n} (${hit.toUpperCase()} units are excluded).` });
        }
        continue;
      }
      out.push({ level: 'warn', msg: `${d.n}: ${x}` });
    }
  }
  const disp = dispositionsOf(l, f);
  if (l.detachments.length && !l.disposition) out.push({ level: 'warn', msg: 'No Force Disposition chosen.' });
  else if (l.disposition && !disp.includes(l.disposition)) out.push({ level: 'warn', msg: `${l.disposition} isn't granted by your detachments.` });
  const counts = new Map();
  for (const e of l.units) counts.set(e.unitId, (counts.get(e.unitId) || 0) + 1);
  for (const [id, n] of counts) {
    const u = f.unitById.get(id);
    if (!u) continue;
    const max = u.epic ? 1 : u.battleline ? L.unit * 2 : L.unit;
    if (n > max) out.push({ level: 'error', msg: `${u.n}: ${n} taken, max ${max}${u.epic ? ' (Epic Hero)' : ''}.` });
  }
  const withEnh = l.units.filter((e) => e.enh);
  if (withEnh.length > L.enh) out.push({ level: 'error', msg: `${withEnh.length} enhancements — limit is ${L.enh}.` });
  const seen = new Set();
  for (const e of withEnh) {
    const en = f.enhById.get(e.enh);
    const u = f.unitById.get(e.unitId);
    if (!en) continue;
    if (seen.has(en.id)) out.push({ level: 'error', msg: `${en.n} taken more than once.` });
    seen.add(en.id);
    if (en.det && !l.detachments.includes(en.det)) out.push({ level: 'error', msg: `${en.n} needs the ${en.dn} detachment.` });
    if (u && !enhRestrictOk(en, u)) out.push({ level: 'error', msg: `${en.n} can't be taken by ${u.n}.` });
    else if (u && u.enh.length && !u.enh.includes(en.id)) out.push({ level: 'warn', msg: `${u.n} isn't listed as able to take ${en.n}.` });
    if (u && u.epic) out.push({ level: 'error', msg: `${u.n} is an Epic Hero and can't take enhancements.` });
  }
  const wl = l.units.filter((e) => e.warlord);
  if (l.units.length && !wl.length) out.push({ level: 'warn', msg: 'No Warlord chosen.' });
  if (wl.length > 1) out.push({ level: 'error', msg: 'More than one Warlord.' });
  for (const e of wl) {
    const u = f.unitById.get(e.unitId);
    if (u && !u.character) out.push({ level: 'error', msg: `${u.n} isn't a Character, so can't be Warlord.` });
  }
  const onHost = new Map();
  for (const e of l.units) {
    if (!e.attachTo) continue;
    const host = l.units.find((x) => x.uid === e.attachTo);
    const u = f.unitById.get(e.unitId);
    if (!host) continue;
    if (u && !u.leads.includes(host.unitId)) out.push({ level: 'error', msg: `${u.n} can't be attached to ${host.name}.` });
    if (!onHost.has(host.uid)) onHost.set(host.uid, { host, leaders: [], support: [] });
    onHost.get(host.uid)[u && u.sup ? 'support' : 'leaders'].push(e.name);
  }
  for (const { host, leaders, support } of onHost.values()) {
    if (leaders.length > 1) out.push({ level: 'error', msg: `${host.name} can only have one Leader (has ${leaders.join(', ')}).` });
    if (support.length > 1) out.push({ level: 'error', msg: `${host.name} can only have one Support character (has ${support.join(', ')}).` });
  }
  // allied units (e.g. Brood Brothers) often have a points cap per battle size
  for (const c of f.crossovers || []) {
    const cap = c.ptsLimit && c.ptsLimit[sizeKey(l) === 'incursion' ? 'incursion' : 'strikeforce'];
    if (!cap) continue;
    const used = l.units.filter((e) => f.unitById.get(e.unitId)?.xg === c.n).reduce((t, e) => t + entryPts(e, f, l), 0);
    if (used > cap) out.push({ level: 'error', msg: `${c.n} units total ${used} pts — the limit is ${cap} pts at this battle size.` });
  }
  for (const e of l.units) {
    const u = f.unitById.get(e.unitId);
    if (u && !isUnlocked(u, l)) out.push({ level: 'error', msg: `${u.n} (${u.xg}) needs the ${u.xu.map((id) => f.detById.get(id)?.n).filter(Boolean).join(' or ')} detachment.` });
    if (u && u.legends) out.push({ level: 'warn', msg: `${u.n} is a Legends unit — not usable in matched play.` });
  }
  for (const w of collectionShortfalls(l, f)) out.push({ level: 'warn', msg: w });
  for (const e of l.units) if (!f.unitById.get(e.unitId)) out.push({ level: 'warn', msg: `${e.name} is no longer in the data (kept at ${e.lastPts || 0} pts).` });
  return out;
}

function dispositionsOf(l, f) {
  const s = new Set();
  for (const id of l.detachments || []) for (const d of f.detById.get(id)?.fd || []) s.add(d);
  return [...s];
}

// Entries ordered by role, with attached characters directly after their bodyguard
// Sections of the list. Each item is either one entry, or a linked group:
// a bodyguard unit with the Leader/Support characters attached to it, shown side by side.
function groupEntries(l, f) {
  const linked = new Map();
  for (const e of l.units) {
    if (e.attachTo && l.units.some((x) => x.uid === e.attachTo)) {
      if (!linked.has(e.attachTo)) linked.set(e.attachTo, []);
      linked.get(e.attachTo).push(e);
    }
  }
  const groups = new Map();
  const put = (role, item) => {
    if (!groups.has(role)) groups.set(role, []);
    groups.get(role).push(item);
  };
  for (const e of l.units) {
    if (e.attachTo && l.units.some((x) => x.uid === e.attachTo)) continue;
    if (linked.has(e.uid)) put('Attached units', { members: [...linked.get(e.uid), e] });
    else put(roleGroup(f && f.unitById.get(e.unitId)), { members: [e] });
  }
  return [...groups.entries()].sort((a, b) => roleRank(a[0]) - roleRank(b[0]));
}
const itemPts = (it, f, l) => it.members.reduce((t, e) => t + entryPts(e, f, l), 0);

// "2× Heavy stubber, 1× Flamer" from the chosen wargear options
function wargearSummary(e, u, l) {
  if (!e.wg) return '';
  const wc = entryWargear(e, u, l);
  const out = [];
  for (const o of wc.opts) {
    for (const [ci, n] of Object.entries(e.wg[o.i] || {})) if (n && o.choices[+ci]) out.push(`${n}× ${o.choices[+ci].label.replace(/^1\s+/, '')}`);
  }
  return out.join(', ');
}
function listAsText(l, f) {
  const L = limitsOf(l);
  const dets = l.detachments.map((id) => f.detById.get(id)).filter(Boolean);
  const lines = [
    `${l.name} — ${listPts(l, f)}/${L.pts} pts`,
    `${l.factionName} · ${dets.map((d) => `${d.n} (${d.dp} DP)`).join(' + ') || 'no detachment'}`,
    l.disposition ? `Force Disposition: ${l.disposition}` : '',
    '',
  ].filter((x, i) => x || i === 3);
  for (const [role, items] of groupEntries(l, f)) {
    lines.push(role.toUpperCase());
    for (const it of items) {
      if (it.members.length > 1) lines.push(`🔗 ${it.members.map((e) => e.name).join(' + ')} — ${itemPts(it, f, l)} pts`);
      for (const e of it.members) {
        const u = f.unitById.get(e.unitId);
        const en = e.enh && f.enhById.get(e.enh);
        const bits = [];
        if (u && u.c.length > 1) bits.push(costOpt(u, e, l).d);
        if (e.warlord) bits.push('Warlord');
        if (en) bits.push(`${en.n} +${en.pts}`);
        lines.push(`${it.members.length > 1 ? '   • ' : '• '}${e.name}${bits.length ? ' [' + bits.join(', ') + ']' : ''} — ${entryPts(e, f, l)} pts`);
        const ws = u ? wargearSummary(e, u, l) : '';
        if (ws) lines.push(`     ${ws}`);
        if (e.notes) lines.push(`     ${e.notes.replace(/\n/g, '; ')}`);
      }
    }
    lines.push('');
  }
  lines.push('Made with Muster · data powered by Wahapedia');
  return lines.join('\n');
}

// Share codes. v3: compact arrays, deflate-compressed, base64url, sent as a link that imports on open:
//   https://…/muster/#i=<code>     (older MUSTER2:<base64 JSON> codes still import)
const SHARE_BASE = location.origin + location.pathname.replace(/index\.html$/, '');
const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
const trimArr = (a) => {
  while (a.length && [null, '', 0, undefined].includes(a[a.length - 1]) || (a.length && Array.isArray(a[a.length - 1]) && !a[a.length - 1].length) || (a.length && a[a.length - 1] && typeof a[a.length - 1] === 'object' && !Array.isArray(a[a.length - 1]) && !Object.keys(a[a.length - 1]).length)) a.pop();
  return a;
};
async function encodeList(l) {
  const idx = new Map(l.units.map((e, k) => [e.uid, k]));
  const lim = JSON.stringify(l.limits) === JSON.stringify(SIZES[l.size] || {}) ? 0 : l.limits;
  const d = trimArr([3, l.name, l.factionId, l.size, l.detachments, l.disposition || '', l.units.map((e) => trimArr([e.unitId, e.cost || 0, e.enh || '', e.warlord ? 1 : 0, e.attachTo && idx.has(e.attachTo) ? idx.get(e.attachTo) + 1 : 0, e.wg || {}, e.ex || [], e.ptsOverride ?? null, e.notes || ''])), lim]);
  const json = new TextEncoder().encode(JSON.stringify(d));
  if ('CompressionStream' in window) {
    try {
      return 'z' + b64u(await pipe(json, new CompressionStream('deflate-raw')));
    } catch {}
  }
  return 'j' + b64u(json);
}
async function shareLink(l) {
  return SHARE_BASE + '#i=' + (await encodeList(l));
}
// Accepts a link, a bare code, or a whole pasted message containing either
async function decodeList(text) {
  text = String(text || '');
  const old = /MUSTER2:([A-Za-z0-9_\-]+)/.exec(text);
  if (old) {
    const d = JSON.parse(decodeURIComponent(escape(atob(old[1].replace(/-/g, '+').replace(/_/g, '/')))));
    if (d.v !== 2 || !d.f) throw new Error('bad');
    return d;
  }
  const m = /#i=([zj][A-Za-z0-9_\-]+)/.exec(text) || /(?:^|\s)([zj][A-Za-z0-9_\-]{12,})(?:\s|$)/.exec(text.trim());
  if (!m) throw new Error('bad');
  const code = m[1];
  let bytes = unb64u(code.slice(1));
  if (code[0] === 'z') bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
  const a = JSON.parse(new TextDecoder().decode(bytes));
  if (a[0] !== 3 || !a[2]) throw new Error('bad');
  const units = (a[6] || []).map((u, k) => [u[0], u[1] || 0, u[2] || '', u[3] || 0, u[8] || '', '', u[7] ?? null, 'k' + k, u[4] ? 'k' + (u[4] - 1) : '', u[6] || [], u[5] || {}]);
  return { v: 2, n: a[1], f: a[2], s: a[3] || 'strike', d: a[4] || [], fd: a[5] || '', L: a[7] || { ...(SIZES[a[3]] || SIZES.strike) }, u: units };
}

async function importFromText(code) {
  let d;
  try {
    d = await decodeList(code);
  } catch {
    return toast("That isn't a Muster list link or code");
  }
  let f;
  try {
    f = await ensureFaction(d.f);
  } catch (e) {
    return toast(e.message);
  }
  const map = new Map();
  const units = d.u.map(([unitId, cost, enh, wl, notes, name, po, oldUid, attachTo, ex, wg]) => {
    const nu = uid();
    map.set(oldUid, nu);
    return { uid: nu, unitId, cost, enh, warlord: !!wl, notes, ptsOverride: po ?? null, attachTo, ex: ex || [], wg: wg || {}, name: f.unitById.get(unitId)?.n || name, lastPts: 0 };
  });
  units.forEach((e) => (e.attachTo = map.get(e.attachTo) || ''));
  const l = { id: uid(), name: d.n || 'Imported list', factionId: d.f, factionName: f.n, size: d.s || 'strike', limits: d.L || { ...SIZES.strike }, detachments: d.d || [], disposition: d.fd || '', units, owner: 'enemy', created: Date.now(), updated: Date.now() };
  S.lists.push(l);
  listSide = 'enemy';
  await save('lists');
  S.tab = 'army';
  S.openListId = l.id;
  render();
  toast('List imported');
}

// ================================================================= sheets
const sheets = [];
let confirmResolve = null;
let promptResolve = null;
const head = (title, extra = '') => `<div class="sheet-head"><h2>${esc(title)}</h2>${extra}<button class="icon" data-act="closeSheet" aria-label="Close">✕</button></div>`;
function showSheet(render, opts = {}) {
  sheets.push({ render, opts });
  renderSheets();
}
function closeSheet() {
  const s = sheets.pop();
  renderSheets();
  if (s && s.opts.onClose) s.opts.onClose();
}
function closeAllSheets() {
  sheets.length = 0;
  renderSheets();
}
// ---- collection: boxes owned per datasheet, each box being the datasheet's smallest unit size
// (keyed by name, so a unit counts in every army it appears in). Boxes combine into bigger units:
// two boxes of 5 Acolytes make one unit of 10.
const ckey = (name) => String(name || '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
function blockSize(u) {
  const sizes = u.c.map((x) => x.models).filter(Boolean);
  return sizes.length ? Math.min(...sizes) : 1;
}
function blocksOwned(u) {
  const c = S.collection[ckey(u.n)];
  if (!c) return 0;
  if (c.b == null && c.n) c.b = Math.ceil(c.n / blockSize(u)); // older saves counted models
  return c.b || 0;
}
const owned = (u) => blocksOwned(u) * blockSize(u);
const hasCollection = () => Object.values(S.collection).some((x) => (x.b ?? x.n) > 0);
const blocksFor = (u, models) => Math.ceil(models / blockSize(u));
// "2×5" for squads, just "2" for single-model units (characters, vehicles, monsters)
const fmtB = (n, bs) => (bs === 1 ? `${n}` : `${n}×${bs}`);
// boxes still available for this entry (owned minus those used by other entries)
function freeBlocks(u, e, l, f) {
  let usedElsewhere = 0;
  for (const x of l.units) {
    if (x.uid === e.uid) continue;
    const ux = f.unitById.get(x.unitId);
    if (ux && ckey(ux.n) === ckey(u.n)) usedElsewhere += blocksFor(ux, entryModels(x, ux, l));
  }
  return Math.max(0, blocksOwned(u) - usedElsewhere);
}
// boxes each datasheet uses in a list
function blocksUsed(l, f) {
  const used = new Map();
  for (const e of l.units) {
    const u = f.unitById.get(e.unitId);
    if (!u) continue;
    used.set(ckey(u.n), (used.get(ckey(u.n)) || 0) + blocksFor(u, entryModels(e, u, l)));
  }
  return used;
}
function collectionShortfalls(l, f) {
  if (!hasCollection()) return [];
  const out = [];
  for (const [k, n] of blocksUsed(l, f)) {
    const e = l.units.find((x) => ckey(f.unitById.get(x.unitId)?.n) === k);
    const u = e && f.unitById.get(e.unitId);
    if (!u) continue;
    const have = blocksOwned(u);
    const bs = blockSize(u);
    if (n > have) out.push(have ? `${u.n}: list needs ${fmtB(n, bs)}, you own ${fmtB(have, bs)}.` : `${u.n}: not in your collection.`);
  }
  return out;
}

// ---- phone Back button: mirror the app's screens in browser history ----
// depth = open sheets + an open list + being on a tab other than Army
let histDepth = 0;
let ignorePops = 0;
const navDepth = () => sheets.length + (S.tab === 'army' && (S.openListId || S.collView) ? 1 : 0) + (S.tab !== 'army' ? 1 : 0);
function syncHistory() {
  const d = navDepth();
  if (d > histDepth) {
    for (let i = histDepth; i < d; i++) history.pushState({ muster: i + 1 }, '');
    histDepth = d;
  } else if (d < histDepth) {
    ignorePops++;
    history.go(d - histDepth);
    histDepth = d;
  }
}
window.addEventListener('popstate', () => {
  if (ignorePops > 0) {
    ignorePops--;
    return;
  }
  histDepth = Math.max(0, histDepth - 1);
  if (sheets.length) {
    const top = sheets[sheets.length - 1];
    if (top.opts.onBack) top.opts.onBack();
    else closeSheet();
  } else if (S.tab === 'army' && S.collView) {
    S.collView = null;
    render();
  } else if (S.tab === 'army' && S.openListId) {
    S.openListId = null;
    S.reorder = false;
    render();
  } else if (S.tab !== 'army') {
    S.tab = 'army';
    render();
  }
  syncHistory();
});

function renderSheets() {
  setTimeout(syncHistory, 0);
  $('#sheets').innerHTML = sheets
    .map((s, i) => `<div class="scrim" data-act="${i === sheets.length - 1 ? 'closeSheet' : ''}"></div><div class="sheet ${s.opts.tall ? 'tall' : ''}" data-sheet="${i}">${s.render()}</div>`)
    .join('');
  document.body.classList.toggle('sheet-open', sheets.length > 0);
}
function rerenderTopSheet() {
  const i = sheets.length - 1;
  const el = document.querySelector(`[data-sheet="${i}"]`);
  if (!el) return renderSheets();
  const sc = el.querySelector('.sheet-body')?.scrollTop || 0;
  el.innerHTML = sheets[i].render();
  const b = el.querySelector('.sheet-body');
  if (b) b.scrollTop = sc;
}
function confirmBox(msg, ok = 'OK', danger = false) {
  return new Promise((resolve) => {
    showSheet(() => `<div class="sheet-body pad-top"><p class="confirm-msg">${esc(msg)}</p><div class="row gap"><button class="btn ghost grow" data-act="confirmNo">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'} grow" data-act="confirmYes">${esc(ok)}</button></div></div>`, { onClose: () => resolve(false) });
    confirmResolve = (v) => {
      sheets.pop();
      renderSheets();
      resolve(v);
    };
  });
}
function promptBox(title, value = '', { placeholder = '', multiline = false, ok = 'Save', numeric = false } = {}) {
  return new Promise((resolve) => {
    showSheet(
      () => `${head(title)}<div class="sheet-body">${multiline ? `<textarea id="promptInput" rows="5" placeholder="${esc(placeholder)}">${esc(value)}</textarea>` : `<input id="promptInput" ${numeric ? 'inputmode="numeric"' : ''} value="${esc(value)}" placeholder="${esc(placeholder)}">`}<button class="btn primary block" data-act="promptOk">${esc(ok)}</button></div>`,
      { onClose: () => resolve(null) }
    );
    promptResolve = (v) => {
      sheets.pop();
      renderSheets();
      resolve(v);
    };
    setTimeout(() => $('#promptInput')?.focus(), 60);
  });
}

// ================================================================= render
let keepScroll = false;
function render() {
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.tab));
  const y = window.scrollY;
  const v = $('#view');
  if (S.tab === 'army') v.innerHTML = S.collView ? viewCollection() : S.openListId ? viewList() : viewLists();
  else if (S.tab === 'battle') v.innerHTML = viewBattle();
  else v.innerHTML = viewStrats();
  window.scrollTo(0, keepScroll ? y : 0);
  keepScroll = false;
  if (S.tab === 'army' && S.openListId) hydrateList();
  if (S.tab === 'strats') hydrateStrats();
  setTimeout(syncHistory, 0);
}
const rerender = () => {
  keepScroll = true;
  render();
};
const gear = `<button class="icon" data-act="settings" aria-label="Settings">⚙</button>`;

function installBanner() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone) return '';
  if (deferredInstall) return `<div class="banner"><span>Install Muster on this device</span><button class="btn small primary" data-act="install">Install</button></div>`;
  if (/iphone|ipad|ipod/i.test(navigator.userAgent)) return `<div class="banner"><span>To install: tap <b>Share</b> then <b>Add to Home Screen</b>.</span></div>`;
  return '';
}

// ---------------------------------------------------------------- Army: lists
const isEnemy = (l) => l.owner === 'enemy';
let listSide = 'mine';
function listOptions(enemyFirst) {
  const opt = (l) => `<option value="${l.id}">${esc(l.name)} (${esc(l.factionName)})</option>`;
  const mine = S.lists.filter((l) => !isEnemy(l)).map(opt).join('');
  const enemy = S.lists.filter(isEnemy).map(opt).join('');
  const g = (label, x) => (x ? `<optgroup label="${label}">${x}</optgroup>` : '');
  return enemyFirst ? g('Enemy lists', enemy) + g('My lists', mine) : g('My lists', mine) + g('Enemy lists', enemy);
}
function viewLists() {
  const nMine = S.lists.filter((l) => !isEnemy(l)).length;
  const nEnemy = S.lists.length - nMine;
  const cards = S.lists
    .filter((l) => (listSide === 'enemy') === isEnemy(l))
    .slice()
    .sort((a, b) => (b.updated || 0) - (a.updated || 0))
    .map((l) => {
      const f = factions.get(l.factionId);
      const L = limitsOf(l);
      const pts = f ? listPts(l, f) : '—';
      const dets = f ? l.detachments.map((id) => f.detById.get(id)?.n).filter(Boolean).join(' + ') : '';
      const errs = f ? validate(l, f).filter((x) => x.level === 'error').length : 0;
      return `<button class="card list-card" data-act="openList" data-id="${l.id}"><div class="lc-main"><div class="lc-name">${esc(l.name)}</div>
        <div class="lc-sub">${esc(l.factionName)}${dets ? ' · ' + esc(dets) : ''}</div>
        <div class="lc-sub">${plural(l.units.length, 'unit')}${errs ? ` · <span class="err">${plural(errs, 'issue')}</span>` : ''}</div></div>
        <div class="lc-pts ${f && pts > L.pts ? 'err' : ''}"><b>${pts}</b><span>/ ${L.pts}</span></div></button>`;
    })
    .join('');
  return `<header class="top"><div class="brand"><span class="logo">◈</span> Muster</div><div class="grow"></div>${gear}</header>
  <main class="pad">${installBanner()}
    <button class="card coll-card" data-act="openCollection"><span class="coll-ico">📦</span><span class="grow"><b>My collection</b><br><span class="muted small">${hasCollection() ? `${Object.values(S.collection).reduce((t, x) => t + ((x.b ?? x.n) || 0), 0)} units across ${Object.values(S.collection).filter((x) => (x.b ?? x.n) > 0).length} datasheets` : 'Note the models you own, then build lists from them'}</span></span><span class="muted">›</span></button>
    <div class="seg" role="tablist"><button class="${listSide === 'mine' ? 'on' : ''}" data-act="listSide" data-v="mine">My lists${nMine ? ` · ${nMine}` : ''}</button><button class="${listSide === 'enemy' ? 'on' : ''}" data-act="listSide" data-v="enemy">Enemy lists${nEnemy ? ` · ${nEnemy}` : ''}</button></div>
    <div class="row gap"><button class="btn primary grow" data-act="newList">＋ New ${listSide === 'enemy' ? 'enemy' : 'army'} list</button><button class="btn ghost" data-act="importList">Import</button></div>
    ${cards ? `<div class="stack">${cards}</div>` : listSide === 'enemy' ? `<div class="empty"><div class="empty-ico">☠</div><p>No enemy lists yet.</p><p class="muted">Ask your opponent for their Muster share code (list ⋯ → Share code) and tap Import. Imported lists land here; you can track their wounds and stratagems in games.</p></div>` : `<div class="empty"><div class="empty-ico">⚔</div><p>No army lists yet.</p><p class="muted">Pick a faction to start. Its datasheets, points, detachments and stratagems download to this phone so they work offline.</p></div>`}
  </main>`;
}

async function newListFlow() {
  const idx = await ensureIndex();
  const draft = { name: '', faction: '', size: 'strike', pts: null };
  newDraft = draft;
  showSheet(
    () => `${head('New army list')}<div class="sheet-body">
      <label class="lbl">List name</label><input id="nlName" placeholder="e.g. Votann – Hearthband" value="${esc(draft.name)}">
      <label class="lbl">Battle size (sets the rules)</label>
      <div class="chips">${Object.entries(SIZES).map(([k, s]) => `<button class="chip ${draft.size === k ? 'on' : ''}" data-act="nlSize" data-v="${k}">${s.label}</button>`).join('')}</div>
      <p class="muted small">${SIZES[draft.size].dp} DP · ${SIZES[draft.size].enh} enhancements · ${SIZES[draft.size].unit} of each unit (Battleline ×2)</p>
      <label class="lbl">Points limit</label>
      <div class="row gap"><input id="nlPts" inputmode="numeric" value="${draft.pts ?? SIZES[draft.size].pts}"><span class="muted small nowrap">e.g. 1250 with Strike Force rules</span></div>
      <label class="lbl">Faction</label>
      ${idx.factions.map((f) => `<button class="frow ${draft.faction === f.id ? 'on' : ''}" data-act="nlFaction" data-id="${f.id}"><span>${esc(f.n)}</span><span class="muted small">${S.cached.includes(f.id) ? 'saved' : f.units + ' units'}</span></button>`).join('')}
    </div><div class="sheet-foot"><button class="btn primary block" data-act="nlCreate" ${draft.faction ? '' : 'disabled'}>Create list</button></div>`,
    { tall: true }
  );
}
let newDraft = null;
function keepDraftName() {
  const n = $('#nlName');
  if (n && newDraft) newDraft.name = n.value;
  const p = $('#nlPts');
  if (p && newDraft) newDraft.pts = parseInt(p.value, 10) || null;
}
async function createList() {
  keepDraftName();
  const d = newDraft;
  if (!d.faction) return;
  let f;
  try {
    f = await ensureFaction(d.faction);
  } catch (e) {
    return toast(e.message);
  }
  const pts = d.pts || SIZES[d.size].pts;
  const l = { id: uid(), name: d.name.trim() || `${f.n} ${pts}`, factionId: f.id, factionName: f.n, size: d.size, limits: { ...SIZES[d.size], pts }, detachments: [], disposition: '', units: [], owner: listSide, created: Date.now(), updated: Date.now() };
  delete l.limits.label;
  S.lists.push(l);
  await save('lists');
  closeAllSheets();
  S.openListId = l.id;
  render();
}

// ---------------------------------------------------------------- Army: collection
function viewCollection() {
  const cv = S.collView;
  const f = factions.get(cv.factionId);
  const idx = S.index;
  let body = '';
  if (!cv.factionId) body = '<p class="muted center">Choose a faction to record your models.</p>';
  else if (!f) body = '<div class="loading">Loading…</div>';
  else {
    const q = (cv.q || '').toLowerCase();
    const groups = new Map();
    for (const u of f.units) {
      if (u.legends && !S.settings.showLegends) continue;
      if (q && !u.n.toLowerCase().includes(q)) continue;
      const g = u.legends ? 'Legends' : u.xg ? u.xg : roleGroup(u);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(u);
    }
    const order = [...groups.keys()].sort((a, b) => (a === 'Legends') - (b === 'Legends') || (!!f.units.find((u) => u.xg === a)) - (!!f.units.find((u) => u.xg === b)) || roleRank(a) - roleRank(b));
    const tot = f.units.reduce((t, u) => t + blocksOwned(u), 0);
    body = `<p class="muted small">${tot} unit${tot === 1 ? '' : 's'} recorded for ${esc(f.n)}. Count each unit in its smallest size — bigger units are built by combining them. Units in several armies (e.g. Astra Militarum in Genestealer Cults) share one count.</p>
      ${order
        .map((g) => {
          const us = groups.get(g).sort((a, b) => a.n.localeCompare(b.n));
          const have = us.reduce((t, u) => t + blocksOwned(u), 0);
          const open = q || cv.open[g];
          return `<div class="fold ${open ? 'open' : ''}"><button class="fold-h" data-act="collFold" data-k="${esc(g)}"><span>${esc(g)}</span><span class="muted">${have ? `<span class="own">${have} unit${have === 1 ? '' : 's'}</span> · ` : ''}${us.length} ${open ? '▾' : '▸'}</span></button>
          ${open ? `<div class="fold-b">${us
            .map((u) => {
              const c = S.collection[ckey(u.n)] || {};
              const bs = blockSize(u);
              const b = blocksOwned(u);
              return `<div class="coll-row"><div class="grow"><div class="pn">${esc(u.n)}</div><div class="ps muted">${b ? `<span class="own">${bs === 1 ? `${b} model${b === 1 ? '' : 's'}` : `${b} × ${bs} = ${b * bs} models`}</span>` : bs === 1 ? 'single model' : `unit of ${bs}`}${c.note ? ` · <span class="note">${esc(c.note)}</span>` : ''}</div></div>
                <button class="icon small" data-act="collNote" data-k="${esc(u.n)}" aria-label="Note">✎</button>
                <button class="st-b sm" data-act="collStep" data-k="${esc(u.n)}" data-d="-1" ${b ? '' : 'disabled'}>−</button>
                <input class="st-v coll-n" inputmode="numeric" data-bind="collN" data-k="${esc(u.n)}" value="${b}">
                <button class="st-b sm" data-act="collStep" data-k="${esc(u.n)}" data-d="1">+</button></div>`;
            })
            .join('')}</div>` : ''}</div>`;
        })
        .join('')}`;
  }
  return `<header class="top"><button class="icon back" data-act="closeCollection" aria-label="Back">‹</button><div class="top-title"><div class="tt-name">My collection</div><div class="tt-sub">Units you own, in their smallest size</div></div></header>
  <main class="pad">
    <select data-bind="collFaction"><option value="">Choose faction…</option>${(idx?.factions || []).map((x) => `<option value="${x.id}" ${x.id === cv.factionId ? 'selected' : ''}>${esc(x.n)}</option>`).join('')}</select>
    ${f ? `<input id="collQ" type="search" placeholder="Search datasheets…" value="${esc(cv.q || '')}" autocomplete="off"><label class="toggle small"><input type="checkbox" data-act="toggleLegends" ${S.settings.showLegends ? 'checked' : ''}><span>Show Legends units</span></label>` : ''}
    <div id="collBody" class="mt">${body}</div>
  </main>`;
}
async function openCollection() {
  await ensureIndex().catch(() => null);
  const guess = S.lists[0]?.factionId || S.cached[0] || '';
  S.collView = { factionId: guess, q: '', open: {} };
  if (guess) await ensureFaction(guess).catch(() => null);
  render();
}

// ---------------------------------------------------------------- Army: builder
const curList = () => S.lists.find((l) => l.id === S.openListId);
function touch(l) {
  l.updated = Date.now();
  save('lists');
}

function viewList() {
  const l = curList();
  if (!l) {
    S.openListId = null;
    return viewLists();
  }
  const f = factions.get(l.factionId);
  return `<header class="top"><button class="icon back" data-act="backToLists" aria-label="Back">‹</button>
    <div class="top-title" data-act="renameList"><div class="tt-name">${esc(l.name)}</div><div class="tt-sub">${esc(l.factionName)}</div></div>
    <button class="icon" data-act="listMenu" aria-label="List options">⋯</button></header>
  <main class="pad" id="listBody">${f ? listBody(l, f) : '<div class="loading">Loading…</div>'}</main>`;
}
async function hydrateList() {
  const l = curList();
  if (!l || factions.has(l.factionId)) return;
  const f = await getFaction(l.factionId);
  const b = $('#listBody');
  if (!b) return;
  b.innerHTML = f ? listBody(l, f) : `<div class="empty"><p>${esc(l.factionName)} data isn't on this device yet.</p><button class="btn primary" data-act="downloadForList">Download ${esc(l.factionName)}</button></div>`;
}

function meter(label, used, max) {
  const over = used > max;
  return `<div class="meter ${over ? 'over' : ''}"><div class="m-top"><span>${label}</span><b>${used}<span>/${max}</span></b></div><div class="track"><div class="fill" style="width:${Math.min(100, max ? (used / max) * 100 : 0)}%"></div></div></div>`;
}

function listBody(l, f) {
  const L = limitsOf(l);
  const pts = listPts(l, f);
  const dp = listDp(l, f);
  const enhN = l.units.filter((e) => e.enh).length;
  const issues = validate(l, f);
  const errs = issues.filter((i) => i.level === 'error').length;
  const dets = l.detachments.map((id) => f.detById.get(id)).filter(Boolean);
  const disp = dispositionsOf(l, f);
  return `
  <div class="meters" data-act="editLimits">${meter('Points', pts, L.pts)}${meter('DP', dp, L.dp)}${meter('Enhancements', enhN, L.enh)}</div>
  <button class="card dets" data-act="pickDetachments">
    <div class="muted small">Detachments</div>
    ${dets.length ? dets.map((d) => `<div class="det-line"><span>${esc(d.n)}</span><span class="tag">${d.dp} DP</span></div>`).join('') : '<div class="warn">Choose detachments…</div>'}
  </button>
  <div class="row gap">
    <button class="card det grow" data-act="pickDisposition"><div class="muted small">Force Disposition</div><div>${l.disposition ? esc(l.disposition) : disp.length ? '<span class="warn">Choose…</span>' : '<span class="muted">—</span>'}</div></button>
    ${f.armyRules.length ? `<button class="card det grow" data-act="armyRules"><div class="muted small">Army rule</div><div>${esc(f.armyRules.map((r) => r.n).join(', '))}</div></button>` : ''}
  </div>
  ${issues.length ? `<div class="issues ${errs ? 'has-err' : ''}"><button class="issues-h" data-act="toggleIssues">${errs ? `⚠ ${plural(errs, 'problem')}` : '✓ Legal'}${issues.length - errs ? ` · ${plural(issues.length - errs, 'note')}` : ''}<span>${S.showIssues ? '▾' : '▸'}</span></button>
    ${S.showIssues ? `<ul>${issues.map((i) => `<li class="${i.level}">${esc(i.msg)}</li>`).join('')}</ul>` : ''}</div>` : l.units.length ? `<div class="issues ok"><div class="issues-h">✓ Legal list</div></div>` : ''}
  ${groupEntries(l, f)
    .map(([role, items]) => {
      const shut = S.foldList && S.foldList[role];
      return `<section><button class="sec sec-btn" data-act="listFold" data-k="${esc(role)}"><span>${shut ? '▸' : '▾'} ${esc(role)} <span class="muted">(${items.length})</span></span><span class="muted">${items.reduce((t, it) => t + itemPts(it, f, l), 0)}</span></button>
      ${shut ? '' : items.map((it, idx) => itemHtml(it, idx, items.length, role, l, f)).join('')}</section>`;
    })
    .join('')}
  ${l.units.length > 1 ? `<button class="btn ghost block reorder-btn ${S.reorder ? 'on' : ''}" data-act="toggleReorder">${S.reorder ? '✓ Done reordering' : '⇅ Reorder units'}</button>` : ''}
  ${l.units.length ? '' : `<div class="empty small"><p class="muted">No units yet — tap “Add unit”.</p></div>`}
  <div class="spacer"></div>
  <button class="fab" data-act="addUnit">＋ Add unit</button>`;
}

// One list item: a single unit or a linked Leader + bodyguard group; with ▲▼ in reorder mode
function itemHtml(it, idx, n, role, l, f) {
  const arrows = S.reorder
    ? `<div class="ro"><button class="ro-b" data-act="moveItem" data-uid="${it.members[it.members.length - 1].uid}" data-d="-1" ${idx ? '' : 'disabled'} aria-label="Move up">▲</button><button class="ro-b" data-act="moveItem" data-uid="${it.members[it.members.length - 1].uid}" data-d="1" ${idx < n - 1 ? '' : 'disabled'} aria-label="Move down">▼</button></div>`
    : '';
  const body =
    it.members.length > 1
      ? `<div class="linked grow"><div class="linked-h"><span>🔗 ${esc(it.members.map((e) => e.name).join(' + '))}</span><b>${itemPts(it, f, l)}</b></div>${it.members.map((e) => entryRow(e, l, f)).join('')}</div>`
      : entryRow(it.members[0], l, f);
  return arrows ? `<div class="ro-row">${arrows}<div class="grow">${body}</div></div>` : body;
}

// Move a unit (or linked group) up/down within its section, then rebuild the list order
function moveItem(uidKey, d) {
  const l = curList();
  const f = factions.get(l.factionId);
  const secs = groupEntries(l, f);
  for (const [, items] of secs) {
    const i = items.findIndex((it) => it.members.some((e) => e.uid === uidKey));
    if (i < 0) continue;
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j], items[i]];
  }
  // bodyguard first, then its characters, so the group stays together
  l.units = secs.flatMap(([, items]) => items.flatMap((it) => [it.members[it.members.length - 1], ...it.members.slice(0, -1)]));
  touch(l);
  rerender();
}

function entryRow(e, l, f) {
  const u = f.unitById.get(e.unitId);
  const en = e.enh && f.enhById.get(e.enh);
  const host = e.attachTo && l.units.find((x) => x.uid === e.attachTo);
  const sub = [];
  if (u && u.c.length > 1) sub.push(esc(costOpt(u, e, l).d));
  const co = u && costOpt(u, e, l);
  if (co && co.step) sub.push(`<span class="warn">${esc(co.step)}</span>`);
  if (en) sub.push(`✦ ${esc(en.n)}`);
  const mk = u && markInfo(u, l, f);
  if (mk && !mk.own) sub.push(e.mark && mk.allowed.includes(e.mark) ? `◈ ${esc(titleKw(e.mark))}` : `<span class="warn">◈ pick ${esc(mk.name)}</span>`);
  const ws = u ? wargearSummary(e, u, l) : '';
  if (ws) sub.push(esc(ws));
  if (e.notes) sub.push(esc(e.notes.split('\n')[0]));
  const u2 = u;
  const tag = host ? `<span class="tag">${u2 && u2.sup ? 'Support' : 'Leader'}</span> ` : l.units.some((x) => x.attachTo === e.uid) ? '<span class="tag">Bodyguard</span> ' : '';
  return `<button class="entry" data-act="editEntry" data-uid="${e.uid}">
    <div class="en-main"><div class="en-name">${tag}${e.warlord ? '<span class="crown">♛</span>' : ''}${esc(e.name)}${u ? '' : ' <span class="warn">(missing)</span>'}</div>
    ${sub.length ? `<div class="en-sub">${sub.join(' · ')}</div>` : ''}</div><div class="en-pts">${entryPts(e, f, l)}</div></button>`;
}

function pickDetachments() {
  const l = curList();
  const f = factions.get(l.factionId);
  let open = '';
  showSheet(
    () => {
      const L = limitsOf(l);
      const dp = listDp(l, f);
      return `${head('Detachments', `<span class="tag big">${dp}/${L.dp} DP</span>`)}<div class="sheet-body">
      <p class="muted small">Spend up to ${L.dp} Detachment Points. Tap a name to read its rules.</p>
      ${f.detachments
        .map((d) => {
          const on = l.detachments.includes(d.id);
          const enh = f.enhancements.filter((e) => e.det === d.id);
          const nStr = f.stratagems.filter((s) => s.det === d.id).length;
          const isOpen = open === d.id;
          const clash = !on && (d.tags || []).some((t) => l.detachments.some((id) => id !== d.id && (f.detById.get(id)?.tags || []).includes(t)));
          return `<div class="det-opt ${on ? 'on' : ''} ${clash ? 'clash' : ''}"><div class="row gap">
            <button class="grow det-name" data-act="detOpen" data-id="${d.id}"><div>${esc(d.n)} <span class="muted">${isOpen ? '▾' : '▸'}</span></div><div class="muted small">${esc(d.fd.join(' · ') || '—')} · ${plural(nStr, 'stratagem')}</div></button>
            <span class="tag">${d.dp} DP</span>
            <button class="btn small ${on ? 'primary' : 'ghost'}" data-act="detToggle" data-id="${d.id}">${on ? '✓ In' : 'Add'}</button></div>
            ${(d.tags || []).length || (d.restrict || []).length ? `<div class="det-tags">${(d.tags || []).map((t) => `<span class="tag tagd">${esc(t)}</span>`).join('')}${clash ? '<span class="warn small">Can’t combine — you already have a detachment with this tag</span>' : ''}${(d.restrict || []).filter((x) => !/ tag /i.test(x)).map((x) => `<div class="muted small">⚠ ${esc(x)}</div>`).join('')}</div>` : ''}
            ${isOpen ? `<div class="det-rules">${d.rules.map((r) => `<div class="rule"><b>${esc(r.n)}</b><div>${rich(r.d)}</div></div>`).join('') || '<p class="muted small">No rule text.</p>'}
              ${enh.length ? `<div class="muted small">Enhancements</div>${enh.map((e) => `<div class="rule"><b>${esc(e.n)}</b> <span class="pts">${e.pts} pts</span>${e.up ? ' <span class="tag">upgrade</span>' : ''}<div>${rich(e.d)}</div></div>`).join('')}` : ''}</div>` : ''}
          </div>`;
        })
        .join('')}</div>`;
    },
    { tall: true, onClose: () => rerender() }
  );
  detOpenHandler = (id) => {
    open = open === id ? '' : id;
    rerenderTopSheet();
  };
}
let detOpenHandler = null;

function pickDisposition() {
  const l = curList();
  const f = factions.get(l.factionId);
  const disp = dispositionsOf(l, f);
  if (!disp.length) return toast('Choose a detachment first');
  showSheet(() => `${head('Force Disposition')}<div class="sheet-body"><p class="muted small">Granted by your detachments — pick one for the battle.</p>
    ${disp.map((d) => `<button class="frow ${l.disposition === d ? 'on' : ''}" data-act="setDisposition" data-v="${esc(d)}"><span>${esc(d)}</span><span class="muted small">${esc(l.detachments.map((id) => f.detById.get(id)).filter((x) => x && x.fd.includes(d)).map((x) => x.n).join(', '))}</span></button>`).join('')}</div>`);
}

// unit picker — War Organ style: folding sections by role, borrowed units and Legends last
const picker = { q: '', open: {} };
function pickerSections(f, l) {
  const q = picker.q.toLowerCase();
  const match = (u) => !q || u.n.toLowerCase().includes(q) || u.kw.some((k) => k.toLowerCase().includes(q));
  const roles = new Map();
  const cross = new Map();
  const legends = [];
  const locked = new Map();
  for (const u of f.units) {
    if (!match(u)) continue;
    if (S.pickOwned && !owned(u)) continue;
    if (u.legends) {
      if (S.settings.showLegends) legends.push(u);
      continue;
    }
    if (u.xg) {
      if (!isUnlocked(u, l)) {
        locked.set(u.xg, u.xu);
        continue;
      }
      if (!cross.has(u.xg)) cross.set(u.xg, []);
      cross.get(u.xg).push(u);
      continue;
    }
    const r = roleGroup(u);
    if (!roles.has(r)) roles.set(r, []);
    roles.get(r).push(u);
  }
  const secs = [...roles.entries()].sort((a, b) => roleRank(a[0]) - roleRank(b[0])).map(([k, us]) => ({ key: k, title: k, units: us }));
  for (const [k, us] of cross) secs.push({ key: 'x:' + k, title: k, sub: 'Allied units', units: us.sort((a, b) => roleRank(roleGroup(a)) - roleRank(roleGroup(b)) || a.n.localeCompare(b.n)) });
  if (legends.length) secs.push({ key: 'legends', title: 'Legends', sub: 'Not for matched play', units: legends });
  return { secs, locked };
}
function addUnitSheet() {
  picker.q = '';
  // remember open sections per army list, start fresh for another list
  if (picker.list !== S.openListId) {
    picker.list = S.openListId;
    picker.open = {};
  }
  showSheet(
    () => {
      const l = curList();
      const f = factions.get(l.factionId);
      return `${head('Add unit')}<div class="sheet-sub"><input id="pickQ" type="search" placeholder="Search datasheets…" value="${esc(picker.q)}" autocomplete="off">
        <div class="row gap wrap"><label class="toggle small"><input type="checkbox" data-act="toggleLegends" ${S.settings.showLegends ? 'checked' : ''}><span>Show Legends</span></label>
        ${hasCollection() ? `<label class="toggle small"><input type="checkbox" data-act="togglePickOwned" ${S.pickOwned ? 'checked' : ''}><span>Only my collection</span></label>` : ''}</div></div>
        <div class="sheet-body" id="pickResults">${pickerResults(f, l)}</div>`;
    },
    { tall: true }
  );
}
function pickerResults(f, l) {
  const { secs, locked } = pickerSections(f, l);
  const counts = new Map();
  for (const e of l.units) counts.set(e.unitId, (counts.get(e.unitId) || 0) + 1);
  const searching = !!picker.q;
  const used = blocksUsed(l, f);
  const row = (u) => {
    const pts = u.c.length ? (u.c.length > 1 ? `${u.c[0].pts}–${u.c[u.c.length - 1].pts}` : u.c[0].pts) : '?';
    const n = counts.get(u.id) || 0;
    const have = blocksOwned(u);
    const usedB = used.get(ckey(u.n)) || 0;
    const bs = blockSize(u);
    const ownTag = hasCollection() && have ? ` <span class="tag ${usedB >= have ? 'used' : 'own'}">${usedB ? `${usedB}/` : ''}${fmtB(have, bs)} owned</span>` : '';
    return `<div class="pick-row ${hasCollection() && have && usedB >= have ? 'spent' : ''}"><button class="pick-info" data-act="viewUnit" data-add="1" data-id="${u.id}"><div class="pn">${esc(u.n)}${n ? ` <span class="tag">×${n}</span>` : ''}${ownTag}</div>
      <div class="ps muted">${u.c.length > 1 ? esc(u.c.map((c) => c.d).join(' / ')) : esc(u.c[0]?.d || '')}</div></button>
      <div class="pp">${pts}</div><button class="addbtn" data-act="pickAdd" data-id="${u.id}" aria-label="Add ${esc(u.n)}">＋</button></div>`;
  };
  let html = secs
    .map((sec) => {
      const open = searching || picker.open[sec.key];
      return `<div class="fold ${open ? 'open' : ''}"><button class="fold-h" data-act="pickFold" data-k="${esc(sec.key)}"><span>${esc(sec.title)}${sec.sub ? ` <span class="muted small">· ${esc(sec.sub)}</span>` : ''}</span><span class="muted">${sec.units.length} ${open ? '▾' : '▸'}</span></button>
        ${open ? `<div class="fold-b">${sec.units.sort((a, b) => a.n.localeCompare(b.n)).map(row).join('')}</div>` : ''}</div>`;
    })
    .join('');
  if (!secs.length) html = '<p class="muted center">No matching units.</p>';
  for (const [grp, ids] of locked) {
    html += `<p class="muted small lock">🔒 ${esc(grp)} units unlock with the ${esc(ids.map((id) => f.detById.get(id)?.n).filter(Boolean).join(' or '))} detachment.</p>`;
  }
  return html;
}
function addUnit(id) {
  const l = curList();
  const f = factions.get(l.factionId);
  const u = f.unitById.get(id);
  if (!u) return;
  l.units.push({ uid: uid(), unitId: u.id, name: u.n, cost: 0, enh: '', warlord: false, notes: '', attachTo: '', wg: {}, lastPts: u.c[0]?.pts || 0 });
  touch(l);
  toast(`Added ${u.n}`);
  rerender();
  const r = $('#pickResults');
  if (r) r.innerHTML = pickerResults(f, l);
}

// entry editor — the unit screen: options, wargear and the full datasheet
// Detachments that make you pick a keyword per unit (e.g. CSM Pactbound Zealots: Marks of Chaos)
const detKwCache = new Map();
function detKeywordChoices(l, f) {
  const out = [];
  for (const id of l.detachments) {
    const d = f.detachments.find((x) => x.id === id);
    if (!d) continue;
    if (!detKwCache.has(d.id)) {
      let rule = null;
      for (const r of d.rules || []) {
        const t = plain(r.d || '').replace(/\s+/g, ' ');
        const m = /select one for that unit and note it on your Army Roster:\s*(.+?)\.\s+(?=[A-Z][a-z])/.exec(t);
        if (!m) continue;
        const of = (/when you select an? ([A-Z][A-Z \-’']+?) unit/.exec(t) || [])[1] || '';
        const noPsy = (/cannot select the ([A-Z][A-Z \-]+?) keyword for a Psyker/i.exec(t) || [])[1] || '';
        rule = { det: d.n, name: r.n || d.n, opts: m[1].split(/[.,]\s*/).map((x) => x.trim()).filter(Boolean), of: of.trim(), noPsy: noPsy.trim(), epicOk: !/not an EPIC HERO/i.test(t) };
        break;
      }
      detKwCache.set(d.id, rule);
    }
    const r = detKwCache.get(d.id);
    if (r) out.push(r);
  }
  return out;
}
const hasKw = (u, k) => [...u.kw, ...(u.fkw || [])].some((x) => x.toUpperCase() === k.toUpperCase());
// what a unit needs to pick, or null: { name, opts (allowed), own (keyword it already has) }
function markInfo(u, l, f) {
  if (!u) return null;
  for (const r of detKeywordChoices(l, f)) {
    if (r.of && !hasKw(u, r.of)) continue;
    const own = r.opts.find((k) => hasKw(u, k));
    if (own) return { ...r, own, allowed: [] };
    if (u.epic && !r.epicOk) continue;
    return { ...r, own: '', allowed: r.opts.filter((k) => !(r.noPsy && k === r.noPsy && hasKw(u, 'PSYKER'))) };
  }
  return null;
}
const entryMark = (e, u, l, f) => {
  const mi = markInfo(u, l, f);
  return mi ? mi.own || (mi.allowed.includes(e.mark) ? e.mark : '') : '';
};
const titleKw = (k) => k.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
function eligibleEnh(u, l, f) {
  if (!u || u.epic) return [];
  return f.enhancements.filter((x) => l.detachments.includes(x.det) && (u.enh.length ? u.enh.includes(x.id) : u.character && !x.up) && enhRestrictOk(x, u));
}
// Enhancement text starts with who may take it ("KELERMORPH/REDUCTUS SABOTEUR model only."); the data's
// datasheet links are sometimes looser than that, so the text has the final say
const enhRestrictCache = new Map();
function enhRestrictOk(x, u) {
  const key = x.id + '|' + u.id;
  if (enhRestrictCache.has(key)) return enhRestrictCache.get(key);
  const ok = (() => {
    const t = plain(x.d).replace(/[’]/g, "'").replace(/\s+/g, ' ').trim();
    const m = /^(.{2,90}?)\s+(?:models?|units?)\s+only\b/i.exec(t);
    if (!m) return true;
    let who = m[1].toLowerCase();
    let excl = '';
    const ex = /\(excluding ([^)]*)\)/.exec(who);
    if (ex) {
      excl = ex[1];
      who = who.replace(ex[0], '').trim();
    }
    // lenient on purpose: an option passes when the unit shares any word of it beyond the faction name
    // ("Titanic Character" passes a Baneblade; "Kelermorph/Reductus Saboteur" rejects a Sanctus)
    const norm = (k) => k.toLowerCase().replace(/[’]/g, "'").replace(/^[^:]*:\s*/, '');
    const words = (str) => str.split(/[\s]+/).filter(Boolean);
    const facW = new Set((u.fkw || []).flatMap((k) => words(norm(k))));
    const unitW = new Set([...u.kw, ...(u.mkw || []), u.n].flatMap((k) => words(norm(k))));
    const hits = (a) => {
      const w = words(a.replace(/^(friendly|the)\s+/, '')).filter((x) => !facW.has(x));
      return !w.length || w.some((x) => unitW.has(x));
    };
    const alts = who.split(/\s*\/\s*|\s+or\s+|,\s*/).filter(Boolean);
    if (!alts.some(hits)) return false;
    if (excl && excl.split(/\s*\/\s*|\s+or\s+|,\s*|\s+and\s+/).some((a) => {
      const w = words(a.replace(/\s+(models?|units?)$/, '')).filter((x) => !facW.has(x));
      return w.length && w.every((x) => unitW.has(x));
    })) return false;
    return true;
  })();
  enhRestrictCache.set(key, ok);
  return ok;
}
let entryTab = 'sheet';
const ENHI = new Set(); // enhancements whose rules are expanded in the picker
function editEntry(entryUid) {
  entryTab = 'sheet';
  const l = curList();
  const f = factions.get(l.factionId);
  showSheet(
    () => {
      const e = l.units.find((x) => x.uid === entryUid);
      if (!e) return '';
      const u = f.unitById.get(e.unitId);
      if (!u) return `${head(e.name)}<div class="sheet-body"><p>This unit is no longer in the data.</p><button class="btn danger block" data-act="removeEntry" data-uid="${e.uid}">Remove</button></div>`;
      const taken = new Set(l.units.filter((x) => x.uid !== e.uid && x.enh).map((x) => x.enh));
      const enhs = eligibleEnh(u, l, f);
      if (e.enh && !enhs.some((x) => x.id === e.enh)) {
        const cur = f.enhById.get(e.enh);
        if (cur) enhs.unshift(cur);
      }
      const hosts = l.units.filter((x) => x.uid !== e.uid && u.leads.includes(x.unitId));
      const auto = entryPts({ ...e, ptsOverride: null }, f, l);
      const co = costOpt(u, e, l);
      const models = entryModels(e, u, l);
      const wg = entryWargear(e, u, l);
      const hostInfo = (h) => {
        const others = l.units.filter((x) => x.attachTo === h.uid && x.uid !== e.uid);
        const lead = others.find((x) => !f.unitById.get(x.unitId)?.sup);
        const sup = others.find((x) => f.unitById.get(x.unitId)?.sup);
        if (!u.sup && lead) return `<span class="warn small">has ${esc(lead.name)}</span>`;
        if (u.sup && sup) return `<span class="warn small">has ${esc(sup.name)}</span>`;
        return `<span class="muted small">${entryPts(h, f, l)} pts</span>`;
      };
      const mi = markInfo(u, l, f);
      const markPart = mi
        ? `<h3 class="ds-h kwh">${esc(mi.name)}</h3>${mi.own ? `<p class="small muted">Already has <b>${esc(titleKw(mi.own))}</b>.</p>` : `<p class="small muted">${esc(mi.det)}: pick one keyword for this unit.</p><div class="chips">${mi.allowed.map((k) => `<button class="chip ${e.mark === k ? 'on' : ''}" data-act="setMark" data-uid="${e.uid}" data-v="${esc(k)}">${esc(titleKw(k))}</button>`).join('')}</div>`}`
        : '';
      const optionsPart = `${markPart}        ${u.c.length > 1 ? `<label class="lbl">Unit size</label><div class="chips">${u.c.map((c, i) => {
          const need = c.models ? blocksFor(u, c.models) : 0;
          const tight = hasCollection() && need && need > freeBlocks(u, e, l, f) ? 'short' : '';
          return `<button class="chip ${(e.cost || 0) === i ? 'on' : ''} ${tight}" data-act="setCost" data-uid="${e.uid}" data-v="${i}">${esc(c.d)} · ${c.pts}${hasCollection() && need > 1 ? ` <span class="small">(${need}×${blockSize(u)})</span>` : ''}</button>`;
        }).join('')}</div>${hasCollection() ? `<p class="muted small">You own ${blockSize(u) === 1 ? blocksOwned(u) : `${blocksOwned(u)} × ${blockSize(u)}`}; ${freeBlocks(u, e, l, f)} free for this unit.</p>` : ''}<div></div>` : ''}
        ${u.cx && u.cx.some((b) => !/wargear/i.test(b.label)) ? u.cx.map((b, bi) => (/wargear/i.test(b.label) ? '' : `<label class="lbl">${esc(b.label || 'Options')}</label><div class="chips">${b.rows.map((r, ri) => `<button class="chip ${(e.ex || []).includes(bi + ':' + ri) ? 'on' : ''}" data-act="toggleEx" data-uid="${e.uid}" data-v="${bi}:${ri}">${esc(r.d)} · +${r.pts}</button>`).join('')}</div>`)).join('') : ''}
        ${u.character ? `<label class="toggle"><input type="checkbox" data-act="setWarlord" data-uid="${e.uid}" ${e.warlord ? 'checked' : ''}><span>Warlord</span></label>` : ''}
        ${u.leads.length ? `<label class="lbl">${u.sup ? 'Support — joins a unit even if it has a Leader' : 'Leading'}</label>
          ${hosts.length ? `<div class="enh-list"><button class="enh ${e.attachTo ? '' : 'on'}" data-act="setAttach" data-uid="${e.uid}" data-v="">Not attached</button>${hosts.map((h) => `<button class="enh ${e.attachTo === h.uid ? 'on' : ''}" data-act="setAttach" data-uid="${e.uid}" data-v="${h.uid}"><span>${esc(h.name)}</span>${hostInfo(h)}</button>`).join('')}</div>` : `<p class="muted small">Can join: ${esc(u.leads.map((id) => f.unitById.get(id)?.n).filter(Boolean).join(', ') || '—')}.</p>`}` : ''}
        ${enhs.length || e.enh ? `<label class="lbl">Enhancement</label><div class="enh-list"><button class="enh ${e.enh ? '' : 'on'}" data-act="setEnh" data-uid="${e.uid}" data-v="">None</button>
          ${enhs.map((x) => {
            const open = ENHI.has(x.id) || e.enh === x.id;
            const fx = enhMods(x);
            return `<div class="enh-wrap ${e.enh === x.id ? 'on' : ''} ${taken.has(x.id) ? 'taken' : ''}"><div class="enh-row"><button class="enh-pick" data-act="setEnh" data-uid="${e.uid}" data-v="${x.id}"><span>${e.enh === x.id ? '✓ ' : ''}${esc(x.n)}<span class="muted small"> · ${esc(x.dn)}${taken.has(x.id) ? ' · taken' : ''}</span></span><span class="pts">+${x.pts}</span></button><button class="enh-i ${open ? 'on' : ''}" data-act="enhInfo" data-v="${x.id}" aria-label="What it does">${open ? '▾' : 'ⓘ'}</button></div>${open ? `<div class="enh-d">${rich(x.d)}${fx ? `<p class="small modnote">✦ Shown on the datasheet: ${esc(fxSummary(fx))}</p>` : ''}</div>` : ''}</div>`;
          }).join('')}</div>`
          : u.character && !u.epic && !l.detachments.length ? '<p class="muted small">Choose a detachment to see enhancements.</p>' : ''}
        ${wargearHtml(e, u, wg, models)}
        <details class="adv" ${e.ptsOverride != null && e.ptsOverride !== '' ? 'open' : ''}><summary>Points look wrong? Set them manually</summary>
          <input inputmode="numeric" data-bind="ptsOverride" data-uid="${e.uid}" placeholder="Auto (${auto})" value="${e.ptsOverride ?? ''}"><p class="muted small">Overrides this unit's total until cleared.</p></details>
        <label class="lbl">Notes</label>
        <textarea data-bind="entryNotes" data-uid="${e.uid}" rows="2" placeholder="Anything else to remember">${esc(e.notes)}</textarea>
        <div class="row gap wrap mt"><button class="btn ghost grow" data-act="dupEntry" data-uid="${e.uid}">Duplicate</button><button class="btn danger grow" data-act="removeEntry" data-uid="${e.uid}">Remove</button></div>
        <div class="ds-inline">${datasheet(u, f, wg.parsed && [...wg.counts.values()].some((c) => c > 0) ? wg.counts : null, { build: true })}</div>`;
      const ws = wargearSummary(e, u, l);
      const en = e.enh && f.enhById.get(e.enh);
      const sheetPart = `${ws ? `<p class="small loadout">Loadout: <b>${esc(ws)}</b></p>` : ''}${en ? `<div class="rule enh-rule"><b>✦ Enhancement: ${esc(en.n)}</b><div>${rich(en.d)}</div></div>` : ''}<div class="ds-inline">${datasheet(u, f, wg.parsed && [...wg.counts.values()].some((c) => c > 0) ? wg.counts : null, { play: true, mark: entryMark(e, u, l, f), det: detEffects(u, l, f), mods: detEffects(u, l, f).reduce((m, x) => mergeMods(m, x.mods), enhMods(en)), attached: l.units.filter((x) => x.attachTo === e.uid).map((x) => f.unitById.get(x.unitId)).filter(Boolean) })}</div>`;
      return `${head(e.name)}<div class="sheet-body">
        <div class="row"><div class="big-pts grow">${entryPts(e, f, l)} <span>pts</span></div>${e.warlord ? '<span class="tag big">♛ Warlord</span>' : ''}</div>
        ${co.step ? `<p class="warn small">${esc(co.step)} — this is copy ${copyNo(e, l)} of this datasheet.</p>` : ''}
        ${wg.pts ? `<p class="muted small">Includes wargear: ${wg.lines.map((x) => `${x.n}× ${esc(x.name)} (+${x.each * x.n})`).join(', ')}</p>` : ''}
        <div class="seg tabs">${[['sheet', 'Datasheet'], ['opts', 'Unit options']].map(([k, n]) => `<button class="${entryTab === k ? 'on' : ''}" data-act="entryTab" data-v="${k}">${n}</button>`).join('')}</div>
        ${entryTab === 'sheet' ? sheetPart : optionsPart}
      </div>`;
    },
    { tall: true, onClose: () => rerender() }
  );
}

function wargearHtml(e, u, wg, models) {
  if (!wg.opts.length) return '';
  const sel = e.wg || {};
  return `<label class="lbl">Wargear options <span class="muted">· ${models} models</span></label>
  ${wg.opts
    .map((o) => {
      const max = optionMax(o, models, u);
      const chosen = sel[o.i] || {};
      const used = Object.values(chosen).reduce((a, b) => a + (+b || 0), 0);
      const sMax = starMax(o, models);
      const single = max <= 1 && o.choices.length >= 1;
      return `<div class="wopt"><div class="wopt-t">${rich(o.text)}</div>
        ${o.choices.length ? `<div class="wopt-c">${o.choices
          .map((c, ci) => {
            const n = +chosen[ci] || 0;
            const cap = Math.min(max - used + n, c.star ? sMax : Infinity); // * limits apply to each weapon
            if (single) return `<button class="chip ${n ? 'on' : ''}" data-act="wgPick" data-uid="${e.uid}" data-o="${o.i}" data-c="${ci}">${esc(c.label)}</button>`;
            return `<div class="wrow"><span class="grow">${esc(c.label)}${c.star ? ' <span class="muted small">*</span>' : ''}</span>
              <button class="st-b sm" data-act="wgStep" data-uid="${e.uid}" data-o="${o.i}" data-c="${ci}" data-d="-1" ${n ? '' : 'disabled'}>−</button><b class="wn-n">${n}</b>
              <button class="st-b sm" data-act="wgStep" data-uid="${e.uid}" data-o="${o.i}" data-c="${ci}" data-d="1" ${cap > n ? '' : 'disabled'}>+</button></div>`;
          })
          .join('')}${single ? '' : `<div class="muted small">${used}/${max} used${Number.isFinite(sMax) && o.choices.some((c) => c.star) ? ` · * max ${sMax} of each` : ''}</div>`}</div>` : ''}
      </div>`;
    })
    .join('')}`;
}

// ---- Enhancements that change the bearer's profile (best-effort reading of the rule text)
const CHAR = { attacks: 'A', strength: 'S', damage: 'D', 'armour penetration': 'AP', ap: 'AP', move: 'M', toughness: 'T', wounds: 'W', 'objective control': 'OC', oc: 'OC', leadership: 'Ld', save: 'Sv', range: 'R', 'weapon skill': 'SK', 'ballistic skill': 'SK' };
const SHORT = { a: 'A', s: 'S', d: 'D', ap: 'AP', r: 'R', bs: 'SK', ws: 'SK', m: 'M', t: 'T', w: 'W', oc: 'OC', ld: 'Ld', sv: 'Sv' };
const WKEYS = ['A', 'S', 'D', 'AP', 'R', 'SK'];
const listKeys = (str, map = CHAR) => str.split(/,\s*|\s+and\s+/).map((c) => map[c.trim().toLowerCase()]).filter(Boolean);
function enhMods(en) {
  if (!en) return null;
  let full = plain(en.d).replace(/[’]/g, "'").replace(/\s+/g, ' ');
  // a menu of options ("select one of the abilities below") is chosen in game, so it never changes the printed profile
  const menu = full.search(/select one (?:of|from)|one of the following|choose one|from the list below/i);
  if (menu >= 0) full = full.slice(0, menu);
  // only permanent effects change the profile: skip sentences that depend on a trigger or timing
  const COND = /\b(while|until|if|each time|once per|when|after|at the start|at the end|instead|that weapon)\b/i;
  const sentences = full.split(/(?<=[.!])\s*(?=[A-Z+\-\d])/);
  // a conditional lead-in ending in a colon ("…until the end of the phase: …") governs everything after it
  const cut = sentences.findIndex((x) => COND.test(x) && /:/.test(x));
  const t = (cut >= 0 ? sentences.slice(0, cut) : sentences).filter((x) => !COND.test(x)).join(' ');
  const mods = { name: en.n, w: { melee: {}, ranged: {}, psychic: {} }, kw: { melee: [], ranged: [], psychic: [] }, stat: {}, set: {}, inv: '', invCond: '' };
  let any = false;
  const kinds = (k) => (k ? [k.trim().toLowerCase()] : ['melee', 'ranged']);
  const addW = (k, key, n) => {
    for (const kind of kinds(k)) mods.w[kind][key] = (mods.w[kind][key] || 0) + n;
    any = true;
  };
  const addS = (key, n) => {
    if (WKEYS.includes(key) && key !== 'R') return;
    mods.stat[key] = (mods.stat[key] || 0) + n;
    any = true;
  };
  const WHO = String.raw`(?:this unit's|this model's|the bearer's unit's|the bearer's|its)`;
  // "Add 1 to the Attacks and Strength characteristics of the bearer's melee weapons"
  for (const m of t.matchAll(/add (\d+)"? to the ([a-z ,]+?) characteristics? of (?:the bearer's |models in the bearer's unit's )?(melee |ranged |psychic )?weapons?/gi))
    for (const key of listKeys(m[2])) addW(m[3], key, +m[1]);
  // "Improve the Strength and Armour Penetration characteristics of melee weapons equipped by the bearer by 1"
  for (const m of t.matchAll(/improve the ([a-z ,]+?) characteristics? of (?:the bearer's |models in the bearer's unit's )?(melee |ranged |psychic )?weapons?(?: equipped by [a-z' ]+?)? by (\d+)/gi))
    for (const key of listKeys(m[1])) addW(m[2], key, +m[3]);
  // 11th edition wording: "This unit's ranged attacks have +2 S." / "This model's melee attacks have: +1 S and AP."
  for (const m of t.matchAll(new RegExp(WHO + String.raw`\s+(melee |ranged |psychic )?attacks have:?\s*((?:[+-]\d+"?\s*[A-Za-z]{1,2}\b(?:\s*(?:,|and)\s*[A-Za-z]{1,2}\b)*\s*)+)`, 'gi')))
    for (const it of m[2].matchAll(/([+-]\d+)"?\s*([A-Za-z]{1,2}\b(?:\s*(?:,|and)\s*[A-Za-z]{1,2}\b)*)/g))
      for (const key of listKeys(it[2], SHORT)) if (WKEYS.includes(key)) addW(m[1], key, +it[1]);
  // weapon abilities: "the bearer's ranged weapons have the [ASSAULT] ability" / "This unit's attacks have [SUSTAINED HITS 1]"
  for (const m of t.matchAll(new RegExp(WHO + String.raw`\s+(melee |ranged |psychic )?(?:weapons|attacks) have:?\s*(?:the )?((?:\[[^\]]+\](?:,\s*|\s+and\s+)?)+)`, 'gi'))) {
    for (const kw of m[2].match(/\[[^\]]+\]/g) || []) for (const k of kinds(m[1])) mods.kw[k].push(kw.replace(/[\[\]]/g, '').toUpperCase());
    any = true;
  }
  // characteristics of the model: "Add 2 to the bearer's Wounds characteristic", "Add 1" to the Move characteristic of the bearer"
  for (const m of t.matchAll(/add (\d+)"? to (?:the bearer's ([a-z ,]+?) characteristics?|the ([a-z ,]+?) characteristics? of (?:the bearer|models in the bearer's unit)\b)/gi))
    for (const key of listKeys(m[2] || m[3] || '')) addS(key, +m[1]);
  for (const m of t.matchAll(/improve (?:the bearer's ([a-z ,]+?) characteristics?|the ([a-z ,]+?) characteristics? of (?:the bearer|models in the bearer's unit)\b) by (\d+)/gi))
    for (const key of listKeys(m[1] || m[2] || '')) addS(key, +m[3]);
  // 11th edition: "This model has +2 W." / "This unit has: +1 T." / "This unit has +2" M."
  for (const m of t.matchAll(/(?:this unit|this model|the bearer|the bearer's unit) has:?\s*((?:[+-]\d+"?\s*(?:M|T|W|OC|Ld|Sv)\b(?:\s*(?:,|and)\s*)?)+)/gi))
    for (const it of m[1].matchAll(/([+-]\d+)"?\s*(M|T|W|OC|Ld|Sv)\b/gi)) addS(SHORT[it[2].toLowerCase()], +it[1]);
  const sv = /(?:has a Save characteristic of|has:?\s*|^|\.\s*)(\d)\+ (?:Sv|Save)\b/i.exec(t);
  if (sv) {
    mods.set.Sv = sv[1] + '+';
    any = true;
  }
  const inv = /(?:bearer|model|unit) has an? (\d)\+ invulnerable save(?! against)/i.exec(t);
  if (inv) {
    mods.inv = inv[1] + '+';
    any = true;
  } else {
    const ci = sentences.find((x) => /has an? (\d)\+ invulnerable save/i.test(x) && /bearer|this model|this unit/i.test(x));
    if (ci) {
      mods.inv = /(\d)\+ invulnerable/i.exec(ci)[1] + '+';
      mods.invCond = ci;
      any = true;
    }
  }
  return any ? mods : null;
}
const KEYNAME = { SK: 'BS/WS', R: 'Range' };
function fxSummary(fx) {
  const out = [];
  for (const kind of ['ranged', 'melee', 'psychic']) {
    const w = Object.entries(fx.w[kind]).map(([k, n]) => `${KEYNAME[k] || k} ${k === 'AP' || k === 'SK' ? 'improved by ' + n : '+' + n}`);
    const kw = fx.kw[kind].map((x) => `[${x}]`);
    if (w.length || kw.length) out.push(`${kind} ${[...w, ...kw].join(', ')}`);
  }
  const st = [...Object.entries(fx.stat).map(([k, n]) => `${k} ${['Ld', 'Sv'].includes(k) ? 'improved by ' + n : '+' + n}`), ...Object.entries(fx.set).map(([k, v]) => `${k} ${v}`)];
  if (st.length) out.push(st.join(', '));
  if (fx.inv) out.push(`${fx.inv} invulnerable save${fx.invCond ? ' (conditional)' : ''}`);
  return out.join('; ');
}
// "3" + 1 = "4"; "D6" + 1 = "D6+1"; AP "-1" improved by 1 = "-2"; Move 5" + 1 = 6"
function bump(v, n, key) {
  const str = String(v ?? '');
  if (!n) return str;
  if (key === 'AP') {
    const x = parseInt(str, 10) || 0;
    return String(x - n);
  }
  if (['SK', 'Ld', 'Sv'].includes(key)) {
    const m0 = /^(\d+)\+$/.exec(str);
    return m0 ? `${Math.max(2, +m0[1] - n)}+` : str;
  }
  let m = /^(\d+)(\D*)$/.exec(str);
  if (m) return `${+m[1] + n}${m[2]}`;
  m = /^(D\d+)(?:\+(\d+))?$/i.exec(str);
  if (m) return `${m[1]}+${(+m[2] || 0) + n}`;
  return str;
}

// Invulnerable saves: the unit's own (solid shield) and ones that depend on something —
// wargear, an ability's condition, or an attached character (dashed shield with ★)
const INV_RE = /(?:(\d)\+\s*invulnerable save|invulnerable save of (\d)\+)/i;
function abilityInvs(u, f, from) {
  const out = [];
  for (const a of u.ab) {
    if (a.t === 'Core') continue;
    const r = a.ref ? f.abilities[a.ref] : a;
    const txt = plain(r?.d || a.d || '');
    const m = INV_RE.exec(txt);
    if (!m) continue;
    // a leader's ability only matters for the unit if it talks about the unit it leads
    if (from && !/leading|that unit|this unit|bearer.?s unit|models in/i.test(txt)) continue;
    out.push({ v: (m[1] || m[2]) + '+', cond: true, src: from ? `${from} (${r?.n || a.n})` : r?.n || a.n, note: txt });
  }
  return out;
}
function invStrip(u, f, attached, em) {
  const list = [];
  if (em && em.inv) list.push({ v: em.inv, cond: !!em.invCond, src: `${em.name} ✦`, note: em.invCond || '' });
  for (const m of u.m) {
    if (!m.inv) continue;
    const cond = !!plain(m.invd).trim();
    list.push({ v: m.inv, cond, src: u.m.length > 1 ? m.n : '', note: plain(m.invd) });
  }
  for (const x of abilityInvs(u, f)) if (!list.some((y) => y.v === x.v && !y.cond)) list.push(x);
  for (const lu of attached) for (const x of abilityInvs(lu, f, lu.n)) list.push(x);
  if (!list.length) return '';
  const seen = new Set();
  const uniq = list.filter((x) => {
    const k = x.v + '|' + x.src;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return `<div class="inv-strip">${uniq
    .map((x) => `<div class="invb ${x.cond ? 'cond' : ''}"><span class="inv-sh">${esc(x.v)}${x.cond ? '<sup>★</sup>' : ''}</span><span class="inv-l">Invulnerable save${x.src ? `<br><span class="muted">${x.cond ? 'from ' : ''}${esc(x.src)}</span>` : ''}</span></div>`)
    .join('')}</div>
  ${uniq.some((x) => x.cond) ? `<details class="inv-notes"><summary class="muted small">★ Conditional — tap for details</summary>${uniq.filter((x) => x.cond).map((x) => `<p class="small"><b>${esc(x.v)} ${esc(x.src || '')}:</b> ${esc(x.note)}</p>`).join('')}</details>` : ''}`;
}

// Weapon keyword → rule text (from the core rules, compiled into core.json)
function weaponAbilityKey(t) {
  return t
    .replace(/[\[\]]/g, '')
    .replace(/\s*:.*$/, '') // "Lethal Hits: non-MONSTER/VEHICLE" -> "Lethal Hits"
    .toUpperCase()
    .trim()
    .replace(/\s+(X|D?\d+\+?|\d+")$/, '')
    .replace(/\s+/g, ' ');
}
// datasheet-only weapon rules (e.g. Votann [CONVERSION]) live in the unit's wargear abilities, not the core rules
function datasheetWeaponRule(k, unitId) {
  const units = [...factions.values()].flatMap((f) => f.units || []);
  const own = units.filter((u) => u.id === unitId);
  for (const u of [...own, ...units]) {
    const a = (u.ab || []).find((x) => x && x.n && x.d && weaponAbilityKey(x.n) === k);
    if (a) return { n: a.n, d: a.d, src: u.n };
  }
  return null;
}
async function showWeaponKeyword(t, unitId) {
  if (!S.core || !S.core.weaponAbilities || !S.core.actions) S.core = (await data.downloadCore().catch(() => null)) || S.core;
  const all = S.core?.weaponAbilities || {};
  const k = weaponAbilityKey(t);
  let hit = all[k] || datasheetWeaponRule(k, unitId);
  if (!hit && /^ANTI-/.test(k)) hit = Object.entries(all).find(([key]) => key.startsWith('ANTI'))?.[1];
  if (!hit) hit = Object.entries(all).find(([key]) => k.startsWith(key + ' ') || key === k.split(' ')[0])?.[1];
  // e.g. [PISTOL] says it is identical to [CLOSE-QUARTERS]: show that rule's text too
  const extra = [];
  if (hit && /identical|same as|treated as/i.test(plain(hit.d))) {
    const own = weaponAbilityKey(hit.n);
    for (const m of plain(hit.d).matchAll(/\[([A-Z][A-Z -]+?)\]/g)) {
      const k2 = weaponAbilityKey(m[1]);
      if (k2 !== own && all[k2] && !extra.includes(k2)) extra.push(k2);
    }
  }
  // actions the rule points to, e.g. [INDIRECT FIRE] → "indirect shooting", [ASSAULT] → "assault shooting"
  const acts = S.core?.actions || {};
  const txt = hit ? plain([hit.d, ...extra.map((k2) => all[k2].d)].join(' ')).toLowerCase() : '';
  const actHits = Object.keys(acts).filter((a) => a.length > 4 && txt.includes(a.toLowerCase()));
  showSheet(() => `${head(t.toUpperCase())}<div class="sheet-body">${hit ? `<div class="rule">${rich(hit.d)}</div>${hit.src ? `<p class="muted small">Datasheet weapon rule (${esc(hit.src)})</p>` : ''}${extra.map((k2) => `<h3 class="ds-h abil">${esc(all[k2].n)} — applies to this weapon</h3><div class="rule">${rich(all[k2].d)}</div>`).join('')}${actHits.map((a) => `<h3 class="ds-h ranged">${esc(a)}</h3><div class="rule">${rich(acts[a])}</div>`).join('')}` : '<p class="muted">No rule text found for this keyword. It may be a faction or datasheet rule — check the unit’s abilities.</p>'}</div>`);
}

// Composition, loadout and points — shown on the Unit options tab
function buildInfo(u) {
  return `<h3 class="ds-h comp">Composition</h3>
  ${u.comp.length ? `<div class="rule">${u.comp.map(rich).join('<br>')}</div>` : ''}
  ${u.load ? `<div class="rule">${rich(u.load)}</div>` : ''}
  <h3 class="ds-h pts">Points</h3><div class="chips">${u.c.map((c) => `<span class="chip static">${esc(c.d)} · <b>${c.pts}</b></span>`).join('') || '<span class="muted">—</span>'}</div>
  ${(u.cx || []).map((st) => `<div class="muted small mt">${esc(st.label)}</div><div class="chips">${st.rows.map((c) => `<span class="chip static">${esc(c.d)} · <b>+${c.pts}</b></span>`).join('')}</div>`).join('')}
  ${(u.cs || []).map((st) => `<div class="muted small mt">${esc(st.label)}</div><div class="chips">${st.rows.map((c) => `<span class="chip static">${esc(c.d)} · <b>${c.pts}</b></span>`).join('')}</div>`).join('')}`;
}

// ---------------------------------------------------------------- Detachment rules on the datasheet
// Which detachment rules reach this unit, a few shorthand chips for each ("Re-roll 1s to hit"), and any
// permanent stat changes. Rules that name keywords only apply to units with one of them.
const UPPER_GROUP = /\b[A-Z][A-Z’'\-]+(?:[ /][A-Z][A-Z’'\-]+)*\b/g;
function ruleTargets(text, f) {
  const facW = new Set((f.units[0]?.fkw || []).flatMap((k) => k.toLowerCase().split(/\s+/)));
  const skip = /^(WHEN|TARGET|EFFECT|RESTRICTIONS|CP|OC|AP|D|A|S|T|W|M|BS|WS|LD|SV|I|II|III|IV|V|VP)$/;
  const groups = [];
  for (const m of text.matchAll(UPPER_GROUP)) {
    const g = m[0].trim();
    if (g.length < 3 || skip.test(g)) continue;
    // weapon abilities in square brackets are effects, not targets
    if (text[m.index - 1] === '[') continue;
    const opts = g.split('/').map((x) => x.toLowerCase().replace(/[’]/g, "'").split(/\s+/).filter((w) => !facW.has(w))).filter((w) => w.length);
    if (opts.length) groups.push(opts);
  }
  return groups;
}
function shortChips(text) {
  const t = text.replace(/[’]/g, "'");
  const out = [];
  const add = (x) => { if (!out.includes(x)) out.push(x); };
  for (const m of t.matchAll(/re-roll (?:the )?(hit|wound|damage|advance|charge|saving throw|save|battle-shock|desperate escape)(?: roll)?s?(?: rolls?)?( of 1)?/gi))
    add(`Re-roll ${m[2] ? '1s ' : ''}${m[1].toLowerCase().replace('saving throw', 'save')}${m[2] ? '' : 's'}`.replace('1s hit', '1s to hit').replace('1s wound', '1s to wound'));
  for (const m of t.matchAll(/add 1 to the (hit|wound|advance|charge|armour saving throw|saving throw|damage) roll/gi)) add(`+1 to ${m[1].toLowerCase().replace(/(armour )?saving throw/, 'save')}`);
  for (const m of t.matchAll(/subtract 1 from the (hit|wound|damage) roll/gi)) add(`−1 to ${m[1].toLowerCase()} (vs them)`);
  for (const m of t.matchAll(/feel no pain (\d)\+/gi)) add(`Feel No Pain ${m[1]}+`);
  for (const m of t.matchAll(/(\d)\+ invulnerable save/gi)) add(`${m[1]}+ invuln`);
  for (const m of t.matchAll(/\[([A-Z][A-Z \-]+(?: \d\+?)?)\]/g)) add(`[${m[1]}]`);
  for (const m of t.matchAll(/(?:have|has|gets?) ([+-]\d+"?) (M|T|W|OC|Ld|Sv|S|A|AP|D|BS|WS)\b/g)) add(`${m[1]} ${m[2]}`);
  if (/benefit of cover/i.test(t)) add('Benefit of Cover');
  if (/(?:advanced|advance)[^.]{0,60}(?:shoot|declare a charge)|eligible to (?:shoot|declare a charge)[^.]{0,40}advanced/i.test(t)) add('Advance & shoot/charge');
  if (/fell back[^.]{0,40}(?:shoot|declare a charge)|eligible to (?:shoot|declare a charge)[^.]{0,40}fell back/i.test(t)) add('Fall back & shoot/charge');
  if (/lethal hits/i.test(t) && !out.some((x) => /LETHAL/.test(x))) add('Lethal Hits');
  if (/sustained hits/i.test(t) && !out.some((x) => /SUSTAINED/.test(x))) add('Sustained Hits');
  if (/devastating wounds/i.test(t) && !out.some((x) => /DEVASTATING/.test(x))) add('Devastating Wounds');
  return out.slice(0, 6);
}
const detEffCache = new Map();
function detEffects(u, l, f) {
  if (!u || !l) return [];
  const out = [];
  const unitW = new Set([...u.kw, ...(u.mkw || []), ...(u.fkw || []), u.n].flatMap((k) => k.toLowerCase().replace(/[’]/g, "'").replace(/^[^:]*:\s*/, '').split(/\s+/)));
  for (const id of l.detachments || []) {
    const d = f.detById.get(id);
    if (!d) continue;
    for (const r of d.rules || []) {
      const key = d.id + '|' + (r.n || '');
      if (!detEffCache.has(key)) {
        const text = plain(r.d || '').replace(/\s+/g, ' ').trim();
        detEffCache.set(key, { det: d.n, n: r.n || d.n, d: r.d || '', text, chips: shortChips(text), targets: ruleTargets(text, f), mods: enhMods({ n: r.n || d.n, d: (r.d || '').replace(/Friendly [A-Z][^ ]*(?: [A-Z][^ ]*)* (models|units)/g, 'This unit') }) });
      }
      const e = detEffCache.get(key);
      if (!e.text) continue;
      const applies = !e.targets.length || e.targets.some((opts) => opts.some((ws) => ws.every((w) => unitW.has(w))));
      if (applies) out.push(e);
    }
  }
  return out;
}
function mergeMods(a, b) {
  if (!a) return b;
  if (!b) return a;
  const m = JSON.parse(JSON.stringify(a));
  m.name = a.name + ' + ' + b.name;
  for (const k of ['melee', 'ranged', 'psychic']) {
    for (const [s, n] of Object.entries(b.w[k])) m.w[k][s] = (m.w[k][s] || 0) + n;
    m.kw[k].push(...b.kw[k]);
  }
  for (const [s, n] of Object.entries(b.stat)) m.stat[s] = (m.stat[s] || 0) + n;
  Object.assign(m.set, b.set);
  if (b.inv && !m.inv) Object.assign(m, { inv: b.inv, invCond: b.invCond });
  return m;
}
function detBlock(list) {
  if (!list || !list.length) return '';
  return `<h3 class="ds-h det">⚑ Detachment</h3>${list.map((e) => `<details class="detfx"><summary><b>${esc(e.n)}</b>${e.det !== e.n ? `<span class="muted small"> · ${esc(e.det)}</span>` : ''}${e.chips.length ? `<div class="chips tight">${e.chips.map((c) => `<span class="chip static det">${esc(c)}</span>`).join('')}</div>` : `<div class="small muted">${esc(e.text.slice(0, 110))}${e.text.length > 110 ? '…' : ''}</div>`}</summary><div class="rule">${rich(e.d)}</div></details>`).join('')}`;
}

// datasheet (counts: Map of weapon name -> number carried, or null to list every profile)
function datasheet(u, f, counts, opts = {}) {
  if (opts.build) return buildInfo(u);
  const ab = (t) => u.ab.filter((a) => a.t === t);
  const named = (a) => {
    const r = a.ref ? f.abilities[a.ref] : a;
    return { n: (r?.n || a.n || '') + (a.p ? ` ${a.p}` : ''), d: r?.d || a.d || '' };
  };
  const chipList = (list) => list.map((a) => named(a)).map((a) => `<details class="rc"><summary>${esc(a.n)}</summary><div>${rich(a.d) || '<span class="muted">—</span>'}</div></details>`).join('');
  const em = opts.mods;
  const wrow = (w) => {
    const psy = /psychic/i.test(w.k || '');
    const wm = em ? { ...(em.w[w.t] || {}) } : {};
    if (em && psy) for (const [k, n] of Object.entries(em.w.psychic || {})) wm[k] = (wm[k] || 0) + n;
    const extraKw = em ? [...(em.kw[w.t] || []), ...(psy ? em.kw.psychic || [] : [])] : [];
    const cell = (k, v) => (wm[k] ? `<td class="mod">${esc(bump(v, wm[k], k))}<sup>✦</sup></td>` : `<td>${esc(v)}</td>`);
    const kws = [...plain(w.k).split(/,\s*/).filter(Boolean).map((x) => [x.trim(), false]), ...extraKw.map((x) => [x, true])];
    return `<tr class="${counts && !counts.get(w.n) ? 'dim' : ''}"><td class="wn">${counts && counts.get(w.n) ? `<span class="wcount">${counts.get(w.n)}×</span> ` : ''}${esc(w.n)}${kws.length ? `<div class="wkw">${kws.map(([x, isMod]) => `<button class="wkw-b ${isMod ? 'mod' : ''}" data-act="wkw" data-k="${esc(x)}" data-u="${esc(u.id)}">${esc(x)}${isMod ? ' ✦' : ''}</button>`).join('')}</div>` : ''}</td>${cell('R', w.r)}${cell('A', w.A)}${cell('SK', w.s)}${cell('S', w.S)}${cell('AP', w.AP)}${cell('D', w.D)}</tr>`;
  };
  const wt = (kind) => {
    const ws = u.w.filter((w) => w.t === kind);
    if (!ws.length) return '';
    const carried = counts ? ws.filter((w) => counts.get(w.n)) : ws;
    const other = counts ? ws.filter((w) => !counts.get(w.n)) : [];
    const thead = `<thead><tr><th class="wn"></th><th>Range</th><th>A</th><th>${kind === 'ranged' ? 'BS' : 'WS'}</th><th>S</th><th>AP</th><th>D</th></tr></thead>`;
    return `<h3 class="ds-h ${kind}">${kind === 'ranged' ? '⌖ Ranged weapons' : '⚔ Melee weapons'}</h3>
      ${carried.length ? `<table class="wtab">${thead}<tbody>${carried.map(wrow).join('')}</tbody></table>` : ''}
      ${other.length ? `<details class="others"><summary class="muted small">${other.length} other profile${other.length > 1 ? 's' : ''} (options)</summary><table class="wtab">${thead}<tbody>${other.map(wrow).join('')}</tbody></table></details>` : ''}`;
  };
  const other = u.ab.filter((a) => !['Core', 'Faction', 'Datasheet', 'Wargear'].includes(a.t));
  const leadNames = u.leads.map((id) => f.unitById.get(id)?.n).filter(Boolean);
  const ledBy = u.ledBy.map((id) => f.unitById.get(id)?.n).filter(Boolean);
  return `<div class="ds-kw">${u.kw.map((k) => `<span class="kwchip">${esc(k)}</span>`).join('')}</div>
  <table class="stats"><thead><tr><th></th><th>M</th><th>T</th><th>SV</th><th>W</th><th>LD</th><th>OC</th></tr></thead><tbody>
  ${u.m.map((m) => `<tr><td class="mname">${u.m.length > 1 ? esc(m.n) : ''}</td>${['M', 'T', 'Sv', 'W', 'Ld', 'OC'].map((k) => (opts.mods && (opts.mods.stat[k] || opts.mods.set[k]) ? `<td class="mod">${esc(opts.mods.set[k] || bump(m[k], opts.mods.stat[k], k))}<sup>✦</sup></td>` : `<td>${esc(m[k] || '-')}</td>`)).join('')}</tr>`).join('')}
  ${opts.mods ? `<p class="small modnote">✦ Changed by ${esc(opts.mods.name)}</p>` : ''}</tbody></table>
  ${invStrip(u, f, opts.attached || [], opts.mods)}
  ${detBlock(opts.det)}
  ${wt('ranged')}${wt('melee')}
  ${ab('Core').length ? `<h3 class="ds-h core">Core</h3><div class="rulechips">${chipList(ab('Core'))}</div>` : ''}
  ${ab('Faction').length ? `<h3 class="ds-h fac">Faction</h3><div class="rulechips">${chipList(ab('Faction'))}</div>` : ''}
  ${ab('Datasheet').length ? `<h3 class="ds-h abil">Abilities</h3>${ab('Datasheet').map(named).map((a) => `<div class="rule"><b>${esc(a.n)}</b><div>${rich(a.d)}</div></div>`).join('')}` : ''}
  ${ab('Wargear').length ? `<h3 class="ds-h abil">Wargear abilities</h3>${ab('Wargear').map(named).map((a) => `<div class="rule"><b>${esc(a.n)}</b><div>${rich(a.d)}</div></div>`).join('')}` : ''}
  ${other.length ? other.map(named).map((a) => `<div class="rule"><b>${esc(a.n)}</b><div>${rich(a.d)}</div></div>`).join('') : ''}
  ${u.dmg ? `<div class="rule"><b>Damaged: ${esc(u.dmg.w)} wounds remaining</b><div>${rich(u.dmg.d)}</div></div>` : ''}
  ${leadNames.length || u.lh ? `<h3 class="ds-h lead">${u.sup ? 'Support' : 'Leader'}</h3><div class="rule">${u.lh ? `<div>${rich(u.lh)}</div>` : ''}${leadNames.length ? `<div>${leadNames.map((n) => `■ ${esc(n)}`).join('<br>')}</div>` : ''}${u.lf ? `<div class="muted small">${rich(u.lf)}</div>` : ''}</div>` : ''}
  ${ledBy.length ? `<p class="small muted">Can be led by: ${esc(ledBy.join(', '))}</p>` : ''}
  ${u.tr ? `<h3 class="ds-h comp">Transport</h3><div class="rule">${rich(u.tr)}</div>` : ''}
  ${opts.play ? '' : `<h3 class="ds-h comp">Composition</h3>
  ${u.comp.length ? `<div class="rule">${u.comp.map(rich).join('<br>')}</div>` : ''}
  ${u.load ? `<div class="rule">${rich(u.load)}</div>` : ''}
  ${!counts && u.opt.length ? `<div class="rule"><b>Wargear options</b><ul class="opts">${u.opt.map((o) => `<li>${rich(o)}</li>`).join('')}</ul></div>` : ''}`}
  ${opts.play ? '' : `  <h3 class="ds-h pts">Points</h3><div class="chips">${u.c.map((c) => `<span class="chip static">${esc(c.d)} · <b>${c.pts}</b></span>`).join('') || '<span class="muted">—</span>'}</div>
  ${(u.cx || []).map((st) => `<div class="muted small mt">${esc(st.label)}</div><div class="chips">${st.rows.map((c) => `<span class="chip static">${esc(c.d)} · <b>+${c.pts}</b></span>`).join('')}</div>`).join('')}
  ${(u.cs || []).map((st) => `<div class="muted small mt">${esc(st.label)}</div><div class="chips">${st.rows.map((c) => `<span class="chip static">${esc(c.d)} · <b>${c.pts}</b></span>`).join('')}</div>`).join('')}`}
  <h3 class="ds-h kwh">Keywords</h3>
  <div class="kwbox"><div><span class="kwl">Keywords</span> ${esc(u.kw.join(', ') || '—')}${opts.mark ? `, <b class="mod">${esc(titleKw(opts.mark))}</b>` : ''}</div>
    ${u.mkw.length ? `<div class="small">${u.mkw.map((m) => esc(m)).join('<br>')}</div>` : ''}
    <div><span class="kwl">Faction</span> ${esc(u.fkw.join(', ') || '—')}</div></div>
  ${u.src ? `<p class="muted small">Source: ${esc(u.src)}</p>` : ''}
  ${u.link ? `<p class="small"><a href="${esc(u.link)}" target="_blank" rel="noopener">View on Wahapedia ↗</a></p>` : ''}`;
}
function viewUnit(id, canAdd, factionId) {
  const l = curList();
  const f = factions.get(factionId || l?.factionId);
  const u = f && f.unitById.get(id);
  if (!u) return;
  showSheet(() => `${head(u.n)}<div class="sheet-body ds">${datasheet(u, f)}</div>${canAdd && l ? `<div class="sheet-foot"><button class="btn primary block" data-act="pickAdd" data-id="${u.id}" data-close="1">＋ Add to list</button></div>` : ''}`, { tall: true });
}

function listMenu() {
  const l = curList();
  showSheet(() => `${head(l.name)}<div class="sheet-body menu">
    <button data-act="shareText">📋 Share as text</button>
    <button data-act="shareCode">🔗 Share link (opens in a friend's Muster)</button>
    <button data-act="stratsForList">📜 Stratagems for this list</button>
    <button data-act="renameList">✎ Rename</button>
    <button data-act="editLimits">◎ Battle size & limits</button>
    <button data-act="dupList">⧉ Duplicate list</button>
    <button data-act="moveList">${isEnemy(l) ? '⇄ Move to My lists' : '⇄ Move to Enemy lists'}</button>
    <button class="danger-text" data-act="deleteList">🗑 Delete list</button></div>`);
}

function editLimitsSheet() {
  const l = curList();
  showSheet(() => {
    const L = limitsOf(l);
    return `${head('Battle size & limits')}<div class="sheet-body">
      <label class="lbl">Rules from</label>
      <div class="chips">${Object.entries(SIZES).map(([k, s]) => `<button class="chip ${sizeKey(l) === k ? 'on' : ''}" data-act="setSize" data-v="${k}">${s.label}</button>`).join('')}</div>
      <label class="lbl">Points limit</label>
      <input inputmode="numeric" data-bind="limit" data-k="pts" value="${L.pts}">
      <p class="muted small">Any number works — e.g. 1250 using Strike Force rules.</p>
      <details class="adv" ${L.dp !== SIZES[sizeKey(l)].dp || L.enh !== SIZES[sizeKey(l)].enh || L.unit !== SIZES[sizeKey(l)].unit ? 'open' : ''}><summary>Change other limits</summary>
      <div class="grid2 mt">
        <label>Detachment pts<input inputmode="numeric" data-bind="limit" data-k="dp" value="${L.dp}"></label>
        <label>Enhancements<input inputmode="numeric" data-bind="limit" data-k="enh" value="${L.enh}"></label>
        <label>Max per unit<input inputmode="numeric" data-bind="limit" data-k="unit" value="${L.unit}"></label>
      </div></details><p class="muted small">Battleline units can be taken twice the max. Epic Heroes once.</p></div>`;
  }, { onClose: () => rerender() });
}

// ---------------------------------------------------------------- Stratagems
function phaseKeys(ph) {
  const p = (ph || '').toLowerCase();
  if (p.includes('any phase')) return PHASES.map((x) => x.k);
  const out = [];
  if (p.includes('command')) out.push('command');
  if (p.includes('movement') || p.includes('"move"')) out.push('movement');
  if (p.includes('shoot')) out.push('shooting');
  if (p.includes('charge')) out.push('charge');
  if (p.includes('fight')) out.push('fight');
  return out.length ? out : PHASES.map((x) => x.k);
}
function turnKey(t) {
  const s = (t || '').toLowerCase();
  if (s.startsWith('your')) return 'yours';
  if (s.startsWith('opponent')) return 'theirs';
  return 'either';
}

function stratContext() {
  const st = S.strat;
  if (st.side === 'core') return { title: 'Core stratagems', factionId: '', dets: [], core: true };
  if (st.side === 'mine') {
    const l = S.lists.find((x) => x.id === st.listId) || S.lists[0];
    if (!l) return { title: 'My army', none: 'Make an army list first, or switch to Opponent to browse any faction.' };
    st.listId = l.id;
    return { title: l.name, factionId: l.factionId, dets: l.detachments, list: l };
  }
  return { title: 'Opponent', factionId: st.oppFaction, dets: st.oppDets, opp: true };
}

function viewStrats() {
  const st = S.strat;
  if (st.side === 'rules') return viewRules();
  const ctx = stratContext();
  const g = activeGame();
  return `<header class="top"><div class="brand"><span class="logo">📜</span> Stratagems</div><div class="grow"></div>${gear}</header>
  <main class="pad">
    <div class="seg">${[['mine', 'Mine'], ['opp', 'Opponent'], ['core', 'Core'], ['rules', 'Rules']].map(([k, n]) => `<button class="${st.side === k ? 'on' : ''}" data-act="stSide" data-v="${k}">${n}</button>`).join('')}</div>
    <div id="stCtx">${stratCtxHtml(ctx)}</div>
    <input id="stQ" type="search" placeholder="Search stratagems…" value="${esc(st.q)}" autocomplete="off">
    <div class="chips scroll mt"><button class="chip ${st.phase ? '' : 'on'}" data-act="stPhase" data-v="">All phases</button>${PHASES.map((p) => `<button class="chip ${st.phase === p.k ? 'on' : ''}" data-act="stPhase" data-v="${p.k}">${p.label}</button>`).join('')}</div>
    <div class="chips scroll mt"><button class="chip ${st.turn ? '' : 'on'}" data-act="stTurn" data-v="">Any turn</button><button class="chip ${st.turn === 'yours' ? 'on' : ''}" data-act="stTurn" data-v="yours">Your turn</button><button class="chip ${st.turn === 'theirs' ? 'on' : ''}" data-act="stTurn" data-v="theirs">Opponent's turn</button>
      ${st.side !== 'core' ? `<button class="chip ${st.core ? 'on' : ''}" data-act="stCore">+ Core</button><button class="chip ${st.allDets ? 'on' : ''}" data-act="stAll">All detachments</button>` : ''}</div>
    ${g ? `<p class="muted small mt">Game in progress — “Use” spends CP from ${esc(g.players[st.side === 'opp' ? 1 : 0].name)} (${g.players[st.side === 'opp' ? 1 : 0].cp} CP).</p>` : ''}
    <div id="stList" class="mt"><div class="loading">Loading…</div></div>
  </main>`;
}

function stratCtxHtml(ctx) {
  const st = S.strat;
  if (ctx.none) return `<p class="muted">${esc(ctx.none)}</p>`;
  if (st.side === 'mine') {
    return `<select data-bind="stList">${[['My lists', S.lists.filter((l) => !isEnemy(l))], ['Enemy lists', S.lists.filter(isEnemy)]].filter(([, ls]) => ls.length).map(([g, ls]) => `<optgroup label="${g}">${ls.map((l) => `<option value="${l.id}" ${l.id === st.listId ? 'selected' : ''}>${esc(l.name)} — ${esc(l.factionName)}</option>`).join('')}</optgroup>`).join('')}</select>`;
  }
  if (st.side === 'opp') {
    const f = factions.get(st.oppFaction);
    return `<button class="card det block-btn" data-act="stOppPick"><div class="muted small">Opponent's army</div><div>${f ? esc(f.n) : '<span class="warn">Choose faction…</span>'}${f && st.oppDets.length ? ' · ' + esc(st.oppDets.map((id) => f.detById.get(id)?.n).filter(Boolean).join(' + ')) : ''}</div></button>`;
  }
  return '';
}

async function hydrateStrats() {
  if (S.strat.side === 'rules') return hydrateRules();
  const el = $('#stList');
  if (!el) return;
  const st = S.strat;
  const ctx = stratContext();
  if (ctx.none) {
    el.innerHTML = '';
    return;
  }
  if (!S.core) S.core = (await data.cachedCore()) || (await data.downloadCore().catch(() => null));
  let f = null;
  if (ctx.factionId) f = await getFaction(ctx.factionId);
  if (ctx.factionId && !f) {
    el.innerHTML = `<div class="empty small"><button class="btn primary" data-act="stDownload" data-id="${ctx.factionId}">Download faction data</button></div>`;
    return;
  }
  if (st.side === 'opp' && !st.oppFaction) {
    el.innerHTML = '<p class="muted center">Choose your opponent’s faction to see their stratagems.</p>';
    return;
  }
  const list = [];
  if (f) {
    for (const s of f.stratagems) {
      if (s.cp === '' || s.cp == null) continue; // abilities listed alongside stratagems live under Rules
      if (st.allDets || !s.det || ctx.dets.includes(s.det)) list.push(s);
    }
  }
  if ((st.side === 'core' || st.core) && S.core) {
    // core stratagems only (no 0 CP Challenger cards, no movement abilities); the later copy wins when a name was respelled
    const seen = new Map();
    // the 11th edition core rules list the current core stratagems (chapter 15); Wahapedia still carries some
    // retired 10th edition ones (Tank Shock, Grenade, Go to Ground…), so only keep the names the rules list
    const nk = (n) => n.replace(/[^A-Z]/gi, '').toUpperCase();
    const current = new Set((S.core.coreRules || []).filter((r) => /^15\./.test(r.num)).map((r) => nk(r.n)));
    for (const s of S.core.stratagems) if (/stratagem/i.test(s.type) && !/challenger/i.test(s.type) && s.cp !== '' && +s.cp > 0 && (current.size < 5 || current.has(nk(s.n)))) seen.set(nk(s.n), s);
    list.push(...[...seen.values()].map((s) => ({ ...s, isCore: true })));
  }
  const q = st.q.toLowerCase();
  const filtered = list.filter((s) => {
    if (st.phase && !phaseKeys(s.ph).includes(st.phase)) return false;
    if (st.turn) {
      const t = turnKey(s.turn);
      if (t !== 'either' && t !== st.turn) return false;
    }
    if (q && !(s.n.toLowerCase().includes(q) || plain(s.d).toLowerCase().includes(q))) return false;
    return true;
  });
  if (!filtered.length) {
    el.innerHTML = `<p class="muted center">${!ctx.dets.length && st.side !== 'core' && !st.allDets ? 'No detachments chosen — tap “All detachments” or pick some.' : 'No stratagems match.'}</p>`;
    return;
  }
  // group by first phase
  const order = (s) => {
    const k = phaseKeys(s.ph);
    return k.length > 1 && k.length === PHASES.length ? 5 : PHASES.findIndex((p) => p.k === k[0]);
  };
  filtered.sort((a, b) => order(a) - order(b) || (a.isCore ? 1 : 0) - (b.isCore ? 1 : 0) || a.n.localeCompare(b.n));
  const g = activeGame();
  // folding sections per phase (open automatically when filtering by phase or searching)
  st.fold ||= {};
  const groups = [];
  for (const s of filtered) {
    const grp = order(s) === 5 ? 'Any phase' : PHASES[order(s)]?.label + ' phase';
    if (!groups.length || groups[groups.length - 1].name !== grp) groups.push({ name: grp, items: [] });
    groups[groups.length - 1].items.push(s);
  }
  const auto = !!(st.phase || st.q || groups.length === 1);
  const card = (s) => {
    const open = st.open[s.id];
    const tk = turnKey(s.turn);
    return `<div class="strat ${s.isCore ? 'core' : ''} ${open ? 'open' : ''}">
        <button class="st-head" data-act="stToggle" data-id="${esc(s.id)}">
          <div class="st-main"><div class="st-name">${esc(s.n)}</div><div class="st-type">${esc(s.isCore ? s.type || 'Core' : s.dn || s.type)}</div>
          <div class="st-when"><span class="turn ${tk}">${esc(s.turn || '—')}</span> · ${esc(s.ph || '')}</div></div>
          <div class="cp">${esc(s.cp || '–')}<span>CP</span></div></button>
        ${open ? `<div class="st-body">${rich(s.d)}${g && s.cp !== '' ? `<button class="btn small primary mt" data-act="stUse" data-cp="${esc(s.cp)}" data-n="${esc(s.n)}">Use (−${esc(s.cp)} CP)</button>` : ''}</div>` : ''}
      </div>`;
  };
  const anyOpen = groups.some((gr) => (auto ? st.fold[gr.name] !== false : st.fold[gr.name] === true));
  el.innerHTML =
    (groups.length > 1 ? `<div class="row"><span class="grow muted small">${filtered.length} stratagems</span><button class="link small" data-act="stFoldAll" data-v="${anyOpen ? 'close' : 'open'}">${anyOpen ? 'Collapse all' : 'Expand all'}</button></div>` : '') +
    groups
      .map((gr) => {
        const open = auto ? st.fold[gr.name] !== false : st.fold[gr.name] === true;
        const core = gr.items.filter((x) => x.isCore).length;
        return `<div class="fold ${open ? 'open' : ''}"><button class="fold-h" data-act="stFold" data-k="${esc(gr.name)}" data-auto="${auto ? 1 : 0}"><span>${esc(gr.name)}</span><span class="muted">${gr.items.length - core}${core ? ` + ${core} core` : ''} ${open ? '▾' : '▸'}</span></button>
          ${open ? `<div class="fold-b strat-fold">${gr.items.map((x, i) => (x.isCore && (i === 0 || !gr.items[i - 1].isCore) ? '<div class="core-div">Core</div>' : '') + card(x)).join('')}</div>` : ''}</div>`;
      })
      .join('');
}

// ---- Rules & terminology: the core rules (numbered sections), weapon and unit abilities, searchable
const RQ = { q: '', open: {}, item: {} };
function viewRules() {
  return `<header class="top"><div class="brand"><span class="logo">📖</span> Rules</div><div class="grow"></div>${gear}</header>
  <main class="pad">
    <div class="seg">${[['mine', 'Mine'], ['opp', 'Opponent'], ['core', 'Core'], ['rules', 'Rules']].map(([k, n]) => `<button class="${S.strat.side === k ? 'on' : ''}" data-act="stSide" data-v="${k}">${n}</button>`).join('')}</div>
    <input id="rulesQ" type="search" placeholder="Search rules — e.g. disembark, engagement, cover…" value="${esc(RQ.q)}" autocomplete="off">
    <div id="rulesList" class="mt"><div class="loading">Loading…</div></div>
  </main>`;
}
async function hydrateRules() {
  const el = $('#rulesList');
  if (!el) return;
  if (!S.core || !S.core.coreRules) S.core = (await data.downloadCore().catch(() => null)) || S.core;
  const core = S.core || {};
  const q = RQ.q.toLowerCase().trim();
  const groups = [];
  const push = (name, items) => items.length && groups.push({ name, items });
  const chapters = new Map();
  for (const r of core.coreRules || []) {
    if (!chapters.has(r.ch)) chapters.set(r.ch, []);
    chapters.get(r.ch).push({ id: 'r' + r.num + r.n, n: r.n, num: r.num, lvl: r.lvl, d: r.d });
  }
  for (const [ch, items] of [...chapters].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))) push(ch, items);
  push('Weapon abilities', Object.values(core.weaponAbilities || {}).map((w) => ({ id: 'w' + w.n, n: w.n, d: w.d })).sort((a, b) => a.n.localeCompare(b.n)));
  if (!groups.length) {
    el.innerHTML = '<p class="muted center">Rules text isn’t on this phone yet — connect to the internet and open this tab again.</p>';
    return;
  }
  const match = (it) => !q || it.n.toLowerCase().includes(q) || plain(it.d).toLowerCase().includes(q);
  let shown = 0;
  el.innerHTML = groups
    .map((gr) => {
      const items = gr.items.filter(match);
      if (!items.length) return '';
      shown += items.length;
      const open = q ? true : !!RQ.open[gr.name];
      return `<div class="fold ${open ? 'open' : ''}"><button class="fold-h" data-act="rulesFold" data-k="${esc(gr.name)}"><span>${esc(gr.name)}</span><span class="muted">${items.length} ${open ? '▾' : '▸'}</span></button>
        ${open ? `<div class="fold-b">${items
          .map((it) => {
            const o = RQ.item[it.id] || (q && items.length <= 3);
            return `<div class="ritem lvl${it.lvl || 2}"><button class="ritem-h" data-act="rulesItem" data-k="${esc(it.id)}"><span>${it.num ? `<span class="muted small">${esc(it.num)}</span> ` : ''}${esc(it.n)}</span><span class="muted">${o ? '▾' : '▸'}</span></button>${o ? `<div class="rule">${rich(it.d) || '<span class="muted">See the sections below.</span>'}</div>` : ''}</div>`;
          })
          .join('')}</div>` : ''}</div>`;
    })
    .join('');
  if (!shown) el.innerHTML = '<p class="muted center">Nothing matches.</p>';
}

async function oppPickSheet() {
  const idx = await ensureIndex();
  const st = S.strat;
  showSheet(
    () => {
      const f = factions.get(st.oppFaction);
      return `${head("Opponent's army")}<div class="sheet-body">
        <label class="lbl">Faction</label>
        <select data-bind="oppFaction"><option value="">Choose…</option>${idx.factions.map((x) => `<option value="${x.id}" ${x.id === st.oppFaction ? 'selected' : ''}>${esc(x.n)}</option>`).join('')}</select>
        ${f ? `<label class="lbl">Their detachments</label>${f.detachments.map((d) => `<button class="frow ${st.oppDets.includes(d.id) ? 'on' : ''}" data-act="oppDet" data-id="${d.id}"><span>${st.oppDets.includes(d.id) ? '✓ ' : ''}${esc(d.n)}</span><span class="muted small">${d.dp} DP</span></button>`).join('')}` : st.oppFaction ? '<p class="muted">Loading…</p>' : ''}
      </div><div class="sheet-foot"><button class="btn primary block" data-act="closeSheet">Done</button></div>`;
    },
    { tall: true, onClose: () => rerender() }
  );
}

// ---------------------------------------------------------------- Battle
const activeGame = () => S.games.find((g) => g.id === S.activeGameId && !g.finished);
function totals(p, caps) {
  const pri = Math.min(caps.primary, p.primary.reduce((a, b) => a + (+b || 0), 0));
  const rc = caps.secondaryRound || Infinity;
  const sec = Math.min(caps.secondary, p.secondary.reduce((a, b) => a + Math.min(rc, +b || 0), 0));
  const br = p.battleReady ? caps.battleReady : 0;
  return { pri, sec, br, total: Math.min(caps.total, pri + sec + br) };
}
function stepper(label, value, key) {
  return `<div class="stepper"><span class="st-l">${esc(label)}</span><button class="st-b" data-act="step" data-k="${key}" data-d="-1">−</button><input class="st-v" inputmode="numeric" data-bind="stepVal" data-k="${key}" value="${+value || 0}"><button class="st-b" data-act="step" data-k="${key}" data-d="1">+</button></div>`;
}
function viewBattle() {
  const g = activeGame();
  if (!g) return viewBattleHome();
  const r = g.round;
  const T = g.players.map((p) => totals(p, g.caps));
  const lead = T[0].total === T[1].total ? -1 : T[0].total > T[1].total ? 0 : 1;
  return `<header class="top"><div class="top-title"><div class="tt-name">${esc(g.mission || 'Battle')}</div><div class="tt-sub">Battle round ${r} of 5</div></div><button class="icon" data-act="gameMenu" aria-label="Game options">⋯</button></header>
  <main class="pad battle">
    <div class="rounds">${[1, 2, 3, 4, 5].map((n) => `<button class="rnd ${n === r ? 'on' : ''} ${n < r ? 'done' : ''}" data-act="setRound" data-v="${n}">${n}</button>`).join('')}</div>
    ${missionPanel(g)}
    <div class="players">${g.players
      .map((p, i) => `<div class="pcard ${lead === i ? 'lead' : ''}">
        <button class="pc-name" data-act="renamePlayer" data-i="${i}">${esc(p.name)}</button><div class="pc-fac muted">${esc(p.faction || '')}</div>
        <div class="pc-total"><b>${T[i].total}</b><span>VP</span></div><div class="pc-split muted">P ${T[i].pri} · S ${T[i].sec}${p.battleReady ? ` · BR ${T[i].br}` : ''}</div>
        ${stepper('CP', p.cp, `cp:${i}`)}${(() => { const sc = roundCpSource(p); return sc ? `<div class="small pc-note">⚑ ${esc(sc.name)} (${esc(sc.unit)}): +${sc.cp}CP each battle round${(p.rcp || []).includes(r) ? ' — added' : ''}</div>` : ''; })()}${stepper(`Primary R${r}`, p.primary[r - 1], `pri:${i}`)}${stepper(`Secondary R${r}`, p.secondary[r - 1], `sec:${i}`)}
        <button class="secbtn" data-act="secSheet" data-i="${i}"><span class="muted small">${p.sec?.mode === 'fixed' ? 'Fixed' : 'Tactical'} secondaries</span>${secActive(p).map((n) => `<div class="secname">${esc(n)}</div>`).join('') || '<div class="muted small">Tap to choose / draw</div>'}</button>
        ${(!p.sec || p.sec.mode !== 'fixed') && secActive(p).length < 2 ? `<button class="btn small primary block draw-btn" data-act="secQuickDraw" data-i="${i}">🎲 Draw secondaries</button>` : ''}
        <label class="toggle small"><input type="checkbox" data-act="toggleBR" data-i="${i}" ${p.battleReady ? 'checked' : ''}><span>Battle ready (+${g.caps.battleReady})</span></label>
        <div class="pc-links">${p.listId ? `<button class="link" data-act="openPlayerList" data-i="${i}">Army</button>` : ''}<button class="link" data-act="playerStrats" data-i="${i}">Stratagems</button>${p.listId ? `<button class="link" data-act="woundOpen" data-i="${i}">Wounds${(() => { const w = woundSummary(p); return w ? ` <span class="muted">(${w})</span>` : ''; })()}</button>` : ''}</div>
      </div>`)
      .join('')}</div>
    ${trackersHtml(g)}
    <div class="row gap"><button class="btn ghost grow" data-act="cpBoth">+1 CP each</button>${r < 5 ? `<button class="btn primary grow" data-act="nextRound">Next round ›</button>` : `<button class="btn primary grow" data-act="endGame">Finish game</button>`}</div>
    ${g.log && g.log.length ? `<h3 class="sec">CP spent</h3><ul class="cplog">${g.log.slice(-8).reverse().map((x) => `<li><span class="muted">R${x.r}</span> ${esc(g.players[x.p].name)}: ${esc(x.n)} <b>−${x.cp}</b></li>`).join('')}</ul>` : ''}
    <h3 class="sec">Scoreboard</h3>
    <table class="score"><thead><tr><th>Rnd</th><th colspan="2">${esc(g.players[0].name)}</th><th colspan="2">${esc(g.players[1].name)}</th></tr><tr class="sub"><th></th><th>Pri</th><th>Sec</th><th>Pri</th><th>Sec</th></tr></thead><tbody>
    ${[0, 1, 2, 3, 4].map((k) => `<tr class="${k === r - 1 ? 'cur' : ''}"><td>${k + 1}</td><td>${g.players[0].primary[k] || 0}</td><td>${g.players[0].secondary[k] || 0}</td><td>${g.players[1].primary[k] || 0}</td><td>${g.players[1].secondary[k] || 0}</td></tr>`).join('')}
    <tr class="tot"><td>Σ</td><td>${T[0].pri}</td><td>${T[0].sec}</td><td>${T[1].pri}</td><td>${T[1].sec}</td></tr></tbody></table>
    <p class="muted small center">Caps: primary ${g.caps.primary}, secondary ${g.caps.secondary}${g.caps.secondaryRound ? ` (${g.caps.secondaryRound} per round)` : ''}, total ${g.caps.total} — change in ⚙ Settings.</p>
  </main>`;
}
function viewBattleHome() {
  const past = S.games.filter((g) => g.finished).sort((a, b) => b.created - a.created);
  return `<header class="top"><div class="brand"><span class="logo">⚔</span> Battle</div><div class="grow"></div>${gear}</header><main class="pad">
    <button class="btn primary block" data-act="newGame">＋ Start a new game</button>
    <button class="btn ghost block" data-act="missionsBrowser">📖 Missions & cards</button>
    ${past.length ? `<h3 class="sec">Past games</h3><div class="stack">${past.map((g) => {
      const t = g.players.map((p) => totals(p, g.caps).total);
      return `<button class="card list-card" data-act="viewGame" data-id="${g.id}"><div class="lc-main"><div class="lc-name">${esc(g.players[0].name)} vs ${esc(g.players[1].name)}</div><div class="lc-sub">${esc(g.mission || 'Battle')} · ${fmtDate(new Date(g.created).toISOString())}</div><div class="lc-sub">${t[0] === t[1] ? 'Draw' : esc(g.players[t[0] > t[1] ? 0 : 1].name) + ' won'}</div></div><div class="lc-pts"><b>${t[0]}–${t[1]}</b></div></button>`;
    }).join('')}</div>` : `<div class="empty"><div class="empty-ico">🎲</div><p class="muted">Track VP, CP and secondaries round by round. Stratagems you use from the Stratagems tab deduct CP here.</p></div>`}
  </main>`;
}
async function ensureMissions() {
  if (S.missions) return S.missions;
  try {
    S.missions = await data.downloadMissions();
  } catch {
    S.missions = null;
  }
  return S.missions;
}
const FD_NAMES = ['Take and Hold', 'Purge the Foe', 'Disruption', 'Reconnaissance', 'Priority Assets'];
const fdList = () => (S.missions?.fds?.length ? S.missions.fds.map((x) => x.n) : FD_NAMES);
function primaryFor(mine, theirs) {
  return S.missions?.matrix?.[mine]?.[theirs] || '';
}
const cardByName = (list, n) => (list || []).find((c) => c.n.toLowerCase() === String(n || '').toLowerCase());

async function newGameSheet() {
  const idx = await ensureIndex().catch(() => null);
  await ensureMissions();
  const draft = { fd0: '', fd1: '' };
  const fdOpts = (sel) => `<option value="">Choose…</option>${fdList().map((x) => `<option ${sel === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}`;
  showSheet(
    () => `${head('New game')}<div class="sheet-body">
      <label class="lbl">You</label><input id="ngName0" value="Me">
      <select id="ngList0" data-bind="ngList0"><option value="">No list</option>${listOptions(false)}</select>
      <div class="grid2"><label class="small muted">Force Disposition<select id="ngFd0">${fdOpts(draft.fd0)}</select></label>
      <label class="small muted">Secondaries<select id="ngSec0"><option value="tactical">Tactical</option><option value="fixed">Fixed</option></select></label></div>
      <label class="lbl">Opponent</label><input id="ngName1" value="Opponent">
      <select id="ngList1"><option value="">Their list isn't on this phone</option>${listOptions(true)}</select>
      ${idx ? `<select id="ngFac1"><option value="">Opponent faction (for stratagems)…</option>${idx.factions.map((x) => `<option value="${x.id}">${esc(x.n)}</option>`).join('')}</select>` : ''}
      <div class="grid2"><label class="small muted">Force Disposition<select id="ngFd1">${fdOpts(draft.fd1)}</select></label>
      <label class="small muted">Secondaries<select id="ngSec1"><option value="tactical">Tactical</option><option value="fixed">Fixed</option></select></label></div>
      ${S.missions ? `<label class="lbl">Battlefield</label><div class="grid2">
        <label class="small muted">Deployment<select id="ngDep"><option value="">Choose later</option><option value="?">🎲 Random</option>${S.missions.deployments.map((d) => `<option>${esc(d.n)}</option>`).join('')}</select></label>
        <label class="small muted">Twist<select id="ngTw"><option value="">None</option><option value="?">🎲 Random</option>${S.missions.twists.map((d) => `<option>${esc(d.n)}</option>`).join('')}</select></label></div>` : '<p class="muted small">Mission cards will appear once the data has downloaded.</p>'}
      <label class="lbl">Game name (optional)</label><input id="ngMission" placeholder="e.g. Friday night grudge match">
    </div><div class="sheet-foot"><button class="btn primary block" data-act="ngStart">Start game</button></div>`,
    { tall: true }
  );
}
function startGame() {
  const pick = (list, v) => (v === '?' ? list[Math.floor(Math.random() * list.length)]?.n || '' : v);
  const g = { id: uid(), created: Date.now(), mission: $('#ngMission').value.trim(), round: 1, finished: false, caps: { ...S.settings.caps }, log: [], players: [] };
  if (S.missions) {
    g.deployment = pick(S.missions.deployments, $('#ngDep')?.value || '');
    g.twist = pick(S.missions.twists, $('#ngTw')?.value || '');
  }
  for (const i of [0, 1]) {
    const listId = $('#ngList' + i).value;
    const l = S.lists.find((x) => x.id === listId);
    const fac = i === 1 && !l ? $('#ngFac1')?.value || '' : l?.factionId || '';
    const facName = l ? l.factionName : S.index?.factions.find((x) => x.id === fac)?.n || '';
    g.players.push({ name: $('#ngName' + i).value.trim() || `Player ${i + 1}`, listId, factionId: fac, faction: facName, cp: 0, battleReady: false, primary: [0, 0, 0, 0, 0], secondary: [0, 0, 0, 0, 0], secNames: '',
      fd: $('#ngFd' + i)?.value || (l && l.disposition) || '', sec: { mode: $('#ngSec' + i)?.value || 'tactical', fixed: [], active: [], discard: [], swapUsed: false } });
  }
  for (const [i, p] of g.players.entries()) p.pm = primaryFor(p.fd, g.players[1 - i].fd);
  S.games.push(g);
  S.activeGameId = g.id;
  // point the stratagem tab at this game
  if (g.players[0].listId) S.strat.listId = g.players[0].listId;
  const oppList = S.lists.find((x) => x.id === g.players[1].listId);
  if (oppList) {
    S.strat.oppFaction = oppList.factionId;
    S.strat.oppDets = [...oppList.detachments];
  } else if (g.players[1].factionId) {
    S.strat.oppFaction = g.players[1].factionId;
    S.strat.oppDets = [];
  }
  save();
  closeAllSheets();
  render();
}
function gameSummary(g) {
  const t = g.players.map((p) => totals(p, g.caps));
  return [`${g.mission || 'Battle'} — ${fmtDate(new Date(g.created).toISOString())}`, g.deployment ? `Deployment: ${g.deployment}${g.twist ? ' · Twist: ' + g.twist : ''}` : '', ...g.players.map((p, i) => `${p.name}${p.faction ? ' (' + p.faction + ')' : ''}${p.pm ? ' [' + p.pm + ']' : ''}: ${t[i].total} VP (Primary ${t[i].pri}, Secondary ${t[i].sec}${p.battleReady ? ', Battle ready ' + t[i].br : ''})`), '', 'Round by round (Pri/Sec):', ...[0, 1, 2, 3, 4].map((k) => `R${k + 1}: ${g.players.map((p) => `${p.primary[k] || 0}/${p.secondary[k] || 0}`).join('  vs  ')}`)].join('\n');
}

// ---------------------------------------------------------------- Faction trackers
// Resources named in a player's army rule and detachment rules, e.g. Yield points (YP), Flux tokens, Fate dice.
function trackerSources(p) {
  const l = S.lists.find((x) => x.id === p.listId);
  const f = factions.get(l?.factionId || p.factionId);
  if (!f) return { text: '', f: null };
  const parts = f.armyRules.map((r) => r.d);
  const dets = l ? l.detachments : f.detachments.map((d) => d.id);
  for (const id of dets) parts.push(...(f.detById.get(id)?.rules || []).map((r) => r.d));
  return { text: plain(parts.join(' ')), f };
}
// "At the start of the battle round, if a model with this ability is your WARLORD, gain 1CP" (e.g. GSC Strategic
// Commander): find it on the player's Warlord
function roundCpSource(p) {
  const l = S.lists.find((x) => x.id === p.listId);
  const f = l && factions.get(l.factionId);
  if (!f) return null;
  const e = l.units.find((x) => x.warlord);
  const u = e && f.unitById.get(e.unitId);
  if (!u) return null;
  for (const a of u.ab || []) {
    const r = a && (a.ref ? f.abilities[a.ref] : a);
    if (!r || !r.d) continue;
    const m = /start of (?:the|each) battle round, if (?:a|this) model with this ability is your WARLORD, gain (\d+)\s*CP/i.exec(plain(r.d));
    if (m) return { cp: +m[1], name: r.n, unit: e.name || u.n };
  }
  return null;
}
function applyRoundCp(g) {
  const got = [];
  g.players.forEach((p) => {
    const src = roundCpSource(p);
    p.rcp ||= [];
    if (!src || p.rcp.includes(g.round)) return;
    p.rcp.push(g.round);
    p.cp += src.cp;
    got.push(`${p.name} +${src.cp}CP (${src.name})`);
  });
  return got;
}
// starting values for faction resources that depend on battle size (GSC Resurgence points: 6/10/14)
function trackerStart(p, name) {
  const l = S.lists.find((x) => x.id === p.listId);
  const { text } = trackerSources(p);
  if (!l || !text) return 0;
  const label = { incursion: 'Incursion', strike: 'Strike Force', onslaught: 'Onslaught' }[l.size] || 'Strike Force';
  const m = new RegExp(`${label}:\\s*(\\d+)\\s*${name}`, 'i').exec(text);
  return m ? +m[1] : 0;
}
function detectTrackers(p) {
  const { text } = trackerSources(p);
  const found = new Map();
  for (const m of text.matchAll(/\b([A-Z][a-z’']+(?: [A-Z][a-z’']+)?) (points?|tokens?|dice|counters?)\b(?:\s*\(([A-Z]{1,4})\))?/g)) {
    const name = `${m[1]} ${m[2].replace(/s$/, '')}${m[2].endsWith('dice') ? '' : 's'}`.replace(/dices$/, 'dice');
    if (/^(Detachment|Victory|Command|Battle|Wound|Damage|Hit|Save|Objective|Leadership)\b/.test(m[1])) continue;
    const key = name.toLowerCase();
    if (!found.has(key)) found.set(key, { name, abbr: m[3] || '' });
  }
  return [...found.values()].slice(0, 4);
}
// Votann: which Prioritised Efficiency ability is active
function thresholdNote(p, tr, v) {
  const { text } = trackerSources(p);
  if (tr.abbr && /Hostile Acquisition/.test(text) && /Fortify Takeover/.test(text)) {
    const m = new RegExp(`(\\d+)\\s*${tr.abbr} or more`).exec(text);
    const n = m ? +m[1] : 7;
    return v >= n ? `Fortify Takeover from your next Command phase (${n}+ ${tr.abbr})` : `Hostile Acquisition (under ${n} ${tr.abbr})`;
  }
  return '';
}
function trackersHtml(g) {
  const blocks = g.players.map((p, i) => {
    p.trackers ||= {};
    const auto = detectTrackers(p);
    const names = [...new Set([...auto.map((t) => t.name), ...Object.keys(p.trackers)])];
    for (const n of names) if (p.trackers[n] == null) p.trackers[n] = trackerStart(p, n);
    if (!names.length && !p.listId && !p.factionId) return '';
    return `<div class="trk"><div class="trk-h"><b>${esc(p.name)}</b><button class="link small" data-act="addTracker" data-i="${i}">＋ counter</button></div>
      ${names
        .map((n) => {
          const tr = auto.find((t) => t.name === n) || { name: n, abbr: '' };
          const v = p.trackers[n] || 0;
          const note = thresholdNote(p, tr, v);
          return `<div class="trk-row"><span class="grow">${esc(n)}${tr.abbr ? ` (${esc(tr.abbr)})` : ''}${note ? `<div class="small trk-note">${esc(note)}</div>` : ''}</span>
            <button class="st-b sm" data-act="trkStep" data-i="${i}" data-n="${esc(n)}" data-d="-1">−</button><b class="wn-n">${v}</b><button class="st-b sm" data-act="trkStep" data-i="${i}" data-n="${esc(n)}" data-d="1">+</button></div>`;
        })
        .join('') || '<p class="muted small">No faction resources found — add a counter if you need one.</p>'}</div>`;
  });
  if (!blocks.some(Boolean)) return '';
  return `<h3 class="sec">Faction trackers</h3><div class="trk-wrap">${blocks.join('')}</div>`;
}

// ---------------------------------------------------------------- Missions
function missionPanel(g) {
  if (!g.players.some((p) => p.fd || p.pm) && !g.deployment) {
    return `<button class="card mission-card" data-act="gameMission"><span class="muted small">Mission</span><div class="warn">Set Force Dispositions…</div></button>`;
  }
  return `<button class="card mission-card" data-act="gameMission">
    <div class="mc-grid">${g.players.map((p) => `<div><div class="muted small">${esc(p.name)} · ${esc(p.fd || '—')}</div><div class="mc-pm">${esc(p.pm || 'No primary')}</div></div>`).join('')}</div>
    ${g.deployment || g.twist ? `<div class="muted small mt">${g.deployment ? '🗺 ' + esc(g.deployment) : ''}${g.twist ? ' · ⚡ ' + esc(g.twist) : ''}</div>` : ''}</button>`;
}

function cardHtml(c, kind) {
  if (!c) return '<p class="muted">Card text not available.</p>';
  return `<div class="mcard ${kind || ''}"><div class="mcard-h"><b>${esc(c.n)}</b>${c.fixed ? ' <span class="tag">Fixed values</span>' : ''}</div>
    ${c.fluff ? `<p class="muted small fl">${esc(c.fluff)}</p>` : ''}${c.img ? `<img class="map" src="./data/${esc(c.img)}" alt="${esc(c.n)} deployment map">` : ''}<div class="mcard-b">${rich(c.d || '')}</div></div>`;
}

function gameMissionSheet() {
  const g = activeGame();
  const M = S.missions;
  const sel = (id, list, cur, blank) => `<select data-bind="${id}"><option value="">${blank}</option>${list.map((x) => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`;
  showSheet(
    () => `${head('Mission')}<div class="sheet-body">
      ${g.players
        .map((p, i) => `<label class="lbl">${esc(p.name)}</label><div class="grid2">
          <label class="small muted">Force Disposition${sel('gFd' + i, fdList(), p.fd, 'Choose…')}</label>
          <label class="small muted">Primary mission${sel('gPm' + i, (M?.primary || []).map((x) => x.n), p.pm, '—')}</label></div>`)
        .join('')}
      ${M ? `<div class="grid2"><label class="small muted">Deployment${sel('gDep', M.deployments.map((x) => x.n), g.deployment, '—')}</label><label class="small muted">Twist${sel('gTw', M.twists.map((x) => x.n), g.twist, 'None')}</label></div>
        <div class="row gap"><button class="btn ghost small grow" data-act="gSwapPm">⇄ Swap primaries</button><button class="btn ghost small grow" data-act="gRollDep">🎲 Deployment</button></div>` : ''}
      ${M ? g.players.map((p) => (p.pm ? `<h3 class="sec">Primary — ${esc(p.name)}</h3>${cardHtml(cardByName(M.primary, p.pm), 'pm')}` : '')).join('') : '<p class="muted">Mission cards haven’t downloaded yet.</p>'}
      ${M && g.deployment ? `<h3 class="sec">Deployment</h3>${cardHtml(cardByName(M.deployments, g.deployment), 'dp')}` : ''}
      ${M && g.twist ? `<h3 class="sec">Twist</h3>${cardHtml(cardByName(M.twists, g.twist), 'tw')}` : ''}
    </div>`,
    { tall: true, onClose: () => rerender() }
  );
}

// Secondaries: Tactical (draw two each Command phase) or Fixed (two chosen cards)
function secActive(p) {
  if (!p.sec) return p.secNames ? [p.secNames] : [];
  return p.sec.mode === 'fixed' ? p.sec.fixed : p.sec.active;
}
function secSheet(i) {
  const g = activeGame();
  const p = g.players[i];
  p.sec = p.sec || { mode: 'tactical', fixed: [], active: [], discard: [], swapUsed: false };
  const M = S.missions;
  showSheet(
    () => {
      const sc = p.sec;
      const all = M?.secondary || [];
      const deck = all.filter((c) => !sc.active.includes(c.n) && !sc.discard.includes(c.n));
      return `${head(`${p.name} — secondaries`)}<div class="sheet-body">
        <div class="seg">${['tactical', 'fixed'].map((m) => `<button class="${sc.mode === m ? 'on' : ''}" data-act="secMode" data-i="${i}" data-v="${m}">${m === 'tactical' ? 'Tactical' : 'Fixed'}</button>`).join('')}</div>
        ${!M ? '<p class="muted">Secondary cards haven’t downloaded yet.</p>' : sc.mode === 'fixed'
          ? `<p class="muted small">Choose two cards to score all game.</p>${all.map((c) => `<button class="frow ${sc.fixed.includes(c.n) ? 'on' : ''}" data-act="secFix" data-i="${i}" data-n="${esc(c.n)}"><span>${sc.fixed.includes(c.n) ? '✓ ' : ''}${esc(c.n)}</span>${c.fixed ? '<span class="tag">Fixed values</span>' : ''}</button>`).join('')}
             ${sc.fixed.map((n) => cardHtml(cardByName(all, n))).join('')}`
          : `<div class="row gap"><button class="btn primary grow" data-act="secDraw" data-i="${i}" ${sc.active.length >= 2 || !deck.length ? 'disabled' : ''}>Draw to 2 (${deck.length} left)</button>
             <button class="btn ghost" data-act="secReset" data-i="${i}">Reshuffle</button></div>
             <p class="muted small">Draw at the start of your Command phase. Once per battle you can spend 1CP to discard one and draw a new one${sc.swapUsed ? ' — <b>used</b>' : ''}.</p>
             ${sc.active.map((n) => `${cardHtml(cardByName(all, n))}<div class="row gap mb"><button class="btn small primary grow" data-act="secDone" data-i="${i}" data-n="${esc(n)}">✓ Achieved</button><button class="btn small ghost grow" data-act="secDiscard" data-i="${i}" data-n="${esc(n)}">Discard</button>${sc.swapUsed ? '' : `<button class="btn small ghost grow" data-act="secSwap" data-i="${i}" data-n="${esc(n)}">New card (1CP)</button>`}</div>`).join('')}
             ${sc.discard.length ? `<p class="muted small">Discarded / achieved: ${esc(sc.discard.join(', '))}</p>` : ''}`}
      </div>`;
    },
    { tall: true, onClose: () => rerender() }
  );
}

const MB = { tab: 'match', fd0: 'Take and Hold', fd1: 'Purge the Foe' };
async function missionsBrowser() {
  const M = await ensureMissions();
  if (!M) return toast('Mission cards are not available yet');
  showSheet(
    () => {
      const tabs = [['match', 'Matchups'], ['pm', 'Primary'], ['sm', 'Secondary'], ['dp', 'Maps'], ['tw', 'Twists']];
      let body = '';
      if (MB.tab === 'match') {
        const fds = fdList();
        body = `<label class="lbl">Your Force Disposition</label><div class="chips">${fds.map((f) => `<button class="chip ${MB.fd0 === f ? 'on' : ''}" data-act="mbFd" data-w="0" data-v="${esc(f)}">${esc(f)}</button>`).join('')}</div>
          <label class="lbl">Opponent's</label><div class="chips">${fds.map((f) => `<button class="chip ${MB.fd1 === f ? 'on' : ''}" data-act="mbFd" data-w="1" data-v="${esc(f)}">${esc(f)}</button>`).join('')}</div>
          <h3 class="sec">Your primary: ${esc(primaryFor(MB.fd0, MB.fd1) || '—')}</h3>${cardHtml(cardByName(M.primary, primaryFor(MB.fd0, MB.fd1)), 'pm')}
          <h3 class="sec">Their primary: ${esc(primaryFor(MB.fd1, MB.fd0) || '—')}</h3>${cardHtml(cardByName(M.primary, primaryFor(MB.fd1, MB.fd0)), 'pm')}
          <h3 class="sec">All matchups</h3><div class="mgrid-wrap"><table class="mgrid"><thead><tr><th>You ↓ / Opp →</th>${fds.map((f) => `<th>${esc(f)}</th>`).join('')}</tr></thead><tbody>
          ${fds.map((a) => `<tr><th>${esc(a)}</th>${fds.map((b) => `<td>${esc(primaryFor(a, b))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      } else {
        const list = { pm: M.primary, sm: M.secondary, dp: M.deployments, tw: M.twists }[MB.tab];
        if (MB.tab === 'sm') body = `<button class="btn primary block" data-act="mbRandom">🎲 Random 2 secondaries</button>${(MB.rand || []).map((n) => cardHtml(cardByName(M.secondary, n))).join('')}<h3 class="sec">All secondaries</h3>`;
        else body = '';
        body += list.map((c) => `<details class="mdet"><summary>${esc(c.n)}${c.fixed ? ' <span class="tag">Fixed values</span>' : ''}</summary>${cardHtml(c, MB.tab)}</details>`).join('');
      }
      return `${head('Missions & cards')}<div class="sheet-sub"><div class="chips scroll">${tabs.map(([k, n]) => `<button class="chip ${MB.tab === k ? 'on' : ''}" data-act="mbTab" data-v="${k}">${n}</button>`).join('')}</div></div><div class="sheet-body">${body}</div>`;
    },
    { tall: true }
  );
}

// ---------------------------------------------------------------- Wound tracker
// Each unit is a queue of models (most numerous type first); damage goes on the current model until it dies.
// p.dmg[uid] = { dead: models removed, cur: wounds lost on the current model }
function woundPool(e, u, l, f) {
  const models = entryModels(e, u, l);
  const en = e.enh && f.enhById.get(e.enh);
  const bonus = (enhMods(en)?.stat?.W || 0) + detEffects(u, l, f).reduce((t, x) => t + (x.mods?.stat?.W || 0), 0);
  const W = (m) => (parseInt(m?.W, 10) || 1) + bonus;
  const types = u.m.length > 1 ? modelTypes(u, models) : null;
  const pool = [];
  if (types) {
    const rows = [...types].map(([n, c]) => ({ c, m: u.m.find((m) => { const a = m.n.toLowerCase(); return a.includes(n) || n.includes(a.replace(/s$/, '')); }) || u.m[0] }));
    rows.sort((a, b) => b.c - a.c);
    for (const r of rows) for (let k = 0; k < r.c; k++) pool.push({ w: W(r.m), n: r.m.n });
  } else for (let k = 0; k < models; k++) pool.push({ w: W(u.m[0]), n: u.m[0]?.n || u.n });
  return pool;
}
function woundState(p, e, pool) {
  const d = (p.dmg || {})[e.uid] || { dead: 0, cur: 0 };
  const alive = Math.max(0, pool.length - d.dead);
  const curM = pool[d.dead];
  const left = curM ? curM.w - d.cur : 0;
  const totalLeft = pool.slice(d.dead).reduce((t, m) => t + m.w, 0) - d.cur;
  return { ...d, alive, curM, left, totalLeft, total: pool.reduce((t, m) => t + m.w, 0) };
}
function woundSummary(p) {
  const l = S.lists.find((x) => x.id === p.listId);
  const f = l && factions.get(l.factionId);
  if (!f) return '';
  let dead = 0;
  for (const e of l.units) {
    const u = f.unitById.get(e.unitId);
    if (!u) continue;
    if (woundState(p, e, woundPool(e, u, l, f)).alive === 0) dead++;
  }
  return dead ? `${dead} destroyed` : '';
}
function woundSheet(i) {
  showSheet(
    () => {
      const g = activeGame();
      const p = g && g.players[i];
      const l = p && S.lists.find((x) => x.id === p.listId);
      const f = l && factions.get(l.factionId);
      if (!f) return `${head('Wounds')}<div class="sheet-body"><p class="muted">This player has no army list in Muster.</p></div>`;
      const order = [];
      for (const e of l.units) if (!(e.attachTo && l.units.some((x) => x.uid === e.attachTo))) {
        order.push([e, false]);
        for (const a of l.units.filter((x) => x.attachTo === e.uid)) order.push([a, true]);
      }
      const rows = order.map(([e, sub]) => {
        const u = f.unitById.get(e.unitId);
        if (!u) return '';
        const pool = woundPool(e, u, l, f);
        const st = woundState(p, e, pool);
        const gone = st.alive === 0;
        const single = pool.length === 1;
        const dmgRange = u.dmg && /^(\d+)\s*-\s*(\d+)$/.exec(u.dmg.w);
        const damaged = !gone && dmgRange && single && st.left >= +dmgRange[1] && st.left <= +dmgRange[2];
        const pct = st.total ? Math.round((st.totalLeft / st.total) * 100) : 0;
        return `<div class="wdrow ${gone ? 'gone' : ''} ${sub ? 'sub' : ''}">
          <div class="wr-top"><div class="wr-name">${sub ? '↳ ' : ''}${esc(e.name || u.n)}</div>
            <div class="wr-state">${gone ? '<b>Destroyed</b>' : single ? `<b>${st.left}</b>/${pool[0].w} W` : `<b>${st.alive}</b>/${pool.length} models`}</div></div>
          <div class="wbar"><span style="width:${pct}%"></span></div>
          ${!gone && !single ? `<div class="small muted">Current model${st.curM.n && u.m.length > 1 ? ` (${esc(st.curM.n)})` : ''}: ${st.left}/${st.curM.w} W</div>` : ''}
          ${damaged ? `<div class="small warn">⚠ ${esc(u.dmg.d)}</div>` : ''}
          <div class="wr-btns">
            <button class="btn small" data-act="wnd" data-i="${i}" data-uid="${e.uid}" data-v="undo" ${st.dead || st.cur ? '' : 'disabled'}>↺ Heal 1</button>
            ${gone ? '' : `${!single ? `<button class="btn small ghost" data-act="wnd" data-i="${i}" data-uid="${e.uid}" data-v="model">✖ Model</button>` : ''}<button class="btn small primary" data-act="wnd" data-i="${i}" data-uid="${e.uid}" data-v="hit">−1 W</button>`}
          </div></div>`;
      });
      return `${head('Wounds · ' + esc(p.name))}<div class="sheet-body">
        <p class="small muted">−1 W damages the current model; when it runs out the next model takes over. ✖ Model removes the current model outright (e.g. damage that doesn't carry over). Heal undoes the last wound.</p>
        <div class="stack">${rows.join('')}</div>
        <button class="btn ghost block mt" data-act="wndReset" data-i="${i}">Reset all wounds</button></div>`;
    },
    { tall: true }
  );
}

// ---------------------------------------------------------------- Settings
function settingsSheet() {
  showSheet(
    () => {
      const c = S.settings.caps;
      const idx = S.index;
      const names = (id) => idx?.factions.find((x) => x.id === id)?.n || id;
      return `${head('Settings')}<div class="sheet-body">
      <h3 class="sec flush">Screen</h3>
      <label class="toggle"><input type="checkbox" data-act="toggleAwake" ${S.settings.keepAwake ? 'checked' : ''}><span>Keep the screen on while Muster is open</span></label>
      <p class="small muted">${wake.supported ? (wake.active ? 'On — the screen won’t sleep while Muster is in front.' : S.settings.keepAwake ? 'Will switch on the next time you tap the app.' : 'Off — your phone’s normal sleep timer applies.') : 'This phone’s browser can’t keep the screen on (iPhone: update iOS, or set Settings → Display &amp; Brightness → Auto-Lock to Never during games).'}</p>
      <h3 class="sec">Game data</h3>
      <p class="small">${idx ? `Data built <b>${fmtDate(idx.built)}</b>${idx.wahapediaUpdate ? ` (Wahapedia updated ${esc(idx.wahapediaUpdate)})` : ''}.` : 'No data downloaded yet.'} The site refreshes it once a month.</p>
      <button class="btn primary block" data-act="updateData">↻ Update data on this phone</button>
      <div class="stack tight">${S.cached.map((id) => `<div class="dl-row"><span>${esc(names(id))}</span><button class="icon small" data-act="removeFaction" data-id="${id}" aria-label="Remove">✕</button></div>`).join('') || '<p class="muted small">No factions saved yet.</p>'}</div>
      <h3 class="sec">Scoring caps</h3>
      <div class="grid2"><label>Primary<input inputmode="numeric" data-bind="cap" data-k="primary" value="${c.primary}"></label><label>Secondary<input inputmode="numeric" data-bind="cap" data-k="secondary" value="${c.secondary}"></label>
      <label>Secondary per round<input inputmode="numeric" data-bind="cap" data-k="secondaryRound" value="${c.secondaryRound ?? ''}"></label><label>Battle ready<input inputmode="numeric" data-bind="cap" data-k="battleReady" value="${c.battleReady}"></label><label>Total<input inputmode="numeric" data-bind="cap" data-k="total" value="${c.total}"></label></div>
      <h3 class="sec">Backup</h3><p class="muted small">Lists and games live only on this phone.</p>
      <div class="row gap"><button class="btn ghost grow" data-act="exportBackup">Export</button><label class="btn ghost grow filebtn">Import<input type="file" accept=".json,application/json" data-bind="importBackup" hidden></label></div>
      <p class="muted small center about">Data powered by <a href="https://wahapedia.ru" target="_blank" rel="noopener">Wahapedia</a>. Muster is an unofficial fan tool for personal use, not affiliated with Games Workshop. Check important rules against your official sources.</p>
    </div>`;
    },
    { tall: true }
  );
}

async function updateData() {
  const results = [];
  try {
    showBusy('Checking for new data…');
    S.index = await data.fetchIndex();
    S.core = await data.downloadCore().catch(() => S.core);
    S.missions = await data.downloadMissions().catch(() => S.missions);
    for (const id of S.cached) {
      showBusy(`Updating ${S.index.factions.find((x) => x.id === id)?.n || id}…`);
      const old = await getFaction(id);
      const nf = await data.downloadFaction(id, S.index.built);
      factions.set(id, nf);
      results.push({ name: nf.n, changes: data.diffPoints(old, nf) });
    }
  } catch (e) {
    toast(e.message);
  } finally {
    hideBusy();
  }
  closeAllSheets();
  rerender();
  const n = results.reduce((t, r) => t + r.changes.length, 0);
  showSheet(() => `${head('Data updated')}<div class="sheet-body">${n ? results.filter((r) => r.changes.length).map((r) => `<h3 class="sec">${esc(r.name)}</h3><ul class="changes">${r.changes.map((c) => `<li>${esc(c.name)}: ${c.kind === 'new' ? `<span class="tag">new</span> ${esc(c.to)}` : `${esc(c.from)} → <b>${esc(c.to)}</b>`}</li>`).join('')}</ul>`).join('') : '<p>No points changes since your last update.</p>'}<p class="muted small">Your lists use the new values automatically.</p></div>`, { tall: n > 8 });
}

async function exportBackup() {
  const blob = new Blob([JSON.stringify({ app: 'muster', v: 2, exported: new Date().toISOString(), lists: S.lists, games: S.games, settings: S.settings, collection: S.collection }, null, 1)], { type: 'application/json' });
  const name = `muster-backup-${new Date().toISOString().slice(0, 10)}.json`;
  try {
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) return await navigator.share({ files: [file], title: 'Muster backup' });
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 1000);
}
async function importBackup(file) {
  try {
    const d = JSON.parse(await file.text());
    if (d.app !== 'muster') throw new Error();
    if (!(await confirmBox(`Import ${plural(d.lists?.length || 0, 'list')} and ${plural(d.games?.length || 0, 'game')}?`, 'Import'))) return;
    const merge = (cur, inc) => {
      const m = new Map(cur.map((x) => [x.id, x]));
      for (const x of inc || []) if (x.factionId || !x.factionFile) m.set(x.id, x);
      return [...m.values()];
    };
    S.lists = merge(S.lists, d.lists);
    S.games = merge(S.games, d.games);
    if (d.collection) S.collection = { ...S.collection, ...d.collection };
    await save();
    toast('Backup imported');
    rerender();
  } catch {
    toast("That file isn't a Muster backup");
  }
}

// ================================================================= actions
const entryOf = (el) => curList().units.find((x) => x.uid === el.dataset.uid);
const A = {
  closeSheet: () => closeSheet(),
  confirmYes: () => confirmResolve?.(true),
  confirmNo: () => confirmResolve?.(false),
  promptOk: () => promptResolve?.($('#promptInput').value),
  tab: (el) => {
    S.tab = el.dataset.tab;
    closeAllSheets();
    render();
  },
  settings: () => settingsSheet(),
  install: async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => {});
    deferredInstall = null;
    rerender();
  },
  // lists
  newList: () => newListFlow().catch((e) => toast(e.message)),
  nlSize: (el) => {
    keepDraftName();
    if (newDraft.pts === SIZES[newDraft.size].pts) newDraft.pts = null;
    newDraft.size = el.dataset.v;
    rerenderTopSheet();
  },
  nlFaction: (el) => {
    keepDraftName();
    newDraft.faction = el.dataset.id;
    rerenderTopSheet();
  },
  nlCreate: () => createList(),
  openList: (el) => {
    S.openListId = el.dataset.id;
    render();
  },
  backToLists: () => {
    S.openListId = null;
    S.reorder = false;
    render();
  },
  downloadForList: async () => {
    try {
      await ensureFaction(curList().factionId);
    } catch (e) {
      toast(e.message);
    }
    rerender();
  },
  importList: async () => {
    const code = await promptBox('Import a list', '', { placeholder: 'Paste the link or code your friend sent', multiline: true, ok: 'Import' });
    if (code) importFromText(code);
  },

  listMenu: () => listMenu(),
  renameList: async () => {
    const l = curList();
    closeAllSheets();
    const v = await promptBox('List name', l.name);
    if (v && v.trim()) {
      l.name = v.trim();
      touch(l);
      rerender();
    }
  },
  editLimits: () => {
    closeAllSheets();
    editLimitsSheet();
  },
  setSize: (el) => {
    const l = curList();
    l.size = el.dataset.v;
    const pts = limitsOf(l).pts;
    l.limits = { ...SIZES[l.size], pts };
    delete l.limits.label;
    touch(l);
    rerenderTopSheet();
  },
  listSide: (el) => {
    listSide = el.dataset.v;
    render();
  },
  moveList: () => {
    const l = curList();
    l.owner = isEnemy(l) ? 'mine' : 'enemy';
    touch(l);
    closeSheet();
    toast(isEnemy(l) ? 'Moved to Enemy lists' : 'Moved to My lists');
    render();
  },
  dupList: () => {
    const l = curList();
    const c = JSON.parse(JSON.stringify(l));
    const map = new Map();
    c.id = uid();
    c.name = l.name + ' (copy)';
    c.created = c.updated = Date.now();
    c.units.forEach((e) => {
      const n = uid();
      map.set(e.uid, n);
      e.uid = n;
    });
    c.units.forEach((e) => (e.attachTo = map.get(e.attachTo) || ''));
    S.lists.push(c);
    save('lists');
    closeAllSheets();
    S.openListId = c.id;
    render();
  },
  deleteList: async () => {
    const l = curList();
    closeAllSheets();
    if (!(await confirmBox(`Delete “${l.name}”?`, 'Delete', true))) return;
    S.lists = S.lists.filter((x) => x.id !== l.id);
    await save('lists');
    S.openListId = null;
    render();
  },
  shareText: () => {
    const l = curList();
    shareText(l.name, listAsText(l, factions.get(l.factionId)));
  },
  shareCode: async () => {
    const l = curList();
    const link = await shareLink(l);
    if (navigator.share) {
      try {
        await navigator.share({ url: link });
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }
    copyText(link);
  },
  stratsForList: () => {
    S.strat.side = 'mine';
    S.strat.listId = curList().id;
    S.tab = 'strats';
    closeAllSheets();
    render();
  },
  toggleIssues: () => {
    S.showIssues = !S.showIssues;
    rerender();
  },
  pickDetachments: () => pickDetachments(),
  detOpen: (el) => detOpenHandler?.(el.dataset.id),
  detToggle: (el) => {
    const l = curList();
    const id = el.dataset.id;
    l.detachments = l.detachments.includes(id) ? l.detachments.filter((x) => x !== id) : [...l.detachments, id];
    const f = factions.get(l.factionId);
    const disp = dispositionsOf(l, f);
    if (l.disposition && !disp.includes(l.disposition)) l.disposition = '';
    if (!l.disposition && disp.length === 1) l.disposition = disp[0];
    touch(l);
    rerenderTopSheet();
  },
  pickDisposition: () => pickDisposition(),
  setDisposition: (el) => {
    const l = curList();
    l.disposition = el.dataset.v;
    touch(l);
    closeSheet();
    rerender();
  },
  armyRules: () => {
    const f = factions.get(curList().factionId);
    showSheet(() => `${head('Army rule')}<div class="sheet-body">${f.armyRules.map((r) => `<div class="rule"><b>${esc(r.n)}</b><div>${rich(r.d)}</div></div>`).join('')}</div>`, { tall: true });
  },
  addUnit: () => addUnitSheet(),
  pickFold: (el) => {
    picker.open[el.dataset.k] = !picker.open[el.dataset.k];
    const l = curList();
    $('#pickResults').innerHTML = pickerResults(factions.get(l.factionId), l);
  },
  toggleAwake: (el) => {
    S.settings.keepAwake = el.checked;
    save('settings');
    wake.sync();
    rerenderTopSheet();
  },
  toggleLegends: (el) => {
    S.settings.showLegends = el.checked;
    save('settings');
    if (S.collView && !sheets.length) return rerender();
    const l = curList();
    $('#pickResults').innerHTML = pickerResults(factions.get(l.factionId), l);
  },
  listFold: (el) => {
    S.foldList = S.foldList || {};
    S.foldList[el.dataset.k] = !S.foldList[el.dataset.k];
    rerender();
  },
  wgStep: (el) => {
    const e = entryOf(el);
    const o = el.dataset.o;
    const c = el.dataset.c;
    e.wg = e.wg || {};
    e.wg[o] = e.wg[o] || {};
    e.wg[o][c] = Math.max(0, (+e.wg[o][c] || 0) + +el.dataset.d);
    touch(curList());
    rerenderTopSheet();
  },
  wgPick: (el) => {
    const e = entryOf(el);
    const o = el.dataset.o;
    const c = el.dataset.c;
    e.wg = e.wg || {};
    const was = e.wg[o]?.[c];
    e.wg[o] = was ? {} : { [c]: 1 };
    touch(curList());
    rerenderTopSheet();
  },
  pickAdd: (el) => {
    addUnit(el.dataset.id);
    if (el.dataset.close) closeSheet();
  },
  viewUnit: (el) => viewUnit(el.dataset.id, !!el.dataset.add),
  editEntry: (el) => {
    if (S.reorder) return;
    editEntry(el.dataset.uid);
  },
  setCost: (el) => {
    const e = entryOf(el);
    e.cost = +el.dataset.v;
    e.lastPts = entryPts(e, factions.get(curList().factionId), curList());
    touch(curList());
    rerenderTopSheet();
  },
  setWarlord: (el) => {
    const l = curList();
    for (const x of l.units) x.warlord = x.uid === el.dataset.uid ? el.checked : false;
    touch(l);
    rerenderTopSheet();
  },
  setEnh: (el) => {
    const e = entryOf(el);
    e.enh = el.dataset.v;
    e.lastPts = entryPts(e, factions.get(curList().factionId), curList());
    touch(curList());
    rerenderTopSheet();
  },
  setMark: (el) => {
    const l = curList();
    const e = l.units.find((x) => x.uid === el.dataset.uid);
    e.mark = e.mark === el.dataset.v ? '' : el.dataset.v;
    touch(l);
    rerender();
    rerenderTopSheet();
  },
  enhInfo: (el) => {
    const id = el.dataset.v;
    if (ENHI.has(id)) ENHI.delete(id);
    else ENHI.add(id);
    rerenderTopSheet();
  },
  setAttach: (el) => {
    const e = entryOf(el);
    e.attachTo = el.dataset.v;
    touch(curList());
    rerenderTopSheet();
  },
  wkw: (el) => showWeaponKeyword(el.dataset.k, el.dataset.u),
  openCollection: () => openCollection(),
  closeCollection: () => {
    S.collView = null;
    render();
  },
  collFold: (el) => {
    S.collView.open[el.dataset.k] = !S.collView.open[el.dataset.k];
    rerender();
  },
  collStep: (el) => {
    const k = ckey(el.dataset.k);
    const c = (S.collection[k] ||= { b: 0, note: '' });
    c.b = Math.max(0, (c.b ?? 0) + +el.dataset.d);
    delete c.n;
    save('collection');
    rerender();
  },
  collNote: async (el) => {
    const k = ckey(el.dataset.k);
    const c = (S.collection[k] ||= { b: 0, note: '' });
    const v = await promptBox(`${el.dataset.k} — note`, c.note || '', { placeholder: 'e.g. magnetised: lascannon / multi-melta', ok: 'Save' });
    if (v != null) {
      c.note = v.trim();
      save('collection');
      rerender();
    }
  },
  togglePickOwned: (el) => {
    S.pickOwned = el.checked;
    const l = curList();
    $('#pickResults').innerHTML = pickerResults(factions.get(l.factionId), l);
  },
  trkStep: (el) => {
    const p = activeGame().players[+el.dataset.i];
    p.trackers ||= {};
    p.trackers[el.dataset.n] = Math.max(0, (p.trackers[el.dataset.n] || 0) + +el.dataset.d);
    save('games');
    rerender();
  },
  addTracker: async (el) => {
    const p = activeGame().players[+el.dataset.i];
    const v = await promptBox('New counter', '', { placeholder: 'e.g. Miracle dice, Blood tithe', ok: 'Add' });
    if (v && v.trim()) {
      p.trackers ||= {};
      p.trackers[v.trim()] ??= 0;
      save('games');
      rerender();
    }
  },
  toggleReorder: () => {
    S.reorder = !S.reorder;
    rerender();
  },
  moveItem: (el) => moveItem(el.dataset.uid, +el.dataset.d),
  entryTab: (el) => {
    entryTab = el.dataset.v;
    rerenderTopSheet();
    const b = document.querySelector('.sheet:last-of-type .sheet-body');
    if (b) b.scrollTop = 0;
  },
  toggleEx: (el) => {
    const e = entryOf(el);
    const v = el.dataset.v;
    e.ex = (e.ex || []).includes(v) ? e.ex.filter((x) => x !== v) : [...(e.ex || []), v];
    touch(curList());
    rerenderTopSheet();
  },
  dupEntry: (el) => {
    const l = curList();
    const e = entryOf(el);
    l.units.splice(l.units.indexOf(e) + 1, 0, { ...e, uid: uid(), warlord: false, enh: '', attachTo: '' });
    touch(l);
    closeSheet();
  },
  removeEntry: (el) => {
    const l = curList();
    const id = el.dataset.uid;
    l.units = l.units.filter((x) => x.uid !== id);
    l.units.forEach((x) => x.attachTo === id && (x.attachTo = ''));
    touch(l);
    closeSheet();
  },
  // stratagems
  stSide: (el) => {
    S.strat.side = el.dataset.v;
    save('settings');
    render();
  },
  stPhase: (el) => {
    S.strat.phase = el.dataset.v;
    S.strat.fold = {};
    rerender();
  },
  stTurn: (el) => {
    S.strat.turn = el.dataset.v;
    rerender();
  },
  stCore: () => {
    S.strat.core = !S.strat.core;
    save('settings');
    rerender();
  },
  stAll: () => {
    S.strat.allDets = !S.strat.allDets;
    rerender();
  },
  stToggle: (el) => {
    S.strat.open[el.dataset.id] = !S.strat.open[el.dataset.id];
    keepScroll = true;
    hydrateStrats();
  },
  stOppPick: () => oppPickSheet(),
  rulesFold: (el) => {
    RQ.open[el.dataset.k] = !RQ.open[el.dataset.k];
    keepScroll = true;
    hydrateRules();
  },
  rulesItem: (el) => {
    RQ.item[el.dataset.k] = !RQ.item[el.dataset.k];
    hydrateRules();
  },
  stFold: (el) => {
    const k = el.dataset.k;
    const st = S.strat;
    st.fold ||= {};
    const auto = el.dataset.auto === '1';
    const open = auto ? st.fold[k] !== false : st.fold[k] === true;
    st.fold[k] = !open;
    keepScroll = true;
    hydrateStrats();
  },
  stFoldAll: (el) => {
    const st = S.strat;
    st.fold = {};
    const names = [...document.querySelectorAll('[data-act=stFold]')].map((b) => b.dataset.k);
    for (const n of names) st.fold[n] = el.dataset.v === 'open';
    hydrateStrats();
  },
  oppDet: (el) => {
    const st = S.strat;
    const id = el.dataset.id;
    st.oppDets = st.oppDets.includes(id) ? st.oppDets.filter((x) => x !== id) : [...st.oppDets, id];
    save('settings');
    rerenderTopSheet();
  },
  stDownload: async (el) => {
    try {
      await ensureFaction(el.dataset.id);
    } catch (e) {
      toast(e.message);
    }
    rerender();
  },
  stUse: (el) => {
    const g = activeGame();
    if (!g) return;
    const p = S.strat.side === 'opp' ? 1 : 0;
    const cp = parseInt(el.dataset.cp, 10) || 0;
    if (g.players[p].cp < cp) return toast(`${g.players[p].name} only has ${g.players[p].cp} CP`);
    g.players[p].cp -= cp;
    (g.log ||= []).push({ r: g.round, p, n: el.dataset.n, cp });
    save('games');
    toast(`${el.dataset.n}: −${cp} CP (${g.players[p].cp} left)`);
    rerender();
  },
  // missions
  missionsBrowser: () => missionsBrowser(),
  mbTab: (el) => {
    MB.tab = el.dataset.v;
    rerenderTopSheet();
  },
  mbFd: (el) => {
    MB['fd' + el.dataset.w] = el.dataset.v;
    rerenderTopSheet();
  },
  gameMission: async () => {
    await ensureMissions();
    gameMissionSheet();
  },
  gSwapPm: () => {
    const g = activeGame();
    [g.players[0].pm, g.players[1].pm] = [g.players[1].pm, g.players[0].pm];
    save('games');
    rerenderTopSheet();
  },
  gRollDep: () => {
    const g = activeGame();
    const d = S.missions.deployments;
    g.deployment = d[Math.floor(Math.random() * d.length)].n;
    save('games');
    rerenderTopSheet();
  },
  secSheet: async (el) => {
    await ensureMissions();
    secSheet(+el.dataset.i);
  },
  secMode: (el) => {
    activeGame().players[+el.dataset.i].sec.mode = el.dataset.v;
    save('games');
    rerenderTopSheet();
  },
  secFix: (el) => {
    const sc = activeGame().players[+el.dataset.i].sec;
    const n = el.dataset.n;
    sc.fixed = sc.fixed.includes(n) ? sc.fixed.filter((x) => x !== n) : [...sc.fixed, n].slice(-2);
    save('games');
    rerenderTopSheet();
  },
  secQuickDraw: async (el) => {
    await ensureMissions();
    if (!S.missions) return toast('Secondary cards haven’t downloaded yet');
    const p = activeGame().players[+el.dataset.i];
    p.sec ||= { mode: 'tactical', fixed: [], active: [], discard: [], swapUsed: false };
    const sc = p.sec;
    const deck = S.missions.secondary.map((c) => c.n).filter((n) => !sc.active.includes(n) && !sc.discard.includes(n));
    if (!deck.length) return toast('Deck empty — open Secondaries to reshuffle');
    const drawn = [];
    while (sc.active.length < 2 && deck.length) {
      const n = deck.splice(Math.floor(Math.random() * deck.length), 1)[0];
      sc.active.push(n);
      drawn.push(n);
    }
    save('games');
    toast(`${p.name} drew: ${drawn.join(' & ')}`);
    rerender();
  },
  mbRandom: () => {
    const all = S.missions?.secondary || [];
    if (!all.length) return;
    MB.rand = [];
    const pool = [...all];
    while (MB.rand.length < 2 && pool.length) MB.rand.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0].n);
    rerenderTopSheet();
  },
  secDraw: (el) => {
    const sc = activeGame().players[+el.dataset.i].sec;
    const deck = S.missions.secondary.map((c) => c.n).filter((n) => !sc.active.includes(n) && !sc.discard.includes(n));
    while (sc.active.length < 2 && deck.length) sc.active.push(deck.splice(Math.floor(Math.random() * deck.length), 1)[0]);
    save('games');
    rerenderTopSheet();
  },
  secDone: (el) => {
    const sc = activeGame().players[+el.dataset.i].sec;
    sc.active = sc.active.filter((x) => x !== el.dataset.n);
    sc.discard.push(el.dataset.n);
    save('games');
    toast('Add the VP to this round’s Secondary score');
    rerenderTopSheet();
  },
  secDiscard: (el) => {
    const sc = activeGame().players[+el.dataset.i].sec;
    sc.active = sc.active.filter((x) => x !== el.dataset.n);
    sc.discard.push(el.dataset.n);
    save('games');
    rerenderTopSheet();
  },
  secSwap: (el) => {
    const g = activeGame();
    const p = g.players[+el.dataset.i];
    const sc = p.sec;
    if (p.cp < 1) return toast(`${p.name} has no CP`);
    p.cp -= 1;
    (g.log ||= []).push({ r: g.round, p: +el.dataset.i, n: `New secondary (${el.dataset.n})`, cp: 1 });
    sc.swapUsed = true;
    sc.active = sc.active.filter((x) => x !== el.dataset.n);
    sc.discard.push(el.dataset.n);
    A.secDraw(el);
  },
  secReset: (el) => {
    const sc = activeGame().players[+el.dataset.i].sec;
    sc.active = [];
    sc.discard = [];
    sc.swapUsed = false;
    save('games');
    rerenderTopSheet();
  },
  // battle
  newGame: () => newGameSheet(),
  ngStart: async () => {
    startGame();
    // make sure both armies' data is on the phone for stratagems and trackers
    const g = activeGame();
    for (const p of g?.players || []) {
      const l = S.lists.find((x) => x.id === p.listId);
      if (l) await ensureFaction(l.factionId).catch(() => null);
    }
    if (g) {
      const got = applyRoundCp(g);
      save('games');
      if (got.length) toast(got.join(' · '));
    }
    for (const p of g?.players || []) {
      if (p.factionId && !factions.has(p.factionId)) {
        try {
          await ensureFaction(p.factionId);
        } catch {
          /* offline: they can download later from the Stratagems tab */
        }
      }
    }
    rerender();
  },
  setRound: (el) => {
    activeGame().round = +el.dataset.v;
    save('games');
    rerender();
  },
  nextRound: () => {
    const g = activeGame();
    g.round = Math.min(5, g.round + 1);
    const got = applyRoundCp(g);
    save('games');
    render();
    if (got.length) toast(got.join(' · '));
  },
  step: (el) => {
    const g = activeGame();
    const [k, i] = el.dataset.k.split(':');
    const p = g.players[+i];
    const d = +el.dataset.d;
    if (k === 'cp') p.cp = Math.max(0, p.cp + d);
    else {
      const arr = k === 'pri' ? p.primary : p.secondary;
      arr[g.round - 1] = Math.max(0, (+arr[g.round - 1] || 0) + d);
    }
    save('games');
    rerender();
  },
  cpBoth: () => {
    activeGame().players.forEach((p) => (p.cp += 1));
    save('games');
    rerender();
  },
  woundOpen: async (el) => {
    const p = activeGame().players[+el.dataset.i];
    const l = S.lists.find((x) => x.id === p.listId);
    if (!l) return toast('That list was deleted');
    await ensureFaction(l.factionId);
    woundSheet(+el.dataset.i);
  },
  wnd: (el) => {
    const g = activeGame();
    const p = g.players[+el.dataset.i];
    const l = S.lists.find((x) => x.id === p.listId);
    const f = factions.get(l.factionId);
    const e = l.units.find((x) => x.uid === el.dataset.uid);
    const pool = woundPool(e, f.unitById.get(e.unitId), l, f);
    p.dmg = p.dmg || {};
    const d = p.dmg[e.uid] || { dead: 0, cur: 0 };
    if (el.dataset.v === 'hit' && d.dead < pool.length) {
      d.cur++;
      if (d.cur >= pool[d.dead].w) {
        d.dead++;
        d.cur = 0;
      }
    } else if (el.dataset.v === 'model' && d.dead < pool.length) {
      d.dead++;
      d.cur = 0;
    } else if (el.dataset.v === 'undo') {
      if (d.cur > 0) d.cur--;
      else if (d.dead > 0) {
        d.dead--;
        d.cur = pool[d.dead].w - 1;
      }
    }
    p.dmg[e.uid] = d;
    save('games');
    rerenderTopSheet();
    rerender();
  },
  wndReset: async (el) => {
    if (!(await confirmBox('Reset all wounds for this player?'))) return;
    activeGame().players[+el.dataset.i].dmg = {};
    save('games');
    rerenderTopSheet();
    rerender();
  },
  toggleBR: (el) => {
    activeGame().players[+el.dataset.i].battleReady = el.checked;
    save('games');
    rerender();
  },
  renamePlayer: async (el) => {
    const p = activeGame().players[+el.dataset.i];
    const v = await promptBox('Player name', p.name);
    if (v && v.trim()) {
      p.name = v.trim();
      save('games');
      rerender();
    }
  },
  openPlayerList: (el) => {
    const id = activeGame().players[+el.dataset.i].listId;
    if (!S.lists.some((l) => l.id === id)) return toast('That list was deleted');
    S.tab = 'army';
    S.openListId = id;
    render();
  },
  playerStrats: (el) => {
    const i = +el.dataset.i;
    const p = activeGame().players[i];
    if (i === 0) {
      S.strat.side = 'mine';
      if (p.listId) S.strat.listId = p.listId;
    } else {
      S.strat.side = 'opp';
      const l = S.lists.find((x) => x.id === p.listId);
      if (l) {
        S.strat.oppFaction = l.factionId;
        S.strat.oppDets = [...l.detachments];
      } else if (p.factionId) S.strat.oppFaction = p.factionId;
    }
    S.tab = 'strats';
    render();
  },
  gameMenu: () => showSheet(() => `${head('Game')}<div class="sheet-body menu"><button data-act="renameMission">✎ Mission name</button><button data-act="shareGame">📋 Share result</button><button data-act="endGame">🏁 Finish game</button><button class="danger-text" data-act="abandonGame">🗑 Discard game</button></div>`),
  renameMission: async () => {
    const g = activeGame();
    closeAllSheets();
    const v = await promptBox('Mission', g.mission);
    if (v != null) {
      g.mission = v.trim();
      save('games');
      rerender();
    }
  },
  shareGame: () => shareText('Game result', gameSummary(activeGame())),
  endGame: async () => {
    closeAllSheets();
    const g = activeGame();
    if (!(await confirmBox('Finish this game and save the result?', 'Finish'))) return;
    g.finished = true;
    S.activeGameId = null;
    await save();
    render();
    A.viewGame({ dataset: { id: g.id } });
  },
  abandonGame: async () => {
    closeAllSheets();
    if (!(await confirmBox('Discard this game?', 'Discard', true))) return;
    S.games = S.games.filter((x) => x.id !== S.activeGameId);
    S.activeGameId = null;
    await save();
    render();
  },
  viewGame: (el) => {
    const g = S.games.find((x) => x.id === el.dataset.id);
    if (!g) return;
    showSheet(() => `${head(`${g.players[0].name} vs ${g.players[1].name}`)}<div class="sheet-body"><pre class="summary">${esc(gameSummary(g))}</pre><div class="row gap"><button class="btn ghost grow" data-act="reopenGame" data-id="${g.id}">Reopen</button><button class="btn ghost grow" data-act="copyGame" data-id="${g.id}">Copy</button><button class="btn danger grow" data-act="deleteGame" data-id="${g.id}">Delete</button></div></div>`);
  },
  reopenGame: (el) => {
    if (activeGame()) return toast('Finish your current game first');
    const g = S.games.find((x) => x.id === el.dataset.id);
    g.finished = false;
    S.activeGameId = g.id;
    save();
    closeAllSheets();
    render();
  },
  copyGame: (el) => copyText(gameSummary(S.games.find((x) => x.id === el.dataset.id))),
  deleteGame: async (el) => {
    const id = el.dataset.id;
    closeAllSheets();
    if (!(await confirmBox('Delete this game record?', 'Delete', true))) return;
    S.games = S.games.filter((x) => x.id !== id);
    await save('games');
    render();
  },
  // settings
  updateData: () => updateData(),
  removeFaction: async (el) => {
    const id = el.dataset.id;
    const used = S.lists.filter((l) => l.factionId === id).length;
    if (!(await confirmBox(`Remove this faction's data from the phone?${used ? ` ${plural(used, 'list')} will need it re-downloaded.` : ''}`, 'Remove', true))) return;
    await data.removeFaction(id);
    factions.delete(id);
    S.cached = await data.cachedFactionIds();
    rerenderTopSheet();
  },
  exportBackup: () => exportBackup(),
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || !el.dataset.act) return;
  if (el.tagName === 'INPUT' && el.type === 'checkbox') return;
  const fn = A[el.dataset.act];
  if (fn) {
    e.preventDefault();
    fn(el, e);
  }
});
document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.matches('input[type=checkbox][data-act]')) return A[el.dataset.act]?.(el, e);
  const b = el.dataset?.bind;
  if (b === 'importBackup' && el.files[0]) importBackup(el.files[0]);
  if (b === 'stepVal') {
    const g = activeGame();
    const [k, i] = el.dataset.k.split(':');
    const p = g.players[+i];
    const v = Math.max(0, parseInt(el.value, 10) || 0);
    if (k === 'cp') p.cp = v;
    else (k === 'pri' ? p.primary : p.secondary)[g.round - 1] = v;
    save('games');
    rerender();
  }
  if (b === 'cap') {
    S.settings.caps[el.dataset.k] = Math.max(0, parseInt(el.value, 10) || 0);
    save('settings');
  }
  if (b === 'limit') {
    const l = curList();
    l.limits = { ...limitsOf(l), [el.dataset.k]: Math.max(0, parseInt(el.value, 10) || 0) };
    touch(l);
    rerenderTopSheet();
  }
  if (b === 'ptsOverride') {
    const ent = entryOf(el);
    ent.ptsOverride = el.value.trim() === '' ? null : Math.max(0, parseInt(el.value, 10) || 0);
    touch(curList());
    rerenderTopSheet();
  }
  if (/^gFd[01]$/.test(b || '')) {
    const g = activeGame();
    const i = +b.slice(-1);
    g.players[i].fd = el.value;
    for (const [k, p] of g.players.entries()) p.pm = primaryFor(p.fd, g.players[1 - k].fd) || p.pm;
    save('games');
    rerenderTopSheet();
  }
  if (/^gPm[01]$/.test(b || '')) {
    activeGame().players[+b.slice(-1)].pm = el.value;
    save('games');
    rerenderTopSheet();
  }
  if (b === 'gDep' || b === 'gTw') {
    activeGame()[b === 'gDep' ? 'deployment' : 'twist'] = el.value;
    save('games');
    rerenderTopSheet();
  }
  if (b === 'ngList0') {
    const l = S.lists.find((x) => x.id === el.value);
    if (l && l.disposition && $('#ngFd0')) $('#ngFd0').value = l.disposition;
  }
  if (b === 'collN') {
    const c = (S.collection[ckey(el.dataset.k)] ||= { b: 0, note: '' });
    c.b = Math.max(0, parseInt(el.value, 10) || 0);
    delete c.n;
    save('collection');
    rerender();
  }
  if (b === 'collFaction') {
    S.collView = { factionId: el.value, q: '', open: {} };
    render();
    if (el.value) {
      try {
        await ensureFaction(el.value);
      } catch (err) {
        toast(err.message);
      }
      rerender();
    }
  }
  if (b === 'stList') {
    S.strat.listId = el.value;
    save('settings');
    rerender();
  }
  if (b === 'oppFaction') {
    S.strat.oppFaction = el.value;
    S.strat.oppDets = [];
    save('settings');
    rerenderTopSheet();
    if (el.value) {
      try {
        await ensureFaction(el.value);
      } catch (err) {
        toast(err.message);
      }
      rerenderTopSheet();
    }
  }
});
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'pickQ') {
    picker.q = el.value;
    const l = curList();
    $('#pickResults').innerHTML = pickerResults(factions.get(l.factionId), l);
    return;
  }
  if (el.id === 'collQ') {
    S.collView.q = el.value;
    const pos = el.selectionStart;
    rerender();
    const n = $('#collQ');
    if (n) {
      n.focus();
      n.setSelectionRange(pos, pos);
    }
    return;
  }
  if (el.id === 'rulesQ') {
    RQ.q = el.value;
    hydrateRules();
    return;
  }
  if (el.id === 'stQ') {
    S.strat.q = el.value;
    hydrateStrats();
    return;
  }
  const b = el.dataset?.bind;
  if (b === 'entryNotes') {
    entryOf(el).notes = el.value;
    touch(curList());
  }
  if (b === 'secNote') {
    activeGame().players[+el.dataset.i].secNames = el.value;
    save('games');
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'promptInput' && e.target.tagName === 'INPUT') A.promptOk();
  if (e.key === 'Escape' && sheets.length) closeSheet();
});
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  if (S.tab === 'army' && !S.openListId) rerender();
});

// ================================================================= boot
// ---------------------------------------------------------------- Keep the screen awake
// Screen Wake Lock: released by the browser whenever the app is hidden, so take it again on return
const wake = {
  lock: null,
  get supported() {
    return 'wakeLock' in navigator;
  },
  get active() {
    return !!(this.lock && !this.lock.released);
  },
  async sync() {
    if (!this.supported) return;
    const want = S.settings.keepAwake && document.visibilityState === 'visible';
    try {
      if (want && !this.active) this.lock = await navigator.wakeLock.request('screen');
      else if (!want && this.active) {
        await this.lock.release();
        this.lock = null;
      }
    } catch {
      // refused (e.g. battery saver, or no tap yet): try again on the next tap
    }
  },
};
document.addEventListener('visibilitychange', () => wake.sync());
document.addEventListener('pointerup', () => { if (S.settings.keepAwake && !wake.active) wake.sync(); }, { passive: true });

async function boot() {
  const [lists, games, settings, idx, core, coll] = await Promise.all([store.get('kv', 'lists'), store.get('kv', 'games'), store.get('kv', 'settings'), data.cachedIndex(), data.cachedCore(), store.get('kv', 'collection')]);
  S.collection = coll || {};
  // lists from the old 10th edition version can't be read by this one
  S.lists = (lists || []).filter((l) => l.factionId);
  S.games = games || [];
  if (settings) {
    S.activeGameId = settings.activeGameId || null;
    const oldCaps = settings.caps || {};
    if (oldCaps.secondary === 40 && oldCaps.secondaryRound == null) oldCaps.secondary = 45; // 10th edition default → 11th
    S.settings = { ...S.settings, showLegends: !!settings.showLegends, keepAwake: settings.keepAwake !== false, caps: { ...S.settings.caps, ...oldCaps } };
    if (settings.strat) S.strat = { ...S.strat, ...settings.strat, open: {}, q: '' };
  }
  S.index = idx || null;
  S.core = core || null;
  S.missions = (await data.cachedMissions()) || null;
  S.cached = await data.cachedFactionIds();
  for (const l of S.lists) await getFaction(l.factionId);
  if (S.strat.oppFaction) await getFaction(S.strat.oppFaction);
  if (activeGame()) S.tab = 'battle';
  render();
  wake.sync();
  if (/#i=/.test(location.hash)) {
    const h = location.hash;
    history.replaceState(history.state, '', location.pathname + location.search);
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    if (ios && !standalone) {
      // Safari and the home-screen app keep separate storage on iPhone: import inside the app instead
      if (await confirmBox('To add this list to your Muster app: tap Copy, open Muster from your home screen, then Army → Import and paste.', 'Copy')) copyText(location.origin + location.pathname + h);
    } else if (await confirmBox('Import the army list from this link? It will go into Enemy lists.', 'Import')) importFromText(h);
  }
  store.requestPersistence();
  // refresh the faction index quietly in the background
  // when the site has newer data than this phone (monthly), refresh saved factions quietly
  data
    .fetchIndex()
    .then(async (i) => {
      S.index = i;
      let changed = false;
      for (const id of S.cached) {
        const f = await getFaction(id);
        if (f && f.built !== i.built) {
          const nf = await data.downloadFaction(id, i.built);
          factions.set(id, nf);
          changed = true;
        }
      }
      if (changed) {
        S.core = await data.downloadCore().catch(() => S.core);
        S.missions = await data.downloadMissions().catch(() => S.missions);
        toast('Game data updated');
        rerender();
      }
    })
    .catch(() => {});
}
boot().catch((e) => {
  console.error(e);
  $('#view').innerHTML = `<div class="pad"><p>Muster couldn't start: ${esc(e.message)}</p></div>`;
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(() => {});

window.__muster = { getFaction: ensureFaction, detEffects, markInfo, enhMods, fxSummary, enhRestrictOk, detectTrackers, S, factions, validate, listPts, listDp, encodeList, decodeList };
