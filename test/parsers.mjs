// Parser and label tests. Pulls the real functions out of index.html (the
// inline script above the APP STATE banner is DOM-free), so the tests can't
// drift from the app.
//
//   node test/parsers.mjs                  fixtures + unit checks
//   node test/parsers.mjs --make-fixtures  re-cut fixtures from samples-private/*.pdf
//
// samples-private/ holds real yard list PDFs from Smartsheet. They carry site
// contacts' names and mobile numbers, and this repo is public, so they are
// gitignored. test/fixtures/*.json are cut from them with every line above
// the column header dropped (customer, contact, address, file path), keeping
// only the Job No / Zone / list title lines and the table itself.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const appScript = scripts[scripts.length - 1];
const MARKER = '/* =========================================================================\n   APP STATE';
const cut = appScript.indexOf(MARKER);
if(cut < 0) throw new Error('APP STATE banner not found in index.html; update MARKER in test/parsers.mjs');
const logic = appScript.slice(0, cut);
const api = new Function(logic + `; return { CONFIG, groupRows, findHeaderColumns, parseYardList, parseSize, assignItemKeys,
  replayEvents, openSessionsFrom, packedQty, nextPackNumber, pieceLabelZpl, packLabelZpl, packLabelPages, testLabelZpl,
  zplText, labelDots, fitFont, getPageItems, colourSplit, colourAddOne, colourAll, colourBackground };`)();

let failures = 0, checks = 0;
function check(cond, msg){ checks++; if(!cond){ failures++; console.log('  FAIL ' + msg); } }
function eq(a, b, msg){ check(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b) + ')'); }

const fixturesDir = path.join(here, 'fixtures');
const privateDir = path.join(root, 'samples-private');

// ---------------------------------------------------------------- fixtures
if(process.argv.includes('--make-fixtures')){
  const pdfjs = require(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.js'));
  fs.mkdirSync(fixturesDir, { recursive: true });
  const files = fs.existsSync(privateDir) ? fs.readdirSync(privateDir).filter(f => /\.pdf$/i.test(f)) : [];
  if(!files.length) console.log('No PDFs in samples-private/');
  for(const f of files){
    const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(path.join(privateDir, f))), disableWorker: true, verbosity: 0 }).promise;
    const pages = [];
    for(let p = 1; p <= doc.numPages; p++) pages.push(await api.getPageItems(await doc.getPage(p)));
    const parsed = api.parseYardList(pages);
    // Strip: page 1 keeps only the job/zone/title lines above the header;
    // every page drops file paths and anything naming people or places.
    const KEEP_ABOVE = /Job\s*No|Zone\s*\/\s*Stage|PURLIN ITEMS/i;
    const DROP_ALWAYS = /\\|Job Info|BraemarAve|Site Contact|Customer|Project and Location|Ph 02|Drawn By/i;
    const stripped = pages.map((items, pi) => {
      const rows = api.groupRows(items);
      const hi = rows.findIndex(r => api.findHeaderColumns(r));
      return rows.filter((r, ri) => {
        const text = r.items.map(i => i.str).join(' ');
        if(DROP_ALWAYS.test(text)) return false;
        if(pi === 0 && hi >= 0 && ri < hi) return KEEP_ABOVE.test(text);
        if(pi > 0 && hi < 0 && ri < 3 && !/^\d+$/.test(r.items[0].str)) return false; // repeated page title lines
        return true;
      }).flatMap(r => r.items
        // The drafter's initials share a line with Total Weight; not needed.
        .filter(i => !(/kg/.test(r.items.map(x => x.str).join(' ')) && /^[A-Z]\.?[A-Z]\.?$/.test(i.str)))
        .map(i => ({ x: Math.round(i.x * 10) / 10, y: Math.round(i.y * 10) / 10, str: i.str, h: Math.round(i.h) })));
    });
    const name = f.replace(/\.pdf$/i, '').replace(/^(\d{5}-LGS-[A-Z0-9]+-\d{3}).*?-\s*(YARD LIST.*)$/i, '$1 $2').replace(/[^A-Za-z0-9 \-]/g, '').replace(/\s+/g, ' ').trim();
    const out = { source: f.replace(/\s+-\s+.*$/, '') + ' (stripped)', expect: {
      items: parsed.items.length, qty: parsed.items.reduce((s, i) => s + i.qty, 0), totalQty: parsed.totalQty,
      totalWeight: parsed.totalWeight, jobNo: parsed.jobNo, zone: parsed.zone, listTitle: parsed.listTitle }, pages: stripped };
    fs.writeFileSync(path.join(fixturesDir, name + '.json'), JSON.stringify(out));
    console.log('wrote', name + '.json', JSON.stringify(out.expect));
  }
}

// Yard lists whose printed Total is wrong: [lines add up to, Total row says].
// 25455 Building 1 (W-14414): 66 lines, 77 pieces counted by both this parser
// and pdftotext, Total says 75; the same sheet shows #REF! in its comments, so
// the Excel SUM range is broken. Not a parser fault.
const KNOWN_BAD_TOTALS = { '25455-LGS-1-720 ': [77, 75] };

console.log('Yard list fixtures');
const fixtures = fs.existsSync(fixturesDir) ? fs.readdirSync(fixturesDir).filter(f => f.endsWith('.json')) : [];
check(fixtures.length > 0, 'no fixtures in test/fixtures');
for(const f of fixtures){
  const fx = JSON.parse(fs.readFileSync(path.join(fixturesDir, f), 'utf8'));
  const r = api.parseYardList(fx.pages);
  const qty = r.items.reduce((s, i) => s + i.qty, 0);
  const keys = new Set(r.items.map(i => i.key));
  const kg = r.items.reduce((s, i) => s + i.kgEach * i.qty, 0);
  console.log('  ' + f.padEnd(70) + String(r.items.length).padStart(4) + ' lines ' + String(qty).padStart(5) + ' pcs  job ' + r.jobNo + '  zone ' + r.zone + '  ' + r.listTitle);
  // The yard list's own Total row is the independent check that no line was
  // dropped or doubled.
  if(r.totalQty !== null){
    const known = KNOWN_BAD_TOTALS[f.slice(0, 16)];
    if(known){
      // GAP: the PDF's own Total is wrong; the app warns the operator.
      eq([qty, r.totalQty], known, f + ': known wrong Total row (GAP)');
      console.log('    GAP Total row says ' + r.totalQty + ', the lines add up to ' + qty + ' (checked with pdftotext too)');
    } else eq(qty, r.totalQty, f + ': pieces vs the Total row');
  }
  eq(r.items.length, fx.expect.items, f + ': line count');
  eq(r.jobNo, fx.expect.jobNo, f + ': job no');
  eq(r.zone, fx.expect.zone, f + ': zone');
  check(r.jobNo && /^\d{5}$/.test(r.jobNo), f + ': job number read');
  check(keys.size === r.items.length, f + ': item keys unique');
  check(r.items.every(i => i.mark && i.qty > 0 && i.length > 0 && i.profile), f + ': every line has mark, qty, length, profile');
  if(r.totalWeight) check(Math.abs(kg - r.totalWeight) < 0.5, f + ': weights add up to Total Weight (' + kg.toFixed(2) + ' vs ' + r.totalWeight + ')');
  check(!r.items.some(i => /^#REF!$/i.test(i.comment)), f + ': #REF! comments dropped');
}

// ------------------------------------------------- specific known layouts
function fx(name){
  const f = fixtures.find(x => x.includes(name));
  return f ? api.parseYardList(JSON.parse(fs.readFileSync(path.join(fixturesDir, f), 'utf8')).pages) : null;
}
const f1 = fx('25411-LGS-F1-721');
if(f1){
  // R121 is listed twice with different lengths; each line keeps its own key.
  eq(f1.items.filter(i => i.mark === 'R121').map(i => i.key), ['R121 @7314', 'R121 @7316'], 'F1: repeated mark keyed by length');
  // A row drawn 1pt apart (R121 7314: 359/358) still reads as one line.
  eq(f1.items.find(i => i.key === 'R121 @7314').qty, 12, 'F1: split row R121 qty');
  eq(f1.items.find(i => i.mark === 'R118').comment, 'Cut on site', 'F1: comment');
  eq(f1.items.find(i => i.mark === 'SR107').profile + ' ' + f1.items.find(i => i.mark === 'SR107').gauge, 'SR251 2.4', 'F1: SR 251 x 2.4');
}
const fac = fx('24438-LGS-V-721');
if(fac){
  // R1005 has no Rev.
  eq(fac.items.find(i => i.mark === 'R1005').qty, 45, 'V factory: blank Rev line still read');
  eq(fac.items.find(i => i.mark === 'R1005').rev, '', 'V factory: blank Rev');
}
const coil = fx('25403-LGS-E1-720');
if(coil){
  eq(coil.items.map(i => [i.mark, i.material, i.profile, i.gauge, i.qty]), [['BP100', 'PURLIN COIL', '212', '2.4', 162], ['BP101', 'PURLIN COIL', '212', '2.4', 30]], 'E1: purlin coil 212x2.4mm');
}
const multi = fx('25455-LGS-1-720');
if(multi){
  check(new Set(multi.items.map(i => i.page)).size === 3, '25455: lines read from all 3 pages (header only on page 1)');
}

// ------------------------------------------------------------ unit checks
console.log('Units');
eq(api.parseSize('C250 x 1.9 BMT'), { profile: 'C250', gauge: '1.9' }, 'parseSize C250');
eq(api.parseSize('SR 251 x 1.9 BMT'), { profile: 'SR251', gauge: '1.9' }, 'parseSize SR 251');
eq(api.parseSize('212x2.4mm'), { profile: '212', gauge: '2.4' }, 'parseSize coil');
eq(api.parseSize('EC250 x 2.40 BMT'), { profile: 'EC250', gauge: '2.4' }, 'parseSize EC250 2.40');
{
  const items = [{ mark: 'A', length: 1 }, { mark: 'B', length: 5 }, { mark: 'B', length: 6 }, { mark: 'C', length: 2 }, { mark: 'C', length: 2 }];
  api.assignItemKeys(items);
  eq(items.map(i => i.key), ['A', 'B @5', 'B @6', 'C @2 #1', 'C @2 #2'], 'assignItemKeys');
}
{
  const s = api.replayEvents([
    { id: 1, event: 'set_done', item_key: 'R1', data: { done: 3 } },
    { id: 2, event: 'pack_create', data: { number: 1, contents: [{ key: 'R1', mark: 'R1', qty: 2 }] } },
    { id: 4, event: 'set_done', item_key: 'R1', data: { done: 5 } },
    { id: 3, event: 'set_done', item_key: 'R1', data: { done: 9 } },
    { id: 5, event: 'pack_create', data: { number: 2, contents: [{ key: 'R1', mark: 'R1', qty: 1 }] } },
    { id: 6, event: 'pack_delete', data: { number: 1 } },
    { id: 7, event: 'session_end', data: { session_start: '2026-12-01T00:00:00Z', pieces: 4 } }
  ]);
  eq(s.done, { R1: 5 }, 'replay: latest set_done by id wins');
  eq(s.packs.map(p => p.number), [2], 'replay: deleted pack gone');
  eq(api.packedQty(s.packs, 'R1'), 1, 'packedQty');
  eq(api.nextPackNumber(s.packs), 3, 'next pack number after the highest');
  eq(s.sessions.length, 1, 'replay: sessions');
}
{
  const s = api.replayEvents([
    { id: 1, event: 'set_colour', item_key: 'R1', data: { colour: 'blue' } },
    { id: 2, event: 'set_colour', item_key: 'R2', data: { colour: 'green' } },
    { id: 3, event: 'set_colour', item_key: 'R2', data: { colour: null } },
    { id: 4, event: 'set_colour', item_key: 'R3', data: { colour: 'not-a-colour' } }
  ]);
  eq(s.colour, { R1: { blue: null } }, 'replay: old whole-line colours, cleared and unknown ones dropped');
}
{
  const s = api.replayEvents([
    { id: 1, event: 'set_colour', item_key: 'R1', data: { colour: 'blue' } },
    { id: 2, event: 'set_colour', item_key: 'R1', data: { colours: { blue: 8, green: 2 } } },
    { id: 3, event: 'set_colour', item_key: 'R2', data: { colours: { blue: 3, nope: 4, red: 0 } } },
    { id: 4, event: 'set_colour', item_key: 'R3', data: { colours: { blue: 3 } } },
    { id: 5, event: 'set_colour', item_key: 'R3', data: { colours: {} } }
  ]);
  eq(s.colour, { R1: { blue: 8, green: 2 }, R2: { blue: 3 } }, 'replay: split colours, latest wins, empty clears');
  const sp = (m, q) => api.colourSplit(m, q).map(x => x.key + x.n).join();
  eq(sp({ blue: null }, 10), 'blue10', 'colourSplit: old whole-line colour fills the line');
  eq(sp({ green: 2, blue: null }, 10), 'green2,blue8', 'colourSplit: whole-line colour fills what the others leave');
  eq(sp({ blue: 8, green: 5 }, 10), 'green5,blue5', 'colourSplit: never more than the line (palette order)');
  eq(api.colourAll({}, 10, 'blue'), { blue: 10 }, 'Add all colours the whole line');
  eq(api.colourAll({ blue: 10 }, 10, 'blue'), {}, 'Add all again undoes');
  eq(api.colourAll({ blue: 6 }, 10, 'green'), { blue: 6, green: 4 }, 'Add all fills only the uncoloured pieces');
  eq(api.colourAll({ blue: 10 }, 10, 'green'), { green: 10 }, 'Add all on a fully coloured line moves it all');
  eq(api.colourAddOne({}, 10, 'blue'), { blue: 1 }, '+1 colours an uncoloured piece');
  let m = api.colourAll({}, 10, 'blue');
  m = api.colourAddOne(m, 10, 'green'); m = api.colourAddOne(m, 10, 'green');
  eq(m, { green: 2, blue: 8 }, '+1 on a fully blue line splits pieces off to green');
  eq(api.colourAddOne({ blue: 10 }, 10, 'blue'), { blue: 10 }, '+1 of the same colour on a full line does nothing');
  const bg = api.colourBackground(api.colourSplit({ blue: 8, green: 2 }, 10));
  check(bg.includes('#dcf5df 0%, #dcf5df 50%, #dce9fb 50%, #dce9fb 100%') && bg.includes('110deg'), 'two colours shade half and half');
  const bg4 = api.colourBackground(api.colourSplit({ green: 1, blue: 1, yellow: 1, red: 1 }, 4));
  check(bg4.includes('25%, ') && bg4.includes('75%, '), 'four colours shade in quarters');
}
{
  const now = Date.parse('2026-12-07T10:00:00Z');
  const open = api.openSessionsFrom([
    { work_order_id: 'W-1', event: 'session_start', data: { session_start: '2026-12-07T08:00:00Z' } },
    { work_order_id: 'W-2', event: 'session_start', data: { session_start: '2026-12-07T07:00:00Z' } },
    { work_order_id: 'W-2', event: 'session_end', data: { session_start: '2026-12-07T07:00:00Z' } },
    { work_order_id: 'W-3', event: 'session_start', data: { session_start: '2026-12-06T07:00:00Z' } }
  ], now);
  eq(Object.keys(open), ['W-1'], 'open sessions: ended and stale ones excluded');
}
{
  const cfg = { widthMm: 102, heightMm: 48, dpi: 203 };
  eq(api.labelDots(cfg).w, 815, 'label width dots at 203 dpi');
  eq(api.labelDots(cfg).h, 384, 'label height dots at 203 dpi');
  const z = api.pieceLabelZpl({ mark: 'R10^05', jobNo: '24438', zone: 'Zone V', workOrderId: 'W-14608', profile: 'C250 x 1.9', length: 618, finish: 'GAL', comment: 'Cut on site', n: 3, of: 21 }, cfg);
  check(z.startsWith('^XA') && z.endsWith('^XZ'), 'piece ZPL wrapped in ^XA..^XZ');
  check(z.includes('^PW815') && z.includes('^LL384'), 'piece ZPL sets label size');
  check(z.includes('^FDR10 05^FS'), 'ZPL control character ^ stripped from text');
  check(z.includes('3/21'), 'piece ZPL shows n/of');
  check(z.includes('CUT ON SITE'), 'piece ZPL shows the comment');
  check(z.includes('C250 x 1.9  |  618 mm  |  GAL'), 'piece ZPL bottom line');
  const big = api.fitFont('R1', 783, 220), long = api.fitFont('SR1000-LONGMARK', 783, 220);
  check(big > long && long >= 20, 'mark font shrinks for long marks');
  const contents = Array.from({ length: 40 }, (_, i) => ({ key: 'R' + i, mark: 'R' + (100 + i), qty: 2 }));
  const lay = api.packLabelPages(contents, cfg);
  check(lay.pages.length > 1, 'big pack spills onto more than one label');
  eq(lay.pages.flat().length, 40, 'every pack entry on some label');
  const pz = api.packLabelZpl({ number: 7, contents, kg: 512.4 }, { jobNo: '24438', zone: 'Zone V', workOrderId: 'W-14608', permalink: 'https://app.smartsheet.com/sheets/x?rowId=1' }, cfg);
  eq((pz.match(/\^XA/g) || []).length, lay.pages.length, 'one ^XA per pack label');
  check(pz.includes('PACK 7  (1 of ' + lay.pages.length + ')'), 'pack label numbers its pages');
  check(pz.includes('^BQN,2,3^FDQA,https://app.smartsheet.com'), 'pack label QR has the row link');
  check(pz.includes('approx 512 kg'), 'pack label weight');
  const z300 = api.pieceLabelZpl({ mark: 'R1', profile: 'C250', length: 1 }, { widthMm: 102, heightMm: 48, dpi: 300 });
  check(z300.includes('^PW1205'), '300 dpi scales the label');
}

console.log((failures ? 'FAILED ' + failures : 'OK') + ' (' + checks + ' checks)');
process.exit(failures ? 1 : 0);
