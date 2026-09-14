# BarTender BTW Viewer

A dependency-free browser viewer for BarTender `.btw` files based on structures observed in the supplied BarTender 2022 R6 samples.

## Run

From the Useful Dashboards landing page, open **BarTender BTW Viewer**, or open `index.html` directly in a modern Chromium, Firefox, or Safari browser, then drag a `.btw` file into the viewer.

For a local web server:

```powershell
python -m http.server 8080
```

Then open `http://localhost:8080`.

## What it reads

- The BarTender text header (`Application`, `Document`, `Printer`)
- The `<Metadata>...</Metadata>` XML block
- Embedded PNG streams, selecting the largest valid PNG as the preview
- The optional `{"Header": ...}` JSON structure exposed by some BarTender files
- Field groups, field values, layout dimensions, and field rectangles when that JSON exists
- The compressed BarTender object stream used by the supplied samples
- Barcode-to-field bindings and GS1 Application Identifiers when they can be recovered from that object stream

## Behavior

- Processing is entirely client-side.
- The viewer automatically removes the gray square preview background to show the label itself.
- The original embedded square canvas can also be displayed.
- Field rectangles can be inspected when BarTender stored the exposed layout JSON.
- Barcode fields show their raw source value separately from recovered GS1 human-readable data. For example, a source value of `88888` used by AI `420` is shown as `(420) 88888`.
- The supplied Belk sample also exposes AI `91`; the Burlington sample exposes AI `420` and AI `92`.
- Files without that JSON still work as preview-and-metadata documents when they include an embedded preview image.

## Important limitation

This is not a complete parser for BarTender's proprietary binary document model. It does, however, inflate and inspect the internal object stream in the supplied files to recover selected barcode metadata. It renders the preview BarTender stored inside the `.btw`. For a guaranteed print-time rendering with live data, printer-dependent settings, scripts, or objects that are not represented in the stored preview, use BarTender itself on a Windows service and request a print-preview image through BarTender's automation interfaces.
