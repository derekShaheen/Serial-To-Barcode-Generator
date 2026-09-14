# Useful Dashboards

A small collection of self-contained, browser-based tools for warehouse / WMS work. Each one is a single HTML file with no build step and no server — open it locally, or use the hosted version on GitHub Pages.

## Tools

| Tool | What it does | Live page |
|------|--------------|-----------|
| **Exacta Packout Test Builder** | Builds `ITEMSTATUS` packout messages for the Exacta packout pipeline. Output as a Postman body, SQL `INSERT`, or raw JSON. | [Open](https://derekshaheen.github.io/Useful-Dashboards/Bastian-Packout-Msg-Generator/exacta-packout.html) |
| **Serial Barcode Generator** | Generates print-ready barcode sheets (Code 128 / Code 39) from a serial number range and exports to PDF. | [Open](https://derekshaheen.github.io/Useful-Dashboards/Batch-Serial-Barcode-Generator/index.html) |
| **BarTender BTW Viewer** | Opens BarTender `.btw` label files locally in the browser and inspects their embedded preview, metadata, fields, layout regions, and recoverable GS1 barcode application identifiers. | [Open](https://derekshaheen.github.io/Useful-Dashboards/BarTender-BTW-Viewer/index.html) |

## Exacta Packout Test Builder

A card-based UI for assembling one or more `ITEMSTATUS` records. Set the container SSCC, location, packed quantity, and serial numbers per message, then export all messages as a single payload.

Three output modes:

- **Postman** — full request body wrapped as `{ "params": { "json": { "records": [ ... ] } } }`.
- **SQL INSERT** — one `INSERT INTO t_alr_import_message` per message, each with its own GUID `host_group_id`.
- **JSON Only** — raw record JSON without the Postman envelope.

See [the tool README](Bastian-Packout-Msg-Generator/README.md) for field mappings and example output.

## Serial Barcode Generator

Enter a start and end serial sharing a `prefix + numeric suffix` pattern (e.g. `WHF1180286` → `WHF1180325`); the tool validates the range, generates a preview, and exports a print-ready Letter-size PDF. Layout (columns/rows), barcode type, serial text, and cell borders are all configurable. Up to 5,000 serials per run. Everything renders in-browser via [JsBarcode](https://github.com/lindell/JsBarcode) and [jsPDF](https://github.com/parallax/jsPDF) — nothing is uploaded.

See [the tool README](Batch-Serial-Barcode-Generator/README.md) for layout options and supported serial formats.

## BarTender BTW Viewer

Open a BarTender `.btw` file without uploading it to a server. The viewer extracts BarTender's embedded preview image and available document metadata, displays exposed field regions as selectable overlays, and inspects recoverable barcode configuration from the internal object stream. When present, GS1 Application Identifiers are shown separately from their source values—for example a raw postal-code value of `88888` associated with AI `420` is displayed as `(420) 88888`.

The viewer is intentionally read-only. It does not attempt to reproduce BarTender's full print-time renderer, scripts, database queries, or printer-dependent behavior.

See [the tool README](BarTender-BTW-Viewer/README.md) for parser behavior and limitations.

## License

[GPL-2.0](LICENSE)
