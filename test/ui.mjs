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
  columns: ['Primary', 'Complete', 'Project & Zone Number', 'Work Order Type', 'Scheduled Start Date', 'P_Purpose', 'P_Total Weight (kg)', 'P_Size #1', 'P_Meters #1 (m)']
    .map((t, i) => ({ title: t, virtualId: 100 + i })),
  rows: [
    { id: 11, sheetId: 8417646009601924, cells: cells(['W-14551', 'Not Started', '25411 - The Ponds - F1', 'Purlins', null, 'Factory', 9656, '(RIH) EC250 x 1.90 BMT', 1500]) },
    { id: 12, sheetId: 8417646009601924, cells: cells(['W-14550', 'Complete', '25411 - The Ponds - F1', 'Purlins', null, 'Site', 655, '(RIH) EC250 x 1.90 BMT', 90]) },
    { id: 13, sheetId: 8417646009601924, cells: cells(['W-14400', 'Not Started', '99999 - Elsewhere - 1', 'Structural', null, '', 0, '', 0]) }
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
check(cards[0] && cards[0].querySelector('.gauge-token') && cards[0].querySelector('.gauge-token').textContent === '1.9', 'card shows its gauge');
check(!$('.job-group'), 'schedule order has no gauge headings');
click($('#jobSort button[data-sort=thin]'));
check($('.job-group') && $('.job-group').textContent.includes('1.9 only') && $$('.job-card').length === 1, 'Thin gauge first groups jobs under a gauge heading');
click($('#jobSort button[data-sort=schedule]'));
check(!$('.job-group') && $$('.job-card').length === 1, 'back to schedule order');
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

console.log('Print a line');
const r102 = $$('.item-row').find(r => r.querySelector('.m').textContent === 'R102');
click(r102.querySelector('.print-btn'));
await settle();
const zpl = window.__zebra.join('');
check((zpl.match(/\^XA/g) || []).length === 20, '20 piece labels sent to the printer for R102 x20 (got ' + (zpl.match(/\^XA/g) || []).length + ')');
check(zpl.includes('^FDR102^FS') && zpl.includes('1/20') && zpl.includes('20/20'), 'labels carry the mark and n/of');
check(zpl.includes('^FR^FD25411 - THE PONDS - F1^FS') && zpl.includes('^FDW-14551^FS'), 'labels carry job number - job name - zone and the work order');
check(!/GAL/.test(zpl), 'no finish (GAL) on the labels');
check(posted.some(e => e.event === 'set_done' && e.item_key === 'R102' && e.data.done === 20 && e.work_order_id === 'W-14551'), 'R102 saved as done to Supabase');
check(posted.some(e => e.event === 'print' && e.item_key === 'R102' && e.data.labels === 20), 'print logged');
check($('#doneCount').textContent === '43', 'done count updates (got ' + $('#doneCount').textContent + ')');
check($('#printerPill').classList.contains('on'), 'printer pill goes green once connected');

console.log('Partial done in the item sheet');
const r115 = $$('.item-row').find(r => r.querySelector('.m').textContent === 'R115');
click(r115);
click($('#modalSheet [data-a="d+"]')); click($('#modalSheet [data-a="d+"]')); click($('#modalSheet [data-a="d+"]'));
click($('#modalSheet [data-a=save]'));
await settle();
check(posted.some(e => e.event === 'set_done' && e.item_key === 'R115' && e.data.done === 3), 'stepper sets 3 done');
check($$('.item-row.part').length === 1, 'part-done line shows as part done');

console.log('Repeated mark');
click($('#statusChips button[data-status=all]'));
const r121 = $$('.item-row').filter(r => r.querySelector('.m').textContent === 'R121');
check(r121.length === 2, 'both R121 lines listed');
click(r121[1].querySelector('.check'));
await settle();
check(posted.some(e => e.event === 'set_done' && e.item_key === 'R121 @7316' && e.data.done === 5), 'tick saves under the length key');

console.log('Colours');
const rowOf = m => $$('.item-row').find(r => r.querySelector('.m').textContent === m);
click($('#paintBar [data-c=blue]'));
check(window.document.body.classList.contains('paint-mode'), 'picking a colour turns on paint mode');
click(rowOf('R116'));
click(rowOf('R117'));
await settle();
check(!$('#modalOverlay').classList.contains('show'), 'tapping a row in paint mode does not open the item sheet');
check(posted.some(e => e.event === 'set_colour' && e.item_key === 'R116' && e.data.colours.blue === 10), 'colour saved to Supabase');
check(rowOf('R116').style.getPropertyValue('--shade').includes('#dce9fb'), 'coloured row is shaded');
click(rowOf('R117'));
await settle();
check(Object.keys(posted.filter(e => e.item_key === 'R117' && e.event === 'set_colour').pop().data.colours).length === 0, 'tapping again clears the colour');
check(!rowOf('R117').style.getPropertyValue('--shade').includes('#dce9fb'), 'colour comes off the row');
check($$('.item-row').length && rowOf('R117').querySelector('.doneof').textContent === '6/6', 'colour means done: tapping a row in blue made all 6, and they stay made when the colour comes off');
check(posted.some(e => e.event === 'set_done' && e.item_key === 'R116' && e.data.done === 10), 'tapping a row with a colour marks the rest done');
click($('#paintBar [data-c=done]'));
check(!window.document.body.classList.contains('paint-mode'), 'Done leaves paint mode');

console.log('Print in a colour');
click($('#paintBar [data-c=purple]'));
window.__zebra.length = 0;
click(rowOf('R122').querySelector('[data-p=print]'));
await settle();
check((window.__zebra.join('').match(/\^XA/g) || []).length === 12, 'Print with a colour picked prints the labels');
const purple = posted.filter(e => e.item_key === 'R122' && e.event === 'set_colour').pop();
check(purple && purple.data.colours.purple === 12 && posted.some(e => e.item_key === 'R122' && e.event === 'set_done' && e.data.done === 12), 'and makes those pieces in that colour');
click(rowOf('R122').querySelector('[data-p=all]'));
click($('#paintBar [data-c=done]'));
click(rowOf('R122').querySelector('.check'));
await settle();
check(posted.filter(e => e.item_key === 'R122' && e.event === 'set_done').pop().data.done === 0, 'tick clears the line again');

console.log('Packs');
click($('#tabbar button[data-tab=packs]'));
await settle();
check($('#screen-packs').classList.contains('active'), 'packs screen (portrait: no matchMedia in jsdom)');
check($('#packsSummary').textContent === '0 / 179 pcs packed', 'packs summary (got ' + $('#packsSummary').textContent + ')');
click($('#btnNewPack'));
check($('#modalOverlay').classList.contains('show') && $('#modalSheet').classList.contains('pack-sheet'), 'New pack opens the pack sheet');
const avail = () => $$('#psList .pack-avail');
const availRow = m => avail().find(r => r.querySelector('.m').textContent === m);
check(avail().length === 1 && avail()[0].querySelector('.m').textContent === 'R116', 'only one colour in use: pack sheet starts on it');
check($$('#psChips [data-cf]').map(b => b.dataset.cf).join() === 'all,blue,none', 'colour chips: All, blue, No colour');
click($('#psChips [data-a=addall]'));
check($('#psIn').textContent.includes('10 pcs'), 'Add all shown stages the blue line (got ' + $('#psIn').textContent + ')');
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
check(rowOf('R115').querySelector('.paint-one') && rowOf('R115').querySelector('.paint-all'), 'paint mode: +1 on the left, Add all on the right');
check(rowOf('R115').querySelector('.paint-all').textContent.includes('Print 9'), 'with a colour picked, Print makes the rest in that colour');
click(rowOf('R115'));
click($('#paintBar [data-c=green]'));
click(rowOf('R115').querySelector('.paint-one'));
click(rowOf('R115').querySelector('.paint-one'));
await settle();
const lastCol = posted.filter(e => e.item_key === 'R115' && e.event === 'set_colour').pop();
check(lastCol && lastCol.data.colours.blue === 10 && lastCol.data.colours.green === 2, 'Add all blue then +1 +1 green splits 10 blue / 2 green (got ' + JSON.stringify(lastCol && lastCol.data) + ')');
const shade = rowOf('R115').style.getPropertyValue('--shade');
check(shade.includes('#dcf5df 0%, #dcf5df 50%, #dce9fb 50%, #dce9fb 100%'), 'split row shaded half and half');
const note = rowOf('R115').querySelector('.cnote');
check(note && note.textContent.includes('2/12 green') && note.textContent.includes('10/12 blue'), 'note shows 2/12 green and 10/12 blue (got ' + (note && note.textContent) + ')');
click($('#paintBar [data-c=done]'));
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
click(rowOf('R117'));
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
click($('.item-row'));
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
const r122s = $$('.item-row').find(r => r.querySelector('.m').textContent === 'R122');
click(r122s.querySelector('.check'));
click($('#btnFinishJob'));
click($('#modalSheet [data-a=yes]'));
await settle();
const se = posted.find(e => e.event === 'session_end');
check(se && se.data.pieces === 12 && Math.abs(se.data.metres - 87.8) < 0.2, 'session_end counts pieces and metres since Start Job (got ' + JSON.stringify(se && se.data) + ')');

console.log('Notes and job times');
const r118 = () => $$('.item-row').find(r => r.querySelector('.m').textContent === 'R118');
click(r118());
$('#modalSheet #sNote').value = 'Two came off bent, recut them tomorrow morning before the truck';
click($('#modalSheet [data-a=close]'));
await settle();
check(posted.some(e => e.event === 'set_note' && e.item_key === 'R118' && /^Two came off bent/.test(e.data.text)), 'item note saved, even when the sheet is closed');
const un = r118().querySelector('.unote');
check(un && un.textContent.includes('Two came off bent') && un.textContent.endsWith('\u2026'), 'row shows the note, cut short (got "' + (un && un.textContent) + '")');
click(r118());
check($('#modalSheet #sNote').value.startsWith('Two came off bent'), 'note is there next time the sheet opens');
const nBefore = posted.filter(e => e.event === 'set_note').length;
click($('#modalSheet [data-a=close]'));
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
click($('#paintBar [data-c=done]'));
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
click(r117.querySelector('.check'));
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
click(r119);
click($('#modalSheet [data-a=print]'));
await settle();
check(window.__printed === 1, 'window.print used when the method is the print dialog');
check(window.document.getElementById('labelPageStyle').textContent.includes('size:102mm 48mm'), '@page sized to the label');

console.log((failures ? 'FAILED ' + failures : 'OK') + ' (' + checks + ' checks)');
process.exit(failures ? 1 : 0);
