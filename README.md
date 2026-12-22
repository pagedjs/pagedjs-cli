# pagedjs-cli

Print HTML documents to PDF from the command line with [Paged.js](https://github.com/pagedjs/pagedjs) and headless Chromium, driven by [Playwright](https://playwright.dev).

## Installation

Requires Node.js 20.19 or later.

```
npm install -g pagedjs-cli
npx playwright@1.66.0 install chromium
```

The second command downloads the Chromium build that this version of `pagedjs-cli` uses. On Linux, `npx playwright@1.66.0 install --with-deps chromium` also installs the system libraries it needs. See [Playwright's browser documentation](https://playwright.dev/docs/browsers) for proxies, mirrors and shared browser locations.

## Generating a PDF

```
pagedjs-cli ./path/to/index.html -o result.pdf
```

The input is a local `.html` or `.xhtml` file, or an `http:` or `https:` URL. Without `-o`, the PDF goes to stdout. Progress, warnings and errors always go to stderr, and a failed print exits with a nonzero code.

```
pagedjs-cli https://example.com/book.html > book.pdf
```

The PDF is tagged for accessibility and has bookmarks for the document's headings. The command appends its own changes to the file that Chromium writes, which leaves the tags, bookmarks and links as they were. Page sizes come from the document's `@page` rules.

## Options

```
-o, --output <file>           Write the PDF to a file (defaults to stdout)
--style <style>               Add a CSS stylesheet (repeatable)
--additional-script <script>  Add a JavaScript file before rendering (repeatable)
-t, --timeout <ms>            Maximum time in milliseconds, from launching
                              Chromium to the finished PDF (default: 0, no limit)
-h, --help                    Display help
```

Both `--style` and `--additional-script` take a path or a URL. Styles are added after the document's own. Relative URLs inside a local stylesheet resolve against the document.

### Metadata

The document's `<title>` and `<meta>` tags fill in the PDF's properties, in both the Info dictionary and the XMP metadata:

| HTML | PDF property |
| --- | --- |
| `<title>` | Title |
| `<meta name="author">` | Author |
| `<meta name="subject">` | Subject |
| `<meta name="keywords">` | Keywords |
| `<meta name="creator">` | Creator, the application that made the document (defaults to Chromium and Paged.js) |
| `<meta name="producer">` | Producer, the application that made the PDF (defaults to Chromium's PDF library) |
| `<meta name="creationDate">`, `<meta name="modDate">` | Creation and modification dates (default to the time of printing) |

Dates use the ISO 8601 format, such as `2009-04-01` or `2009-04-01T10:30:00+02:00`. A time without an offset is in UTC.

### Bleed

Each PDF page is the size of the whole sheet, including any `bleed` from the `@page` rule. The PDF's trim box marks the finished page inside it.

### Custom handlers

Additional scripts run after Paged.js loads and before it renders. They can add handlers through `window.Paged`:

```js
Paged.Fragmenter.handlers.push(class extends Paged.LayoutHandler {
	afterPage({ page }) {
		page.classList.add("printed");
	}
});
```

`window.PagedConfig` can also set `before` and `after` callbacks and the `settings` passed to `PagedPreview`. The command waits for a promise that either callback returns.

Remove any Paged.js 1.0 script from the document itself, since the command loads its own copy.

## Removed options

These options from 0.4 no longer exist:

| Option | Replacement |
| --- | --- |
| `-i, --inputs` | Pass the input as the first argument. |
| `-l, --landscape`, `-s, --page-size`, `-w, --width`, `-h, --height` | Set `@page { size: … }` in the document or a `--style` file. `-h` now shows the help. |
| `--outline-tags` | Chromium creates the bookmarks from `h1` to `h6`. |
| `--warn` | Warnings are always written to stderr. |
| `-d, --debug`, `-x, --html` | Preview the document in a browser with Paged.js. |
| `--media` | The command always uses `print` media. |
| `--disable-script-injection`, `--forceTransparentBackground`, `-b, --blockLocal`, `-r, --blockRemote`, `--allowedPath`, `--allowedDomain`, `--browserEndpoint`, `--browserArgs`, `--extra-header` | None. |

`-o` now requires a filename.

The command no longer restricts which files and addresses a document can load. Only print local files that you trust, because they can read other local files. On Linux, Chromium runs without its sandbox.

## Development

`dist/browser.js` bundles Paged.js, so the published package does not depend on `pagedjs`. Building it needs a `pagedjs` release that exports `PageLayout`. Until one is published, install a packed build:

```
npm ci
npm install --no-save <path to the pagedjs tarball>
npx playwright install chromium
npm run build
npm link
```

`npm test` runs the linter, builds the browser script and prints documents with the command.

## Docker

The image takes `dist/browser.js` from the checkout, so build it first:

```bash
npm run build
docker build -t pagedmedia/pagedjs-cli .
```

Mount a directory at `/work` to print from it:

```bash
docker run --rm --ipc=host -v "$PWD:/work" pagedmedia/pagedjs-cli pagedjs-cli book.html > book.pdf
```
