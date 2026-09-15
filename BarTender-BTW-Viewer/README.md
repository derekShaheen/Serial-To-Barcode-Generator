# BarTender Label Inspector

A browser-based BarTender label inspector with a `.btw` preview viewer and a barcode format validator for reference-vs-candidate label checks.

## Run

From the Useful Dashboards landing page, open **BarTender Label Inspector**. Use `index.html` for the BTW viewer or `validator.html` for barcode format validation.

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

- Label/file processing is client-side; files are not uploaded by this tool. The image validator can load the ZXing browser decoder from a public CDN when the browser does not provide its own barcode detector.
- The viewer automatically removes the gray square preview background to show the label itself.
- The original embedded square canvas can also be displayed.
- Field rectangles can be inspected when BarTender stored the exposed layout JSON.
- Barcode fields show their raw source value separately from recovered GS1 human-readable data. For example, a source value of `88888` used by AI `420` is shown as `(420) 88888`.
- The supplied Belk sample also exposes AI `91`; the Burlington sample exposes AI `420` and AI `92`.
- Files without that JSON still work as preview-and-metadata documents when they include an embedded preview image.

## Important limitation

This is not a complete parser for BarTender's proprietary binary document model. It does, however, inflate and inspect the internal object stream in the supplied files to recover selected barcode metadata. It renders the preview BarTender stored inside the `.btw`. For a guaranteed print-time rendering with live data, printer-dependent settings, scripts, or objects that are not represented in the stored preview, use BarTender itself on a Windows service and request a print-preview image through BarTender's automation interfaces.


## Barcode format validator

The Format Validator compares the scannable data structure of a trusted reference against a candidate label. Each side accepts:

- BarTender `.btw` files
- ZPL / text files
- Pasted ZPL, including common SQL string concatenation patterns
- Label images: Code 128 is decoded by a built-in bar/space scanner with checksum validation; browser BarcodeDetector and ZXing provide additional fallbacks
- Manual scanner output, one barcode per line

The comparison focuses on format rather than business-value equality. It checks:

- Barcode symbology when the source exposes it
- GS1 Application Identifier sequences such as `00`, `91`, and `420`
- Missing or additional static prefixes
- Leading Code 128 FNC1 / GS1 markers when they are observable
- ASCII 29 Group Separator placement; `{GS}`, `<GS>`, `\x1D`, and the actual control character are normalized for comparison
- Numeric / alpha / alphanumeric value classes
- Fixed value lengths when both sides expose concrete values

For example, a reference payload `42039272` compared with `39272` is reported as a missing `420` prefix even though the ZIP value itself matches. A Group Separator present on only one side is reported independently.

The built-in Code 128 image scanner validates the Code 128 checksum and recovers leading FNC1 plus interior FNC1/GS separators. Other image decoder paths may return scanner-visible text without exposing a leading GS1/FNC1 flag; in that case the validator marks the property as unknown rather than treating it as a failure. For exact QA, scanner output can always be entered manually.
