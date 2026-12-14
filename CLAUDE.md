# Purlin Queue (Austruss purlin roll former)

Single-file HTML tablet app for the purlin roll former operator. It runs on a
Samsung tablet in Chrome, installed via Add to Home Screen, and prints labels
on a Zebra ZT41142 (203 dpi) over Bluetooth Low Energy. No build step, no
framework, no bundler: the app is `index.html` with its CSS and JS inline,
served as-is by GitHub Pages from `main` (root folder) at
**https://austrussappsorg.github.io/purlin-queue/**. **`index.html` on `main`
is the only source of truth.**

The operator picks a work order from the Smartsheet schedule, the app reads
that work order's yard list PDF, and the operator taps + on a line's Purlins
cut counter as each purlin comes off the machine, then prints labels from the
line's Print labels counter (one or a few at a time). Cut and labelled are
counted separately. Pieces are then grouped into
packs, and each pack gets its own label with a QR code back to the Smartsheet
row.

Users are production staff, not developers. Explain changes in plain steps and
ask before big decisions. Never use em dashes in anything you write for the
user; use commas or hyphens.

The old localStorage-only version (`purlin-queue (5).html`,
`purlin-operator.html`, `purlin-jobs-database.html`) was deleted in Dec 2026
once the bay was happy with the new app. It's still in the git history.

## Sibling apps

`AustrussAppsORG/frame-ticker` (LGS bay) and `AustrussAppsORG/Structural-Checklist`
(structural bay) share the design system and the Smartsheet proxy. The
Cloudflare Worker (`smartsheet-proxy-worker.js`) lives in Structural-Checklist.
Read their `CLAUDE.md` files: their hard-won constraints apply here too. These
are separate files on purpose, never merge them.

## Hard-won constraints

- **Smartsheet sends no CORS headers.** Everything goes through the Worker
  (`/api/*` passthrough, `/download`), guarded by an `X-App-Key` header. The
  Worker URL and APP_KEY are typed in once on each tablet (Settings, Change
  connection) and kept in localStorage.
- **Supabase does send CORS headers**, so events go direct from the browser.
- **Read cell `value`, not `displayValue`. Match columns by title, never by
  ID.** Report cells use `virtualColumnId`, not `columnId`.
- **localStorage is never the source of truth.** It holds connection details,
  printer settings, the offline outbox (`pq_outbox`) and the new-jobs marker
  (`pq_jobs_seen`) only. All keys start
  with `pq_`.

## Smartsheet specifics

- Job list: the `Purlin - Work Orders` report, ID `5497554792828804`, over the
  Work Order sheet `8417646009601924`. To do / Completed is split on the
  Complete column. Order: Scheduled Start Date first where it's filled in
  (mostly blank as of Dec 2026), then the report's own row order.
- **Profile buttons** on the Jobs screen (the bay asked, Dec 2026, instead of
  a thin/thick gauge sort): All, then one button per profile + gauge on the
  list ("EC250 x 1.9", "251mm I.D. x 1.9"...) with its job count, most used
  first. Tapping one shows only jobs using it and turns that size chip orange
  on each card (`profileName`, `jobProfiles`, `profileCounts`; DOM-free,
  tested). Hidden when the list has only one profile; not saved.
- **New jobs** (the bay asked, Dec 2026): the report's `Created` column.
  Work orders created after `pq_jobs_seen` (per tablet) get a banner on the
  Jobs screen, NEW on their card and a dot on the Jobs tab, until **Got it**
  (`newJobsSince`, `latestCreated`). The first load on a tablet counts
  everything as seen. The list reloads itself every 5 minutes
  (`refreshJobsQuietly`, no spinner) and a toast says when a new one appears.
- **Work record**: the session bar's **Work record** button opens the
  Smartsheet Work Record form for the job. Each work order's link is in the
  Work Order sheet's `Work Record URL` column (not in the report), all the
  same form with `Order ID`, `Department=Purlins` and `Project` filled in, so
  `workRecordUrl` builds it (`CONFIG.WORK_RECORD_FORM`); the column wins if
  it's ever added to the report.
- Useful report columns: Primary, Complete, Project & Zone Number, Work Order
  Type, Scheduled Start/End Date, P_Purpose (Site/Factory), P_Size #1-5,
  P_Meters #n, P_Total Weight (kg).
- Each purlin work order has one **Yard List** PDF (`CONFIG.YARD_LIST_NAME_RE`).
  Smartsheet's own `Cover Page`, `Pack Label` and `Mapping` PDFs are never
  offered. If there's more than one candidate the operator picks.

## Yard list parsing

The yard list is the PURLIN - SITE or PURLIN - CASSETTES/FACTORY tab of the
Job Info File, printed to PDF. Parsed with pdf.js 3.11.174 (cdnjs).

- Columns: Rev. | Mark | Material | Size | Qty | Length | Finish | Comment /
  Pack List | F | P | L. Values are placed by x position under the headers,
  because cells can be blank and Material can contain spaces.
- Some yard lists are saved as portrait pages flagged "turn 90°" (about 44
  of 116 on the schedule in Dec 2026: Huntlee, Calderwood, Wagga Wagga...).
  `getPageItems` takes every position as the page is shown (via the page's
  viewport), y up from the bottom; the viewer's orange box uses the same.
- Smartsheet's own `Weld Label` PDF is never offered either.
- The header row is only on page 1. The Total row and Total Weight line are on
  the last page.
- A mark can repeat with a different length (R121 at 7314 and 7316), so item
  keys are the mark, then `MARK @length`, then `#n` if both repeat. Keys are
  stored in Supabase, so don't change the scheme without a migration plan.
- The app warns when the quantities don't add up to the Total row. 25455
  Building 1 has a wrong Total in the PDF itself (75 vs 77); the test pins it.
- Weights per item are **estimates**: the PDF's Total Weight shared in
  proportion to metres × section depth × gauge.

## Yard list viewer

**Yard list** on the Items screen opens the PDF the list was read from (kept
as `AppState.pdf`), drawn with pdf.js, so the operator can check the app read
it right. **Show in yard list** in a line's 📝 sheet opens it at that line with
an orange box: each item keeps its `page`, baseline `y` and text height `h`
from parsing. Zoom with +/−/Fit or a two-finger pinch; Close or Android back
shuts it.

## Supabase

Project `vrhapkrtbxcccmbnjkco` (shared with frame-ticker). Table
`purlin_events` is append-only: RLS lets the publishable key select and insert,
nothing else. Columns: id, created_at, client_at, work_order_id, row_id, event,
item_key, data (jsonb), device. Events:

- `set_done`: absolute done count for an item. Latest id wins.
- `pack_create` / `pack_delete`: pack number and its items.
- `session_start` / `session_end`: operator sessions.
- `print`: label print log.
- `set_colour`: pieces per colour for an item (`data.colours`, e.g.
  `{blue: 8, green: 2}`; `{}` clears). Latest id wins.
- `set_note`: a note, `data.text` (empty clears). With an `item_key` it's on
  that purlin line, without one it's the job note. Latest id wins.
- `set_times`: job times typed in by the operator, in minutes:
  `data.running`, `data.changing`, `data.down`. Latest id wins.

The event names are a check constraint (`purlin_events_event_check`): a new
event needs a migration adding it first, or every insert of it fails.

State is rebuilt by replaying events (`replayEvents`). Events that fail to send
wait in the outbox and are retried; the pill in the top bar shows the count.

## Counting, printing and colours

Reworked with the bay, Dec 2026: "one purlin comes off the line, maybe he
prints a few labels at a time, and he may walk away for a long time and needs
to see where he's up to".

- **Each row has two counters** (the bay asked, Dec 2026): **Purlins cut**
  on the left (− / count / +), then the line's details and 📝, and **Print
  labels** on the right (− / count / + and **Print**, which prints the number
  shown). Tap either number to type it (`openCountSheet`); the cut sheet also
  has None and **Add all in <colour>**, the print sheet Labels owed and Whole line.
  Typing more cut needs a colour like + does (`piecesSetTo`). Tapping the
  middle of a row does nothing.
- **Print labels counter**: starts on the labels owed (`printWant`); − / +
  or typing changes it (`AppState.printQty`, not saved), and changing the cut
  count or printing puts it back. The numbers printed carry on from the last
  label printed, can run ahead of what's cut, and past the line's quantity
  go round again from 1, so spares can be printed for lost labels (the bay
  asked, Dec 2026: it used to stop at the labels left). One Print sends at
  most `PRINT_LABELS_MAX` (50) (`labelRun`, `labelStart`, `labelRunMax`;
  DOM-free, tested). The print sheet has Labels owed and Whole line.
- **Made** is `state.done[key]` (`set_done`). **Labelled** is
  `state.labelled[key]`, the highest piece label printed, replayed from the
  existing `print` events (`data.to`, kind `piece`), so no migration.
  Owed = made − labelled (`labelsOwed`). Printing never changes made, and
  + never prints. The footer prints every owed label on the lines shown; the
  progress line shows "N labels to print".
- **Reprint** particular labels: **Reprint labels** in a line's 📝 sheet
  (with **Show in yard list**): a grid of label numbers to pick.
- **Up to here**: `state.lastKey`, the line whose made count changed last
  (replayed, so any tablet, days later). Orange edge and tag; opening the job
  scrolls to it (`scrollToUpTo`).
- **A colour is required to make a piece.** With no colour picked, + only
  flashes the colour bar (`askForColour`). A picked colour stays picked
  (tapping it again doesn't unpick it, there's no Done); the job opens on the
  colour last added to (`state.lastColour`). The eraser is its own mode with
  **Clear** per line; + is off with it. − works with or without a colour
  (`piecesRemoveOne`: off the picked colour, else a plain one, else the
  biggest colour).
- **Colour means done**: `state.colour[key]` says how many of the made pieces
  are in which colour, capped at done (`piecesSplit`, `cappedMap`). Both
  events are written together (`setPieces`). `piecesAddOne`: one more in the
  colour; if all are made, one moves to it, so "Add all blue, then + + green"
  gives 10 blue / 2 green. Older plain (no colour) pieces still show grey.
- Rows are shaded in equal bands across the row (colours, plain, then white
  for pieces not made yet), split on a slant (`COLOUR_SLANT`), with a note
  like "10/12 blue · 2/12 green". The finish (GAL) isn't shown: they're all GAL.
- **"Cut on site" is never shown** (the bay asked, Dec 2026): not on the
  row, the 📝 sheet or the piece label, and taken out of a longer comment
  (`shownComment`). The parsed `it.comment` keeps it.

In the pack sheet, a colour filter's **All** adds that colour's pieces, and
the pack line remembers the colour (`contents[].colour`); packing pieces not
yet made makes them in that colour. Pack cards show "R116 ×2 of 10" for part
of a line.

On a landscape tablet (1000px and wider) the packs panel sits to the right of
the item list, each scrolling on its own, and the Packs tab is hidden. In
portrait the same panel (`#packsPanel`, moved by `placePacksPanel`) is the
Packs tab. **New pack** opens a sheet with a colour filter that starts on the
colour being painted, or the only colour on unpacked lines, plus Add all
shown. Creating a pack marks its pieces done (a packed piece has been made)
and prints the pack label.

## Notes and job times

- **Item notes**: every row has a 📝 button (works in every mode) that opens
  the line's sheet (`openNoteSheet`: note, Save / Delete note, Reprint labels,
  Show in yard list). A row with a note gets a
  filled yellow button with an orange dot and a yellow right edge
  (`.has-note`). A note is only saved if it changed. The row shows it
  cut to about 40 characters (`shortNote`) in a yellow chip, beside the yard
  list's own comment (orange).
- **Job note and times**: **Notes & times** in the session bar. Running,
  Changing and Machine down time in h + m, like the old operator page
  (`JOB_TIMES`). Finished sessions' total is offered as the running time.
  The note and any times show in a yellow line under the progress bar (tap
  to edit).

## Item list density

The bay wants to see as much of the job as possible. Rows are one line (mark,
qty, length, profile) with a second line only for notes and colours; the
header (session bar, progress, filters) scrolls away with the list and only
the colour bar stays pinned (`#paintBar` sits outside `#itemsHeader` for
this). Buttons stay at least 46px for gloves.

## Printing

- Primary: Web Bluetooth to the Zebra BLE parser service
  `38eb4a80-c570-11e3-9507-0002a5d5c51b`, write characteristic `...4a82...`,
  sending ZPL in 180-byte chunks (falls back to 20). Printer must have
  `bluetooth.le.controller_mode` set to `both`.
- Fallback: the Android print dialog (Zebra Print Service app) with HTML labels
  and `@page` sized to the label.
- Labels are 102 × 48 mm (`^PW815 ^LL384` at 203 dpi, scaled for 300/600).
  Each label is laid out once as boxes in dots (`pieceLabelLayout`,
  `packLabelLayouts`), then drawn as ZPL (`layoutZpl`) and as HTML for the
  print dialog (`layoutHtml`), so the two always match. Design picked by the
  bay from printed samples (Dec 2026, piece #07 and pack #36 + logo). Rules,
  unit tested:
  - a black bar across the top of both labels with the Austruss mark at its
    left (`labelTopBar`, `logoBox`: drawn from shapes measured off the official
    logo PNG, the orange and grey printed white on black, sent
    as a `^GFA` bitmap) and white text (`^FR`, printed once);
  - the bar's text is "25411 - JOB NAME - F1": job number, job name, zone,
    from the report's Project & Zone Number (`labelJobNo`, `labelJobName`,
    `labelZone`; the yard list's job number wins). Too long: it steps down a
    size, then drops words from the job name (`fitHeadLine`);
  - below the bar, a 3 mm margin (`LABEL_MARGIN`); the small text is one
    size, 5 mm (`LABEL_TEXT`), printed twice a couple of dots apart to make
    it bolder; no finish (GAL);
  - right-aligned words get a generous box (`roomFor`): the printer squashes
    text that's wider than its box onto itself;
  - piece label: the bar (6 mm, `LABEL_HEAD`) has no piece count (the
    "3/21" was taken off, Dec 2026: it confused people); then the
    mark as big as fits, any comment (not "Cut on site"), profile + length and the work order;
  - pack label: the bar has the work order on the right; then a big
    "PACK n" (`PACK_TITLE`, 11 mm), the contents in columns, pieces + kg,
    and the QR (error correction M, `^FDMA,`) filling the space on the
    right. Always ONE label per pack (the bay asked): a big pack gets a
    smaller PACK title, then smaller contents text (down to `PACK_LIST_MIN`,
    about 1.75 mm, which fits 60-odd lines).
- The print-dialog QR uses qrcode-generator 1.4.4 (MIT), bundled in
  `<script id="qrcodeLib">`. The tests decode it with jsQR.

## Privacy

The yard list PDFs carry site contact names and mobile numbers, and **this repo
is public**. Real PDFs go in `samples-private/` (gitignored) only. Fixtures in
`test/fixtures/` are cut by `node test/parsers.mjs --make-fixtures`, which
keeps only the Job No / Zone / PURLIN ITEMS lines and the table. Check any new
fixture for names, phone numbers, addresses and initials before committing.

## Testing

```bash
npm install
npm test
```

- `test/parsers.mjs` runs everything in `index.html` above the `APP STATE`
  banner (DOM-free code) against the fixtures, plus unit checks on keys,
  replay and ZPL.
- `test/ui.mjs` boots the whole app in jsdom with Smartsheet, Supabase, pdf.js
  and a fake Zebra stubbed.

To try a branch on a tablet before merging:
`https://raw.githack.com/AustrussAppsORG/purlin-queue/<branch>/index.html`
