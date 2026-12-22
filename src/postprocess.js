import { PDF, PdfArray, PdfNumber } from "@libpdf/core";
import { setMetadata } from "./metadata.js";

/** @import { PDFPage } from "@libpdf/core" */
/** @import { PageData, Rect } from "./browser.js" */

/**
 * Add the document's metadata and page geometry to a PDF that Chromium wrote.
 * The changes follow Chromium's bytes as an incremental update, so the tags,
 * bookmarks and links in them stay exactly as they were.
 *
 * @param {Uint8Array} bytes - PDF from Chromium.
 * @param {object} data
 * @param {Object<string, string>} data.metadata - HTML metadata by lowercase name.
 * @param {PageData[]} data.pages - One entry for each rendered sheet.
 * @param {object} [options]
 * @param {function(string): void} [options.warn] - Receives each problem found.
 * @returns {Promise<Buffer>}
 */
export async function postprocess(bytes, { metadata, pages }, { warn = () => {} } = {}) {
	const pdf = await PDF.load(bytes);
	const pdfPages = pdf.getPages();

	setMetadata(pdf, metadata, { warn });
	if (pdfPages.length === pages.length) {
		for (const [index, page] of pdfPages.entries()) setTrimBox(page, pages[index]);
	} else {
		warn(`Left out the trim boxes because Chromium printed ${pdfPages.length} pages for ${pages.length} sheets`);
	}

	const saved = await pdf.save({ incremental: true, compressStreams: false });
	return Buffer.from(saved.buffer, saved.byteOffset, saved.byteLength);
}

/**
 * @param {PDFPage} page
 * @param {PageData} data
 * @returns {void}
 */
function setTrimBox(page, { media, trim }) {
	const box = page.getMediaBox();
	const { x, y, width, height } = toPageSpace(trim, media, box);
	const right = Math.min(x + width, box.x + box.width);
	const top = Math.min(y + height, box.y + box.height);
	const edges = [Math.max(x, box.x), Math.max(y, box.y), right, top];
	page.dict.set("TrimBox", new PdfArray(edges.map((edge) => PdfNumber.of(Number(edge.toFixed(4))))));
}

/**
 * Chromium rounds the page size to a whole number of device pixels and places
 * the sheet at the top of the page, which moves the sheet's lower edge.
 *
 * @param {Rect} rect - Rectangle measured from the sheet's lower left corner.
 * @param {{height: number}} media - Sheet size.
 * @param {Rect} box - The page's MediaBox.
 * @returns {Rect} The rectangle in the page's coordinates.
 */
function toPageSpace(rect, media, box) {
	return { ...rect, x: box.x + rect.x, y: box.y + rect.y + box.height - media.height };
}
