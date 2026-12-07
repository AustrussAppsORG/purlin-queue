# Purlin Queue

Tablet app for the Austruss purlin roll former. Jobs come from the Smartsheet
`Purlin - Work Orders` schedule, the cut list comes from each work order's
yard list PDF, progress is saved to Supabase, and labels print on the Zebra
ZT41142 over Bluetooth.

Open it at https://austrussappsorg.github.io/purlin-queue/ in Chrome on the
tablet and use Add to Home Screen.

## First-time setup on a tablet

1. Open the app, enter the Worker URL and app key (same ones as the Frame
   Checklist app).
2. On the printer, allow Bluetooth Low Energy (`bluetooth.le.controller_mode`
   = `both`, in Zebra Setup Utilities or the printer's web page).
3. In the app, tap the gear, then **Connect printer**, pick the ZT411, then
   **Test print**.

If Bluetooth won't work, set Print method to **Android print dialog** and
install the Zebra Print Service app.

Developer notes are in `CLAUDE.md`.
