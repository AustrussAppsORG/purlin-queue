// Boots index.html in jsdom with Smartsheet (the Worker), Supabase, pdf.js
// and Web Bluetooth stubbed, and clicks through the operator's day:
// connect -> job list -> open job -> print a line -> build a pack -> finish.
// Asserts on wiring: what gets sent to Supabase and to the printer.
//
//   node test/ui.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
// External scripts (pdf.js from the CDN) are replaced by the stub below.
html = html.replace(/<script src="[^"]+"><\/script>/g, '');

let failures = 0, checks = 0;
function check(cond, msg){ checks++; if(!cond){ failures++; console.log('  FAIL ' + msg); } }
const tick = (ms) => new Promise(r => setTimeout(r, ms || 0));
async function settle(){ for(let i = 0; i < 8; i++) await tick(5); }

// A fixture's text items stand in for the PDF pdf.js would read.
const fixture = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', '25411-LGS-F1-721 Yard List - Purlins - Cassette.json'), 'utf8'));

const report = {
  totalRowCount: 3,
  columns: ['Primary', 'Complete', 'Project & Zone Number', 'Work Order Type', 'Scheduled Start Date', 'P_Purpose', 'P_Total Weight (kg)', 'P_Size #1', 'P_Meters #1 (m)', 'Created']
    .map((t, i) => ({ title: t, virtualId: 100 + i })),
  rows: [
    { id: 11, sheetId: 8417646009601924, cells: cells(['W-14551', 'Not Started', '25411 - The Ponds - F1', 'Purlins', null, 'Factory', 9656, '(RIH) EC250 x 1.90 BMT', 1500, '2026-12-10T01:00:00Z']) },
    { id: 12, sheetId: 8417646009601924, cells: cells(['W-14550', 'Complete', '25411 - The Ponds - F1', 'Purlins', null, 'Site', 655, '(RIH) EC250 x 1.90 BMT', 90, '2026-12-01T01:00:00Z']) },
    { id: 13, sheetId: 8417646009601924, cells: cells(['W-14400', 'Not Started', '99999 - Elsewhere - 1', 'Structural', null, '', 0, '', 0, '2026-12-11T01:00:00Z']) }
  ]
};
function cells(vals){ return vals.map((v, i) => ({ virtualColumnId: 100 + i, value: v })); }

const posted = [];   // Supabase inserts
const requests = []; // every fetch URL
let supabaseDown = false;

const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  url: 'https://austrussappsorg.github.io/purlin-queue/',
  beforeParse(window){
    window.localStorage.setItem('pq_worker_url', 'https://proxy.example.workers.dev');
    window.localStorage.setItem('pq_app_key', 'k');
    window.localStorage.setItem('pq_jobs_seen', '2026-12-05T00:00:00Z');
    window.open = (u) => { window.__opened = u; };
    window.TextEncoder = TextEncoder; // Chrome has it; jsdom's window doesn't
    window.print = () => { window.__printed = (window.__printed || 0) + 1; };
    window.pdfjsLib = {
      GlobalWorkerOptions: {},
      getDocument(){ return { promise: Promise.resolve({
        numPages: fixture.pages.length,
        getPage: async (n) => ({
          getTextContent: async () => ({ items: fixture.pages[n - 1].map(i => ({ str: i.str, transform: [i.h, 0, 0, i.h, i.x, i.y] })) }),
          // For the yard list viewer: an A4 landscape page, y flipped like pdf.js.
          getViewport: ({ scale }) => ({ width: 842 * scale, height: 595 * scale, convertToViewportPoint: (x, y) => [x * scale, (595 - y) * scale] })
        })
      }) }; }
    };
    // jsdom has no canvas: the viewer skips drawing when getContext gives null.
    window.HTMLCanvasElement.prototype.getContext = () => null;
    // Web Bluetooth: a fake Zebra that records what it's sent.
    window.__zebra = [];
    const char = { writeValueWithResponse: async (bytes) => { window.__zebra.push(Buffer.from(bytes).toString('utf8')); } };
    const device = { name: 'XXZTJ21-ZT411', addEventListener(){}, gatt: { connected: false,
      connect: async function(){ this.connected = true; return { getPrimaryService: async () => ({ getCharacteristic: async () => char }) }; },
      disconnect(){ this.connected = false; } } };
    window.navigator.bluetooth = { requestDevice: async () => device, getDevices: async () => [] };
    window.fetch = async (url, opts) => {
      url = String(url);
      requests.push(url);
      const json = (b, status) => ({ ok: (status || 200) < 300, status: status || 200, json: async () => b, text: async () => JSON.stringify(b), arrayBuffer: async () => new ArrayBuffer(8) });
      if(url.includes('/api/reports/5497554792828804')) return json(report);
      if(url.includes('/attachments')) return json({ data: [
        { id: 1, name: 'Cover Page_W-14551_301126 1200 PM.pdf', attachmentType: 'FILE' },
        { id: 2, name: 'Pack Label_W-14551.pdf', attachmentType: 'FILE' },
        { id: 3, name: '25411-LGS-F1-721 (1) ZONE F1 - Yard List - Purlins - Cassette.pdf', attachmentType: 'FILE' }
      ] });
      if(url.includes('rowPermalink')) return json({ permalink: 'https://app.smartsheet.com/sheets/abc?rowId=11' });
      if(url.includes('/download?')) return json({});
      if(url.includes('/rest/v1/purlin_events')){
        if(supabaseDown) throw new Error('offline');
        if(opts && opts.method === 'POST'){ posted.push(...JSON.parse(opts.body)); return json(null, 201); }
        if(url.includes('work_order_id=eq.W-14551')) return json([
          { id: 1, event: 'set_done', item_key: 'R101', data: { done: 23 }, created_at: '2026-12-07T01:00:00Z' },
          { id: 2, event: 'session_start', data: { session_start: '2026-12-07T00:30:00Z' }, created_at: '2026-12-07T00:30:00Z' }
        ]);
        return json([{ work_order_id: 'W-14551', event: 'session_start', data: { session_start: new Date(Date.now() - 3600e3).toISOString() } }]);
      }
      return json({ error: 'unexpected ' + url }, 404);
    };
  }
});
const { window } = dom;
const $ = (s) => window.document.querySelector(s);
const $$ = (s) => [...window.document.querySelectorAll(s)];
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await settle();

console.log('Job list');
check($('#screen-jobs').classList.contains('active'), 'boots to the job list when configured');
const cards = $$('.job-card');
check(cards.length === 1, 'To do shows only open Purlins work orders (got ' + cards.length + ')');
check(cards[0] && cards[0].textContent.includes('W-14551') && cards[0].textContent.includes('Factory'), 'card shows work order and Factory');
check(cards[0] && cards[0].querySelector('.live-token'), 'In progress token from an open session in Supabase');
check(cards[0] && cards[0].textContent.includes('EC250 x 1.90'), 'card shows the size from P_Size');
check(!$('#jobProfiles button'), 'no profile buttons when the list has only one profile');
check($('#newJobsBanner').style.display !== 'none' && $('#newJobsBanner').textContent.includes('New job added') && $('#newJobsBanner').textContent.includes('W-14551'),
  'banner: a work order created since this tablet last looked (got "' + $('#newJobsBanner').textContent + '")');
check(cards[0] && cards[0].querySelector('.new-token') && cards[0].classList.contains('is-new'), 'NEW on the new job\'s card');
check($('#tabbar button[data-tab=jobs]').classList.contains('has-new'), 'dot on the Jobs tab');
click($('#newJobsBanner [data-a=seen]'));
check($('#newJobsBanner').style.display === 'none' && !$('.job-card .new-token') && window.localStorage.getItem('pq_jobs_seen') === '2026-12-10T01:00:00Z',
  'Got it: banner and NEW go, newest Created kept as seen (got ' + window.localStorage.getItem('pq_jobs_seen') + ')');
check(!$('#tabbar button[data-tab=jobs]').classList.contains('has-new'), 'and the tab dot goes');
click($('#jobListTabs button[data-list=completed]'));
check($$('.job-card').length === 1 && $('.job-card').textContent.includes('W-14550'), 'Completed list');
click($('#jobListTabs button[data-list=todo]'));

console.log('Open job');
click($('.job-card'));
await settle();
check(requests.some(u => u.includes('/download?sheetId=8417646009601924&attachmentId=3')), 'downloads the Yard List, not the cover page or pack label');
check($('#screen-items').classList.contains('active'), 'items screen shows');
check($('#totalCount').textContent === '179', 'total pieces from the yard list (got ' + $('#totalCount').textContent + ')');
check($('#doneCount').textContent === '23', 'done count replayed from Supabase (got ' + $('#doneCount').textContent + ')');
check($('#jobHeader').textContent.includes('W-14551'), 'header shows the work order');
check($$('#profileChips button').length === 5, 'profile chips: All + 4 profiles (got ' + $$('#profileChips button').length + ')');
check($$('.item-row .m').some(m => m.textContent === 'R101'), 'All is the default: the finished line R101 shows');
check($('#statusChips button.active').dataset.status === 'all', 'All chip is active by default');
click($('#statusChips button[data-status=todo]'));
check(!$$('.item-row .m').some(m => m.textContent === 'R101'), 'To do hides the finished line R101');

console.log('Count and print');
const rowOf = m => $$('.item-row').find(r => r.querySelector('.m').textContent === m);
const made = m => +rowOf(m).querySelector('.cnt b').textContent;
const want = m => +rowOf(m).querySelector('.pcnt b').textContent;
// Add all now lives in the Purlins cut number's sheet.
const addAll = m => { click(rowOf(m).querySelector('[data-c=set]')); click($('#modalSheet [data-p=all]')); };
click($('#statusChips button[data-status=all]'));
check(rowOf('R101').classList.contains('upto') && rowOf('R101').querySelector('.upto-tag'), 'Up to here: the line changed last (R101, from Supabase)');
check($('#owedSummary').textContent === '23 labels to print', 'labels still to print show by the progress bar (got ' + $('#owedSummary').textContent + ')');
check(want('R101') === 23 && !rowOf('R101').querySelector('[data-a=print]').disabled, 'made but never labelled: Print labels counter starts at 23');
check(rowOf('R101').querySelector('.counter.cut .cap').textContent === 'Purlins cut' && rowOf('R101').querySelector('.counter.prn .cap').textContent === 'Print labels', 'two counters: Purlins cut and Print labels');
click($('#btnWorkRecord'));
check(window.__opened === 'https://app.smartsheet.com/b/form/cc75583690834c919a50dcbd0c579bf2?Order%20ID=W-14551&Department=Purlins&Project=25411%20-%20The%20Ponds%20-%20F1',
  'Work record opens the form filled in for this work order (got ' + window.__opened + ')');
check(!rowOf('R102').querySelector('.specs').textContent.includes('GAL'), 'no GAL on the rows');
const before0 = posted.length;
click(rowOf('R102').querySelector('[data-c="+"]'));
await settle();
check(posted.length === before0 && made('R102') === 0, 'no colour picked: + does nothing (every piece made needs a colour)');
check($('#paintBar').classList.contains('nudge'), 'and the colour bar flashes to ask for one');
click($('#paintBar [data-c=blue]'));
click($('#paintBar [data-c=blue]'));
check($('#paintBar [data-c=blue]').classList.contains('active'), 'tapping the colour again keeps it picked');
for(let i = 0; i < 3; i++) click(rowOf('R102').querySelector('[data-c="+"]'));
await settle();
check(made('R102') === 3 && posted.some(e => e.event === 'set_done' && e.item_key === 'R102' && e.data.done === 3), '+ +  + : 3 made, saved to Supabase');
check(posted.filter(e => e.event === 'set_colour' && e.item_key === 'R102').pop().data.colours.blue === 3, 'made in blue');
check(rowOf('R102').classList.contains('upto') && !rowOf('R101').classList.contains('upto'), 'Up to here moves to R102');
check(want('R102') === 3, 'Print labels counter shows the 3 labels owed');
window.__zebra.length = 0;
click(rowOf('R102').querySelector('[data-a=print]'));
await settle();
const zpl = window.__zebra.join('');
check((zpl.match(/\^XA/g) || []).length === 3, '3 labels sent (got ' + (zpl.match(/\^XA/g) || []).length + ')');
check(zpl.includes('^FDR102^FS') && !/\d+\/20/.test(zpl), 'R102 labels, with no 1/20 count on them');
check(zpl.includes('^FR^FD25411 - THE PONDS - F1^FS') && zpl.includes('^FDW-14551^FS'), 'labels carry job number - job name - zone and the work order');
check(!/GAL/.test(zpl), 'no finish (GAL) on the labels');
check(posted.some(e => e.event === 'print' && e.item_key === 'R102' && e.data.from === 1 && e.data.to === 3), 'print logged as labels 1-3');
check(made('R102') === 3 && !posted.some(e => e.event === 'set_done' && e.item_key === 'R102' && e.data.done > 3), 'printing does not change how many are made');
check(rowOf('R102').querySelector('.lbld').textContent === 'Labels 1-3 printed', 'row says which labels are printed');
check($('#printerPill').classList.contains('on'), 'printer pill goes green once connected');
click(rowOf('R102').querySelector('[data-c="-"]'));
await settle();
check(made('R102') === 2 && window.eval('coloursOf(AppState.yard.items.find(i => i.key === "R102"))')[0].n === 2, '- takes one off (and off blue)');
check(want('R102') === 0 && rowOf('R102').querySelector('[data-a=print]').disabled, 'nothing owed once labels are printed: 0, Print off');
click(rowOf('R102').querySelector('.note-btn'));
click($('#modalSheet [data-a=reprint]'));
check($$('#modalSheet [data-n]').length === 3, 'reprint sheet offers labels 1-3');
click($('#modalSheet [data-n="2"]'));
window.__zebra.length = 0;
click($('#modalSheet [data-a=go]'));
await settle();
check((window.__zebra.join('').match(/\^XA/g) || []).length === 1 && posted.filter(e => e.event === 'print' && e.item_key === 'R102').pop().data.from === 2, 'reprints just label 2');
click(rowOf('R102').querySelector('[data-c="+"]'));
click(rowOf('R102').querySelector('[data-c="+"]'));
check(want('R102') === 1, 'back to 3 made needs no label, the 4th owes one');
// Print labels counter: + / − and Print prints the number shown.
click(rowOf('R102').querySelector('[data-l="+"]'));
click(rowOf('R102').querySelector('[data-l="+"]'));
click(rowOf('R102').querySelector('[data-l="-"]'));
check(want('R102') === 2, 'Print labels + + − : 2');
window.__zebra.length = 0;
click(rowOf('R102').querySelector('[data-a=print]'));
await settle();
check((window.__zebra.join('').match(/\^XA/g) || []).length === 2 && (p => p.data.from === 4 && p.data.to === 5)(posted.filter(e => e.event === 'print' && e.item_key === 'R102').pop()),
  'Print prints the 2 shown: labels 4 and 5 (one ahead of what is cut)');
check(want('R102') === 0 && made('R102') === 4, 'then the counter is back to 0; cut stays 4');
// Type the Print labels number.
click(rowOf('R102').querySelector('[data-l=set]'));
$('#modalSheet #qCount').value = '3';
click($('#modalSheet [data-a=set]'));
check(want('R102') === 3, 'typed 3 labels');
click(rowOf('R102').querySelector('[data-c="+"]'));
check(want('R102') === 0, 'cutting another puts it back to the labels owed (none: 5 printed)');
// Type the Purlins cut number.
click(rowOf('R102').querySelector('[data-c=set]'));
check($('#modalSheet #qCount').value === '5', 'cut sheet starts on 5');
$('#modalSheet #qCount').value = '8';
click($('#modalSheet [data-a=set]'));
await settle();
check(made('R102') === 8 && posted.filter(e => e.event === 'set_done' && e.item_key === 'R102').pop().data.done === 8, 'typed 8 cut, saved');
check(posted.filter(e => e.event === 'set_colour' && e.item_key === 'R102').pop().data.colours.blue === 8, 'the new ones in blue');
check(want('R102') === 3, 'labels 6-8 owed');
click(rowOf('R102').querySelector('[data-c=set]'));
$('#modalSheet #qCount').value = '4';
click($('#modalSheet [data-a=set]'));
await settle();
check(made('R102') === 4, 'typed down to 4');
await settle();
const before1 = posted.length;
click(rowOf('R103') || rowOf('R104') || rowOf('R115'));
await settle();
check(!$('#modalOverlay').classList.contains('show') && posted.length === before1, 'tapping the middle of a row does nothing');
check($('#btnPrintShown').textContent.includes('Print 23 labels'), 'footer: every label owed on the lines shown (got ' + $('#btnPrintShown').textContent + ')');
window.__zebra.length = 0;
click($('#btnPrintShown'));
click($('#modalSheet [data-a=yes]'));
await settle();
check((window.__zebra.join('').match(/\^XA/g) || []).length === 23 && $('#owedSummary').style.display === 'none', 'footer prints all 23 owed, then nothing is owed');
check($('#doneCount').textContent === '27', 'done count is the pieces made (got ' + $('#doneCount').textContent + ')');
// A line with every label printed: the counter reprints from label 1.
click(rowOf('R101').querySelector('[data-l="+"]'));
window.__zebra.length = 0;
click(rowOf('R101').querySelector('[data-a=print]'));
await settle();
check((window.__zebra.join('').match(/\^XA/g) || []).length === 1 && (p => p.data.from === 1 && p.data.to === 1)(posted.filter(e => e.event === 'print' && e.item_key === 'R101').pop()), 'all printed: + then Print reprints label 1');

console.log('Repeated mark');
const r121 = $$('.item-row').filter(r => r.querySelector('.m').textContent === 'R121');
check(r121.length === 2, 'both R121 lines listed');
click(r121[1].querySelector('[data-c="+"]'));
await settle();
check(posted.some(e => e.event === 'set_done' && e.item_key === 'R121 @7316' && e.data.done === 1), '+ saves under the length key');
click(r121[1].querySelector('[data-c="-"]'));

console.log('Colours');
addAll('R116');
addAll('R117');
await settle();
check(posted.some(e => e.event === 'set_colour' && e.item_key === 'R116' && e.data.colours.blue === 10), 'Add all: the rest made in blue');
check(posted.some(e => e.event === 'set_done' && e.item_key === 'R116' && e.data.done === 10), 'and marked made');
check(rowOf('R116').style.getPropertyValue('--shade').includes('#dce9fb'), 'coloured row is shaded');
check(want('R116') === 10, 'Add all owes the labels');
click($('#paintBar [data-c=erase]'));
click(rowOf('R117').querySelector('[data-p=clear]'));
await settle();
check(Object.keys(posted.filter(e => e.item_key === 'R117' && e.event === 'set_colour').pop().data.colours).length === 0, 'eraser Clear takes the colour off');
check(made('R117') === 6, 'the pieces stay made');
check(rowOf('R117').querySelector('[data-c="+"]').disabled, 'no + with the eraser');

console.log('Print in a colour');
click($('#paintBar [data-c=purple]'));
addAll('R122');
window.__zebra.length = 0;
click(rowOf('R122').querySelector('[data-a=print]'));
await settle();
check((window.__zebra.join('').match(/\^XA/g) || []).length === 12, 'Print prints the 12 made in purple');
const purple = posted.filter(e => e.item_key === 'R122' && e.event === 'set_colour').pop();
check(purple && purple.data.colours.purple === 12, 'made in purple');
for(let i = 0; i < 12; i++) click(rowOf('R122').querySelector('[data-c="-"]'));
await settle();
check(posted.filter(e => e.item_key === 'R122' && e.event === 'set_done').pop().data.done === 0, '- all the way takes the line back to none made');

console.log('Packs');
click($('#tabbar button[data-tab=packs]'));
await settle();
check($('#screen-packs').classList.contains('active'), 'packs screen (portrait: no matchMedia in jsdom)');
check($('#packsSummary').textContent === '0 / 179 pcs packed', 'packs summary (got ' + $('#packsSummary').textContent + ')');
click($('#btnNewPack'));
check($('#modalOverlay').classList.contains('show') && $('#modalSheet').classList.contains('pack-sheet'), 'New pack opens the pack sheet');
const avail = () => $$('#psList .pack-avail');
const availRow = m => avail().find(r => r.querySelector('.m').textContent === m);
check(avail().length === 2 && avail().every(r => ['R102', 'R116'].includes(r.querySelector('.m').textContent)), 'only one colour in use: pack sheet starts on it (R102 and R116 in blue)');
check($$('#psChips [data-cf]').map(b => b.dataset.cf).join() === 'all,blue,none', 'colour chips: All, blue, No colour');
click($('#psChips [data-a=addall]'));
check($('#psIn').textContent.includes('14 pcs'), 'Add all shown stages the blue lines (got ' + $('#psIn').textContent + ')');
click($('#psChips [data-cf=all]'));
check(avail().length > 1, 'All shows every unpacked line');
for(let i = 0; i < 9; i++) click(availRow('R116').querySelector('[data-a="-"]'));
click(availRow('R102').querySelector('[data-a=all]'));
click(availRow('R118').querySelector('[data-a="+"]'));
check($('#psIn').textContent.includes('22 pcs'), 'in this pack: 22 pcs (got ' + $('#psIn').textContent + ')');
window.__zebra.length = 0;
click($('#modalSheet [data-a=create]'));
await settle();
const pc = posted.find(e => e.event === 'pack_create');
check(pc && pc.data.number === 1 && pc.data.contents.length === 3, 'pack_create saved');
check(posted.some(e => e.event === 'set_done' && e.item_key === 'R118' && e.data.done === 1), 'packing a piece not yet made marks it done');
const pz = window.__zebra.join('');
check(pz.includes('PACK 1') && pz.includes('R102 x20') && pz.includes('R116 x1') && pz.includes('R118 x1'), 'pack label printed with contents');
check(pz.includes('^FDMA,https://app.smartsheet.com/sheets/abc?rowId=11^FS'), 'pack label QR is the row link');
check(pz.includes('^FR^FD25411 - THE PONDS - F1^FS') && pz.includes('^FR^FDW-14551^FS'), 'pack label carries job number - job name - zone and the work order');
check($$('.pack-card').length === 1 && $('.pack-card .cdot'), 'pack listed, with the colour dot');
check($('#packsSummary').textContent === '22 / 179 pcs packed', 'packs summary updates');
click($('#btnNewPack'));
check(!avail().some(r => r.querySelector('.m').textContent === 'R102'), 'fully packed R102 leaves the pack sheet');
click($('#modalSheet [data-a=cancel]'));

console.log('Split colours');
click($('#tabbar button[data-tab=items]'));
click($('#statusChips button[data-status=all]'));
click($('#paintBar [data-c=blue]'));
check(rowOf('R115').querySelector('[data-c="+"]') && rowOf('R115').querySelector('[data-l="+"]'), 'with a colour: + on the left, Print labels on the right');
addAll('R115');
click($('#paintBar [data-c=green]'));
click(rowOf('R115').querySelector('[data-c="+"]'));
click(rowOf('R115').querySelector('[data-c="+"]'));
await settle();
const lastCol = posted.filter(e => e.item_key === 'R115' && e.event === 'set_colour').pop();
check(lastCol && lastCol.data.colours.blue === 10 && lastCol.data.colours.green === 2, 'Add all blue then +1 +1 green splits 10 blue / 2 green (got ' + JSON.stringify(lastCol && lastCol.data) + ')');
const shade = rowOf('R115').style.getPropertyValue('--shade');
check(shade.includes('#dcf5df 0%, #dcf5df 50%, #dce9fb 50%, #dce9fb 100%'), 'split row shaded half and half');
const note = rowOf('R115').querySelector('.cnote');
check(note && note.textContent.includes('2/12 green') && note.textContent.includes('10/12 blue'), 'note shows 2/12 green and 10/12 blue (got ' + (note && note.textContent) + ')');
click($('#tabbar button[data-tab=packs]'));
click($('#btnNewPack'));
click($('#psChips [data-cf=green]'));
check(avail().length === 1 && availRow('R115'), 'green filter shows the split line');
click(availRow('R115').querySelector('[data-a=all]'));
check($('#psIn').textContent.includes('2 pcs'), 'All under green adds just the 2 green pieces (got ' + $('#psIn').textContent + ')');
click($('#modalSheet [data-a=create]'));
await settle();
const pc2 = posted.filter(e => e.event === 'pack_create').pop();
check(pc2 && pc2.data.contents.length === 1 && pc2.data.contents[0].qty === 2 && pc2.data.contents[0].colour === 'green', 'pack saved with 2 x R115 as green');
const card = $$('.pack-card').find(c => c.textContent.includes('Pack 2'));
check(card && card.textContent.includes('R115 ×2 of 12'), 'pack shows R115 x2 of 12 (got ' + (card && card.querySelector('.c').textContent) + ')');
click($('#btnNewPack'));
click($('#psChips [data-cf=blue]'));
click(availRow('R115').querySelector('[data-a=all]'));
check($('#psIn').textContent.includes('10 pcs'), 'then blue adds the other 10 (got ' + $('#psIn').textContent + ')');
click($('#modalSheet [data-a=cancel]'));

console.log('Yard list viewer');
click($('#tabbar button[data-tab=items]'));
click($('#btnViewPdf'));
await settle();
check($('#pdfViewer').classList.contains('show'), 'Yard list button opens the viewer');
check($('#pvName').textContent.includes('Yard List'), 'viewer shows the file name (got ' + $('#pvName').textContent + ')');
check($$('#pvPages .pv-page').length === 1 && !$('.pv-hl'), 'one page per PDF page, nothing boxed');
click($('#pvIn'));
await settle();
check($('#pvZoom').textContent === '125%', 'zoom in');
click($('#pvClose'));
check(!$('#pdfViewer').classList.contains('show'), 'Close');
click(rowOf('R117').querySelector('.note-btn'));
click($('#modalSheet [data-a=pdf]'));
await settle();
const hl = $('.pv-hl');
check($('#pdfViewer').classList.contains('show') && hl, 'Show in yard list boxes the line');
const r117Item = window.eval('AppState.yard.items.find(i => i.key === "R117")');
const hlTop = parseFloat(hl.style.top), hlBottom = hlTop + parseFloat(hl.style.height);
const scale = parseFloat($('.pv-page').style.width) / 842;
const baseline = (595 - r117Item.y) * scale;
check(hlTop < baseline && baseline < hlBottom, 'box sits on the line (top ' + hlTop + ', baseline ' + baseline + ', bottom ' + hlBottom + ')');
check($('#pvSub').textContent.includes('R117'), 'viewer says which line is boxed');
window.dispatchEvent(new window.PopStateEvent('popstate'));
check(!$('#pdfViewer').classList.contains('show') && $('#screen-items').classList.contains('active'), 'Android back closes the viewer first');

console.log('Back button');
click($('#tabbar button[data-tab=items]'));
click($('#btnSettings'));
check($('#screen-settings').classList.contains('active'), 'settings open');
click($('#btnBack'));
check($('#screen-items').classList.contains('active'), 'Back from Settings returns to Items, not Jobs');
click($('#tabbar button[data-tab=packs]'));
click($('#btnBack'));
check($('#screen-items').classList.contains('active'), 'Back from Packs goes to Items');
click($('#btnBack'));
check($('#screen-jobs').classList.contains('active'), 'Back from Items goes to Jobs');
click($('#tabbar button[data-tab=items]'));
click($('.item-row .note-btn'));
window.dispatchEvent(new window.PopStateEvent('popstate'));
check(!$('#modalOverlay').classList.contains('show') && $('#screen-items').classList.contains('active'), 'Android back closes an open sheet first');
window.dispatchEvent(new window.PopStateEvent('popstate'));
check($('#screen-jobs').classList.contains('active'), 'Android back steps back like the arrow');

console.log('Sessions');
click($('#tabbar button[data-tab=items]'));
click($('#btnStartJob'));
await settle();
check(posted.some(e => e.event === 'session_start'), 'session_start saved');
check($('#btnFinishJob').style.display === 'block', 'Finish session shows');
click($('#paintBar [data-c=blue]'));
addAll('R122');
click($('#btnFinishJob'));
click($('#modalSheet [data-a=yes]'));
await settle();
const se = posted.find(e => e.event === 'session_end');
check(se && se.data.pieces === 12 && Math.abs(se.data.metres - 87.8) < 0.2, 'session_end counts pieces and metres since Start Job (got ' + JSON.stringify(se && se.data) + ')');

console.log('Notes and job times');
const r118 = () => $$('.item-row').find(r => r.querySelector('.m').textContent === 'R118');
check(!/cut on site/i.test(r118().textContent), 'yard list comment Cut on site not shown on the row');
click(r118().querySelector('.note-btn'));
$('#modalSheet #qNote').value = 'Two came off bent, recut them tomorrow morning before the truck';
click($('#modalSheet [data-a=save]'));
await settle();
check(posted.some(e => e.event === 'set_note' && e.item_key === 'R118' && /^Two came off bent/.test(e.data.text)), 'item note saved');
const un = r118().querySelector('.unote');
check(un && un.textContent.includes('Two came off bent') && un.textContent.endsWith('\u2026'), 'row shows the note, cut short (got "' + (un && un.textContent) + '")');
click(r118().querySelector('.note-btn'));
check($('#modalSheet #qNote').value.startsWith('Two came off bent'), 'note is there next time it opens');
const nBefore = posted.filter(e => e.event === 'set_note').length;
click($('#modalSheet [data-a=save]'));
check(posted.filter(e => e.event === 'set_note').length === nBefore, 'an unchanged note is not saved again');
check(r118().classList.contains('has-note') && r118().querySelector('.note-btn.has'), 'a row with a note is marked (yellow note button and edge)');
const r119row = () => $$('.item-row').find(r => r.querySelector('.m').textContent === 'R119');
check(r119row().querySelector('.note-btn') && !r119row().querySelector('.note-btn.has'), 'rows without a note have a plain note button');
click(r119row().querySelector('.note-btn'));
check($('#modalSheet #qNote') && !$('#modalSheet #sDone'), 'the note button opens just the note, not the whole item sheet');
$('#modalSheet #qNote').value = 'Check length before cutting';
click($('#modalSheet [data-a=save]'));
await settle();
check(posted.some(e => e.event === 'set_note' && e.item_key === 'R119' && e.data.text === 'Check length before cutting'), 'quick note saved');
check(r119row().classList.contains('has-note'), 'and the row is marked straight away');
click(r119row().querySelector('.note-btn'));
click($('#modalSheet [data-a=clear]'));
await settle();
check(posted.filter(e => e.event === 'set_note' && e.item_key === 'R119').pop().data.text === '' && !r119row().classList.contains('has-note'), 'Delete note clears it and the mark');
click($('#paintBar [data-c=green]'));
click(r119row().querySelector('.note-btn'));
check($('#modalSheet #qNote'), 'the note button works with a colour picked too');
click($('#modalSheet [data-a=close]'));
check($('#jobNoteLine').style.display === 'none', 'no job note line until there is something to show');
click($('#btnJobNotes'));
$('#modalSheet #jNote').value = 'Coil change after R121';
$('#modalSheet [data-t=running][data-u=h]').value = '2';
$('#modalSheet [data-t=running][data-u=m]').value = '15';
$('#modalSheet [data-t=down][data-u=m]').value = '40';
click($('#modalSheet [data-a=save]'));
await settle();
check(posted.some(e => e.event === 'set_note' && !e.item_key && e.data.text === 'Coil change after R121'), 'job note saved');
const tm = posted.filter(e => e.event === 'set_times').pop();
check(tm && tm.data.running === 135 && tm.data.changing === 0 && tm.data.down === 40, 'job times saved in minutes (got ' + JSON.stringify(tm && tm.data) + ')');
check($('#jobNoteLine').style.display !== 'none' && $('#jobNoteLine').textContent.includes('Coil change') && $('#jobNoteLine').textContent.includes('Running 2h 15m') && $('#jobNoteLine').textContent.includes('Machine down 40m'),
  'job note and times show under the progress bar (got "' + $('#jobNoteLine').textContent + '")');

console.log('Offline');
supabaseDown = true;
const before = posted.length;
const r117 = $$('.item-row').find(r => r.querySelector('.m').textContent === 'R117');
click(r117.querySelector('[data-c="-"]'));
await settle();
check($('#outboxPill').style.display !== 'none', 'Not saved pill shows when Supabase is unreachable');
check(JSON.parse(window.localStorage.getItem('pq_outbox')).length === 1, 'event kept in the outbox');
supabaseDown = false;
click($('#outboxPill'));
await settle();
check(posted.length === before + 1 && posted[posted.length - 1].item_key === 'R117', 'outbox sent once back online');
check($('#outboxPill').style.display === 'none', 'pill clears');

console.log('Print dialog fallback');
window.localStorage.setItem('pq_print_method', 'dialog');
const r119 = $$('.item-row').find(r => r.querySelector('.m').textContent === 'R119');
click(r119.querySelector('[data-c="+"]'));
click($$('.item-row').find(r => r.querySelector('.m').textContent === 'R119').querySelector('[data-a=print]'));
await settle();
check(window.__printed === 1, 'window.print used when the method is the print dialog');
check(window.document.getElementById('labelPageStyle').textContent.includes('size:102mm 48mm'), '@page sized to the label');

console.log((failures ? 'FAILED ' + failures : 'OK') + ' (' + checks + ' checks)');
process.exit(failures ? 1 : 0);
