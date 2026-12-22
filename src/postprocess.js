import { PDF, PdfArray, PdfNumber } from "@libpdf/core";
import { ArtifactMarker } from "./artifacts.js";
import { describeLinks } from "./links.js";
import { setMetadata } from "./metadata.js";
import { readAlternatives } from "./structure.js";

/** @import { PDFPage } from "@libpdf/core" */
/** @import { PageData, Rect } from "./browser.js" */

const MAX_QUOTE = 80;

/**
 * Add the document's metadata, page geometry, link descriptions and artifacts
 * to a PDF that Chromium wrote. The changes follow Chromium's bytes as an
 * incremental update, so the tags, bookmarks and links in them stay as they were.
 *
 * @param {Uint8Array} bytes - PDF from Chromium.
 * @param {object} data
 * @param {Object<string, string>} data.metadata - HTML metadata by lowercase name.
 * @param {PageData[]} data.pages - One entry for each rendered sheet.
 * @param {object} [options]
 * @param {boolean} [options.claimPdfUA] - Whether to declare conformance with
 *   PDF/UA-1. The declaration is left out, with a warning, when the document is
 *   known not to conform.
 * @param {function(string): void} [options.warn] - Receives each problem found.
 * @returns {Promise<Buffer>}
 */
export async function postprocess(bytes, { metadata, pages }, { claimPdfUA = false, warn = () => {} } = {}) {
	const pdf = await PDF.load(bytes);
	const pdfPages = pdf.getPages();
	const failures = [];
	if (!metadata.title) failures.push("the document has no title");
	if (!metadata.lang) failures.push("the document has no language");

	if (pdfPages.length === pages.length) {
		failures.push(...finishPages(pdf, pdfPages, pages, warn));
	} else {
		warn(`Left out the trim boxes, link descriptions and artifacts because Chromium printed ${pdfPages.length} ` +
			`pages for ${pages.length} sheets`);
		failures.push("the pages do not match the document");
	}

	if (claimPdfUA && failures.length) warn(`Left out the PDF/UA identifier because ${failures.join(", ")}`);
	setMetadata(pdf, metadata, { claimPdfUA: claimPdfUA && !failures.length, warn });

	const saved = await pdf.save({ incremental: true, compressStreams: false });
	return Buffer.from(saved.buffer, saved.byteOffset, saved.byteLength);
}

/**
 * @param {PDF} pdf
 * @param {PDFPage[]} pdfPages
 * @param {PageData[]} pages
 * @param {function(string): void} warn
 * @returns {Set<string>} Reasons that the document does not conform to PDF/UA-1.
 */
function finishPages(pdf, pdfPages, pages, warn) {
	const failures = new Set();
	const marker = new ArtifactMarker(pdf);
	const alternatives = pages.some(({ graphics }) => graphics.length) ? readAlternatives(pdf) : new Map();
	for (const [index, page] of pdfPages.entries()) {
		const { media, trim, links, graphics, artifacts } = pages[index];
		const box = page.getMediaBox();
		const place = (item) => ({ ...item, rects: item.rects.map((rect) => toPageSpace(rect, media, box)) });
		setTrimBox(page, toPageSpace(trim, media, box), box);

		for (const target of describeLinks(pdf, page, links.map(place))) {
			warn(`Page ${index + 1} has a link to ${target} without a description`);
			failures.add("links have no description");
		}

		const lost = graphics.filter(({ text }) => !alternatives.get(page.ref.toString())?.has(text));
		if (lost.length) {
			warn(`Page ${index + 1} has labelled graphics that assistive technology cannot find: ` +
				`${lost.map(({ text }) => quote(text)).join(", ")}`);
			failures.add("labelled graphics are untagged");
		}

		const { untagged, tagged, unread } = marker.mark(page, artifacts.map(place), lost.map(place));
		if (untagged.length) {
			warn(`Page ${index + 1} has untagged text that assistive technology cannot read: ${untagged.map(quote).join(", ")}`);
			failures.add("text is untagged");
		}
		for (const reason of unread) {
			warn(`Page ${index + 1} may have untagged content, because its artifacts could not be marked: ${reason}`);
			failures.add("content could not be checked");
		}
		if (tagged.length) failures.add("page headers or footers are tagged as content");
	}
	marker.save();
	return failures;
}

function quote(text) {
	const collapsed = text.replace(/\s+/g, " ").trim();
	return `"${collapsed.length > MAX_QUOTE ? `${collapsed.slice(0, MAX_QUOTE)}…` : collapsed}"`;
}

/**
 * @param {PDFPage} page
 * @param {Rect} trim - Finished page in the page's coordinates.
 * @param {Rect} box - The page's MediaBox.
 * @returns {void}
 */
function setTrimBox(page, trim, box) {
	const edges = [
		Math.max(trim.x, box.x),
		Math.max(trim.y, box.y),
		Math.min(trim.x + trim.width, box.x + box.width),
		Math.min(trim.y + trim.height, box.y + box.height),
	];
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
