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
  replayEvents, piecesRemoveOne, labelsOwed, shownComment, profileName, jobProfiles, profileCounts, shortNote, minutesText, sessionsMinutes, timesFrom, openSessionsFrom, packedQty, nextPackNumber, pieceLabelZpl, packLabelZpl, packLabelPages, testLabelZpl,
  zplText, labelDots, fitFont, getPageItems, pieceLabelLayout, packLabelLayouts, layoutHtml, fitHeadLine, colourSplit, colourAddOne, colourAll, colourBackground, piecesSplit, piecesAddOne, piecesAddAll, piecesDoneTo, piecesSetTo, labelStart, labelRunMax, labelRun, workRecordUrl, newJobsSince, latestCreated };`)();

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
// Yard lists saved as portrait pages flagged "turn 90°" (25403 Huntlee,
// 25363 Calderwood, 26040 Wagga Wagga, ~44 of 116 on the schedule in Dec
// 2026): turn a fixture's text the way those PDFs store it, run it through
// getPageItems with pdf.js's real viewport, and it must read the same.
{
  const pdfjs = require(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.js'));
  const fx = JSON.parse(fs.readFileSync(path.join(fixturesDir, '25411-LGS-F1-721 Yard List - Purlins - Cassette.json'), 'utf8'));
  const W = 842, H = 595;                       // landscape page as shown
  // A blank portrait page; its real viewport, turned 90°, does the maths.
  const blank = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 ' + H + ' ' + W + ']>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF';
  const blankPage = await (await pdfjs.getDocument({ data: new TextEncoder().encode(blank), disableWorker: true, verbosity: 0 }).promise).getPage(1);
  const turnedVp = scale => blankPage.getViewport({ scale, rotation: 90 });
  const fakePage = items => ({
    getViewport: ({ scale }) => turnedVp(scale),
    // Stored the way those PDFs are: text running up a portrait page.
    getTextContent: async () => ({ items: items.map(it => {
      const [rx, ry] = turnedVp(1).convertToPdfPoint(it.x, H - it.y);
      return { str: it.str, transform: [0, it.h || 10, -(it.h || 10), 0, rx, ry] };
    }) })
  });
  const turned = [];
  for(const pg of fx.pages) turned.push(await api.getPageItems(fakePage(pg)));
  const a = api.parseYardList(fx.pages), b = api.parseYardList(turned);
  eq(b.items.map(i => i.mark + ' ' + i.qty + ' ' + i.length), a.items.map(i => i.mark + ' ' + i.qty + ' ' + i.length), 'a yard list saved as a turned page reads the same');
  check(b.items.length === fx.expect.items && b.totalQty === fx.expect.totalQty, 'turned page: item count and Total');
  check(Math.abs(turned[0][0].y - fx.pages[0][0].y) < 0.01 && Math.abs(turned[0][0].x - fx.pages[0][0].x) < 0.01, 'turned page: positions come back as shown, for the yard list viewer box');
  check(api.CONFIG.EXCLUDED_ATTACHMENT_RE.test('Weld Label_W-14609.pdf'), 'Weld Label PDFs are never offered as a yard list');
}

console.log('Units');
{
  // Made and labelled are separate (Dec 2026).
  eq(api.shownComment('Cut on site'), '', 'Cut on site is not shown');
  eq(api.shownComment(' CUT ON SITE '), '', 'Cut on site hidden in any case');
  eq(api.shownComment('Cut on site - for capping'), 'for capping', 'Cut on site taken out of a longer comment');
  eq(api.shownComment('For capping GI902'), 'For capping GI902', 'other comments kept');
  eq(api.shownComment(''), '', 'no comment');
  eq(api.labelsOwed(6, 4), 2, 'owed: made but not labelled');
  eq(api.labelsOwed(3, 5), 0, 'owed never goes below 0 (one taken off after printing)');
  eq(api.piecesRemoveOne({ blue: 8, green: 2 }, 10, 'green'), { colours: { green: 1, blue: 8 }, done: 9 }, '-1 in green comes off green');
  eq(api.piecesRemoveOne({ blue: 8 }, 10, 'green'), { colours: { blue: 8 }, done: 9 }, '-1 takes a plain one before a colour');
  eq(api.piecesRemoveOne({ blue: 8, green: 2 }, 10, null), { colours: { green: 2, blue: 7 }, done: 9 }, '-1 with no colour: from the colour with the most');
  eq(api.piecesRemoveOne({}, 0, 'blue'), { colours: {}, done: 0 }, '-1 at nothing made stays at 0');
  const st = api.replayEvents([
    { id: 1, event: 'set_done', item_key: 'R101', data: { done: 4 } },
    { id: 2, event: 'print', item_key: 'R101', data: { kind: 'piece', labels: 4, from: 1, to: 4 } },
    { id: 3, event: 'print', item_key: 'R101', data: { kind: 'piece', labels: 1, from: 2, to: 2 } },
    { id: 4, event: 'set_colour', item_key: 'R102', data: { colours: { blue: 3 } } },
    { id: 5, event: 'set_done', item_key: 'R102', data: { done: 3 } },
    { id: 6, event: 'set_colour', item_key: 'R102', data: { colours: { blue: 2 } } },
    { id: 7, event: 'print', item_key: null, data: { kind: 'pack', labels: 1, number: 1 } }
  ]);
  eq(st.labelled, { R101: 4 }, 'labelled = highest piece label printed; reprints and pack labels do not move it');
  eq(st.lastKey, 'R102', 'up to here = the line whose made count changed last');
  eq(st.lastColour, 'blue', 'last colour added to, for opening the job on it (taking one off does not change it)');
}
{
  const J = (id, ...sizes) => ({ id, sizes: sizes.map(size => ({ size })) });
  eq(api.profileName('(RIH) EC250 x 1.90 BMT'), 'EC250 x 1.9', 'profile name tidied');
  eq(api.profileName('251mm I.D. x 2.40 BMT'), '251mm I.D. x 2.4', 'siderail profile name');
  eq(api.jobProfiles(J(1, 'EC250 x 1.90 BMT', 'EC250 x 1.90 BMT', '251mm I.D. x 1.90 BMT')), ['EC250 x 1.9', '251mm I.D. x 1.9'], 'profiles once each');
  const jobs = [J('a', 'EC250 x 2.40 BMT'), J('b', 'EC250 x 1.90 BMT', '251mm I.D. x 1.90 BMT'), J('c'), J('d', 'EC250 x 1.90 BMT')];
  eq(api.profileCounts(jobs), [{ name: 'EC250 x 1.9', count: 2 }, { name: '251mm I.D. x 1.9', count: 1 }, { name: 'EC250 x 2.4', count: 1 }], 'profile buttons: most used first');
}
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
  // Colour means done.
  const ps = (m, d, q) => api.piecesSplit(m, d, q).map(x => x.key + x.n).join();
  eq(ps({ blue: 8 }, 5, 10), 'blue5,todo5', 'colours never more than the pieces made');
  eq(ps({ blue: 3 }, 5, 10), 'blue3,plain2,todo5', 'made with no colour show as plain');
  eq(ps({}, 0, 10), '', 'nothing made, no bands');
  eq(api.piecesAddOne({}, 0, 10, 'blue'), { colours: { blue: 1 }, done: 1 }, '+1 makes a piece in the colour');
  eq(api.piecesAddOne({ blue: 3 }, 5, 5, 'green'), { colours: { blue: 3, green: 1 }, done: 5 }, '+1 on a finished line takes a plain piece first');
  eq(api.piecesAddOne({ blue: 5 }, 5, 5, 'green'), { colours: { blue: 4, green: 1 }, done: 5 }, '+1 on a finished all-blue line splits one off');
  eq(api.piecesAddAll({}, 3, 12, 'blue'), { colours: { blue: 12 }, done: 12 }, 'Add all makes the rest, plain ones join the colour');
  eq(api.piecesAddAll({ green: 2 }, 2, 12, 'blue'), { colours: { green: 2, blue: 10 }, done: 12 }, 'Add all leaves other colours alone');
  eq(api.piecesAddAll({ blue: 12 }, 12, 12, 'blue'), { colours: {}, done: 12 }, 'Add all again takes the colour off, pieces stay made');
  eq(api.piecesAddAll({ green: 12 }, 12, 12, 'blue'), { colours: { blue: 12 }, done: 12 }, 'Add all on a line all in another colour moves it');
  eq(api.piecesDoneTo({ blue: 2 }, 2, 7, 'green'), { colours: { blue: 2, green: 5 }, done: 7 }, 'printing labels 3-7 in green');
  eq(api.piecesDoneTo({}, 2, 7, null), { colours: {}, done: 7 }, 'printing with no colour leaves them plain');
  eq(api.piecesSetTo({ blue: 3 }, 3, 10, 7, 'green'), { colours: { blue: 3, green: 4 }, done: 7 }, 'typed cut up: the new ones in the colour');
  eq(api.piecesSetTo({ blue: 3, green: 4 }, 7, 10, 2, 'green'), { colours: { blue: 2 }, done: 2 }, 'typed cut down: off the colour picked first, then the rest');
  eq(api.piecesSetTo({ blue: 3 }, 3, 10, 99, 'blue'), { colours: { blue: 10 }, done: 10 }, 'typed cut capped at the quantity');
  eq(api.labelRun(3, 10, 2), [4, 5], 'print labels carry on from the last printed');
  eq(api.labelRun(8, 10, 5), [9, 10, 1, 2, 3], 'past the quantity: round again from 1 (spares)');
  eq(api.labelRun(2, 6, 6), [3, 4, 5, 6, 1, 2], 'more than are left: Nick can print spares');
  eq(api.labelRun(0, 3, 999).length, 50, 'one Print sends at most 50');
  eq(api.labelRun(10, 10, 2), [1, 2], 'all printed: reprints from 1');
  eq(api.labelRun(0, 10, 0), [], 'nothing to print');
  eq(api.labelRunMax(3, 10), 50, 'print labels max is not the labels left');
  eq(api.workRecordUrl({ workOrderId: 'W-14609', zone: '24438 - Leppington - V1' }),
    'https://app.smartsheet.com/b/form/cc75583690834c919a50dcbd0c579bf2?Order%20ID=W-14609&Department=Purlins&Project=24438%20-%20Leppington%20-%20V1', 'work record form link');
  eq(api.workRecordUrl({ workOrderId: 'W-1', zone: 'x', workRecordUrl: 'https://example.com/f' }), 'https://example.com/f', 'Work Record URL column wins when there');
  const jobsN = [{ workOrderId: 'A', created: '2026-12-10T00:00:00Z' }, { workOrderId: 'B', created: '2026-12-12T00:00:00Z' }, { workOrderId: 'C', created: '2026-12-13T00:00:00Z', complete: 'Complete' }];
  eq(api.newJobsSince(jobsN, '').map(j => j.workOrderId), [], 'first look: nothing is new');
  eq(api.newJobsSince(jobsN, '2026-12-11T00:00:00Z').map(j => j.workOrderId), ['B'], 'new: created since last seen, not complete');
  eq(api.latestCreated(jobsN), '2026-12-13T00:00:00Z', 'newest Created');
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
  const piece = { mark: 'R10^05', jobNo: '24438', jobName: 'Leppington', zone: 'V1', workOrderId: 'W-14608', profile: 'C250 x 1.9', length: 618, comment: 'For capping', n: 3, of: 21 };
  const z = api.pieceLabelZpl(piece, cfg);
  check(z.startsWith('^XA') && z.endsWith('^XZ'), 'piece ZPL wrapped in ^XA..^XZ');
  check(z.includes('^PW815') && z.includes('^LL384'), 'piece ZPL sets label size');
  check(z.includes('^FDR10 05^FS'), 'ZPL control character ^ stripped from text');
  check(z.includes('^FD3/21^FS'), 'piece ZPL shows n/of');
  check(z.includes('^FDFOR CAPPING^FS'), 'piece ZPL shows the comment');
  const zc = api.pieceLabelZpl({ ...piece, comment: 'Cut on site' }, cfg);
  check(!/CUT ON SITE/.test(zc), 'piece ZPL leaves Cut on site off');
  check(z.includes('^FR^FD24438 - LEPPINGTON - V1^FS'), 'piece ZPL top line: job number - job name - zone, white on the bar');
  check(z.includes('^FR^FD3/21^FS'), 'piece count is on the bar too');
  check(/\^GFA,\d+,\d+,\d+,[0-9A-F]+\^FS/.test(z), 'piece label carries the logo bitmap');
  check(z.includes('^FDC250 x 1.9  618 mm^FS') && !/GAL/.test(z), 'piece ZPL bottom line, no finish');
  check(z.includes('^FDW-14608^FS'), 'piece ZPL shows the work order');
  // Layout rules: the black top bar (logo + white text) runs to the edge;
  // everything else is inside the 3 mm margin, its small text one size and
  // printed twice to make it bolder; no two text or QR boxes overlap.
  const checkLayout = (L, name) => {
    const m = Math.round(24 * L.s);
    const bars = L.items.filter(i => i.t === 'rect' || i.t === 'bits');
    const barH = Math.max(...bars.map(i => i.y + i.h));
    check(bars.length === 3 && bars.every(i => i.y === 0 && i.h === barH), name + ': black top bar with the logo');
    const inv = L.items.filter(i => i.inv);
    check(inv.length >= 1 && inv.every(i => i.y >= 0 && i.y + i.size <= barH && i.x + i.w <= L.w - m + 1), name + ': white text sits on the bar');
    const body = L.items.filter(i => (i.t === 'text' && !i.inv) || i.t === 'qr');
    const small = body.filter(i => i.t === 'text' && !i.big && !i.list);
    check(new Set(small.map(i => i.size)).size === 1 && small[0].size === Math.round(40 * L.s), name + ': small text one size (5 mm)');
    const inside = body.every(i => {
      const w = i.t === 'qr' ? i.mag * i.modules : i.w, h = i.t === 'qr' ? i.mag * i.modules : i.size;
      return i.x >= m && i.y >= barH && i.x + w <= L.w - m + 1 && i.y + h <= L.h - m + 1;
    });
    check(inside, name + ': everything under the bar and inside the 3 mm margin');
    const boxes = body.concat(inv).map(i => i.t === 'qr' ? [i.x, i.y, i.x + i.mag * i.modules, i.y + i.mag * i.modules] : [i.x, i.y, i.x + i.w, i.y + i.size]);
    const overlap = boxes.some((a, i) => boxes.some((b, j) => j > i && a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]));
    check(!overlap, name + ': nothing overlaps');
  };
  const pl = api.pieceLabelLayout(piece, cfg);
  checkLayout(pl, 'piece label');
  check(pl.items.find(i => i.big).size > 100, 'piece label: the mark is big (got ' + pl.items.find(i => i.big).size + ')');
  check(((z.match(/\^FDC250 x 1\.9  618 mm\^FS/g)) || []).length === 2, 'small text is printed twice to make it bolder');
  check(((z.match(/24438 - LEPPINGTON - V1/g)) || []).length === 1, 'white text on the bar printed once (a second reversed pass would cancel it)');
  // A long job name steps the top line down, then is cut short; job number and zone stay.
  const longName = api.pieceLabelLayout(Object.assign({}, piece, { jobName: 'The Ponds High School Upgrade Stage Two' }), cfg).items.find(i => i.inv && i.align === 'L');
  check(longName.size < 48 && longName.text.startsWith('24438 - THE PONDS') && longName.text.endsWith(' - V1') && longName.text.length * longName.size * 0.56 <= longName.w,
    'long job name fits the bar (got "' + longName.text + '" at ' + longName.size + ')');
  eq(api.fitHeadLine({ jobNo: '25411', zone: 'F1' }, 600, 40, 32).text, '25411 - F1', 'no job name: just number - zone');
  const big = api.fitFont('R1', 783, 220), long = api.fitFont('SR1000-LONGMARK', 783, 220);
  check(big > long && long >= 20, 'mark font shrinks for long marks');
  const job = { jobNo: '24438', jobName: 'Leppington', zone: 'V1', workOrderId: 'W-14608', permalink: 'https://app.smartsheet.com/sheets/x7Vq2PmXc5Wr9Gh3?rowId=4829103847261' };
  const contents = Array.from({ length: 40 }, (_, i) => ({ key: 'R' + i, mark: 'R' + (100 + i), qty: 2 }));
  const pack = { number: 7, contents, kg: 512.4 };
  const lays = api.packLabelLayouts(pack, job, cfg);
  eq(lays.length, 1, 'a big pack (40 lines) still prints ONE label');
  eq(lays[0].items.filter(i => /^R1\d\d x2$/.test(i.text || '')).length, 40, 'every pack line is on it');
  const listSize = lays[0].items.find(i => i.list).size;
  check(listSize < 40 && listSize >= 14, 'big pack: contents text shrinks to fit (got ' + listSize + ' dots)');
  const small5 = api.packLabelLayouts({ number: 2, contents: contents.slice(0, 5), kg: 100 }, job, cfg)[0];
  check(small5.items.filter(i => i.list).every(i => i.size === 40), 'small pack: contents stay full size (5 mm)');
  check(small5.items.find(i => i.big).size === 88, 'small pack: big PACK title');
  lays.forEach((L, i) => checkLayout(L, 'pack label ' + (i + 1)));
  const qr = lays[0].items.find(i => i.t === 'qr');
  const qrSize = qr.mag * qr.modules;
  check(qrSize >= 250, 'pack QR fills the space under the bar (got ' + qrSize + ' dots, ' + (qrSize / 8).toFixed(0) + ' mm)');
  check(lays[0].items.find(i => i.big && /^PACK 7/.test(i.text)).size >= 72, 'PACK n is big');
  const pz = api.packLabelZpl(pack, job, cfg);
  eq((pz.match(/\^XA/g) || []).length, lays.length, 'one ^XA per pack label');
  check(pz.includes('^FDPACK 7^FS'), 'pack label title');
  check(pz.includes('^BQN,2,' + qr.mag + '^FDMA,https://app.smartsheet.com/sheets/x7Vq2PmXc5Wr9Gh3?rowId=4829103847261^FS'), 'pack label QR has the row link');
  check(pz.includes('^FR^FD24438 - LEPPINGTON - V1^FS') && pz.includes('^FR^FDW-14608^FS'), 'pack label bar: job number - name - zone, and the work order');
  check(pz.includes('^FD80 PCS  512 KG^FS'), 'pack label pieces and weight');
  // The print-dialog QR (bundled qrcode-generator) must scan: decode it with jsQR.
  const qrcode = require('qrcode-generator');
  const jsQR = require('jsqr');
  const html = api.layoutHtml(lays[0], cfg, qrcode);
  check(html.includes('<svg class="hl-qr"'), 'print-dialog pack label draws the QR');
  const q = qrcode(0, 'M'); q.addData(job.permalink); q.make();
  const n = q.getModuleCount(), sc = 4, pad = 4, W = (n + 2 * pad) * sc;
  const px = new Uint8ClampedArray(W * W * 4).fill(255);
  for(let r = 0; r < n; r++) for(let c = 0; c < n; c++) if(q.isDark(r, c))
    for(let y = 0; y < sc; y++) for(let x = 0; x < sc; x++){ const o = (((r + pad) * sc + y) * W + (c + pad) * sc + x) * 4; px[o] = px[o + 1] = px[o + 2] = 0; }
  const dec = jsQR(px, W, W);
  eq(dec && dec.data, job.permalink, 'the QR decodes back to the row link');
  eq(n, qr.modules, 'ZPL QR size estimate matches the real QR (' + n + ' modules)');
  const z300 = api.pieceLabelZpl({ mark: 'R1', profile: 'C250', length: 1 }, { widthMm: 102, heightMm: 48, dpi: 300 });
  check(z300.includes('^PW1205'), '300 dpi scales the label');
}

{
  // Notes and job times
  const s = api.replayEvents([
    { id: 1, event: 'set_note', item_key: 'R116', data: { text: 'two short' } },
    { id: 2, event: 'set_note', item_key: null, data: { text: 'Coil change at 2pm' } },
    { id: 3, event: 'set_note', item_key: 'R118', data: { text: 'bent' } },
    { id: 4, event: 'set_note', item_key: 'R118', data: { text: '' } },
    { id: 5, event: 'set_times', item_key: null, data: { running: 135, changing: 30, down: -5 } },
    { id: 6, event: 'set_note', item_key: 'R116', data: { text: '  two short, recut  ' } }
  ]);
  eq(s.notes, { R116: 'two short, recut' }, 'item notes: latest wins, empty clears');
  eq(s.jobNote, 'Coil change at 2pm', 'job note (no item key)');
  eq(s.times, { running: 135, changing: 30, down: 0 }, 'job times in minutes, nonsense becomes 0');
  eq(api.replayEvents([]).times, { running: 0, changing: 0, down: 0 }, 'no times yet: all 0');
  eq(api.minutesText(135), '2h 15m', 'minutes shown as h m');
  eq(api.minutesText(45), '45m', 'under an hour: just minutes');
  eq(api.shortNote('short'), 'short', 'short note stays');
  const long = api.shortNote('Two of these came off bent, recut them tomorrow morning before the truck');
  check(long.length <= 40 && long.length > 30 && long.endsWith('\u2026'), 'long note cut to 40 characters on the row (got "' + long + '")');
  eq(Math.round(api.sessionsMinutes([{ session_start: '2026-12-09T07:00:00Z', session_end: '2026-12-09T09:30:00Z' }, { session_start: '2026-12-09T10:00:00Z', session_end: '2026-12-09T10:20:00Z' }])), 170, 'finished sessions add up');
}

console.log((failures ? 'FAILED ' + failures : 'OK') + ' (' + checks + ' checks)');
process.exit(failures ? 1 : 0);
