import { PagedPreview } from "pagedjs";

export { Fragmenter, LayoutHandler, PageLayout, PagedPreview, PrintStyleSheet } from "pagedjs";

// CSS defines 96 pixels and 72 points to the inch.
const POINTS_PER_PIXEL = 72 / 96;
const LINK_KEY = "data-pagedjs-cli-link";
// SVG links can use xlink:href.
const LINKS = "a[*|href]";

/**
 * @typedef {object} Rect
 * @property {number} x - Left edge in points from the left of the sheet.
 * @property {number} y - Bottom edge in points from the bottom of the sheet.
 * @property {number} width
 * @property {number} height
 */

/**
 * @typedef {object} PageData
 * @property {{width: number, height: number}} media - Sheet size in points, bleed included.
 * @property {Rect} trim - Finished page inside the bleed.
 * @property {Array<{href: string, text: string, rects: Rect[]}>} links - One
 *   entry for each link that paints on the page. A link split between pages has
 *   an entry on each of them carrying its whole text.
 * @property {Array<{text: string, rects: Rect[]}>} artifacts - Margin boxes with
 *   content and content hidden from assistive technology. `text` omits counters
 *   in generated content.
 */

/**
 * Render the publication and describe its pages in PDF coordinates.
 * `window.PagedConfig` can supply `before` and `after` callbacks and the
 * `settings` for `PagedPreview`.
 *
 * @returns {Promise<{metadata: Object<string, string>, pages: PageData[]}>}
 *   `metadata` holds the document's title, `lang` and named meta tags, keyed by
 *   lowercase name.
 */
export async function render() {
	const { before, after, settings } = window.PagedConfig ?? {};
	if (before) await before();

	const metadata = readMetadata();
	const linkTexts = markLinks();

	const body = document.createRange();
	body.selectNodeContents(document.body);
	const preview = new PagedPreview(settings);
	const flow = await preview.render(body.extractContents(), undefined, document.body);
	if (after) await after(flow);

	await loadImages();
	await document.fonts.ready;
	return { metadata, pages: preview.pages.map((page) => readPage(page, linkTexts)) };
}

function readMetadata() {
	const metadata = {};
	for (const tag of document.querySelectorAll("meta[name][content]")) {
		metadata[tag.getAttribute("name").toLowerCase()] = tag.getAttribute("content");
	}
	const root = document.documentElement;
	const title = document.title.trim();
	const lang = root.getAttribute("lang");
	if (title) metadata.title = title;
	if (lang) metadata.lang = lang;
	return metadata;
}

/**
 * Key each source link so that its fragments can be matched after layout, when
 * each one holds only part of the text.
 *
 * @returns {Map<string, string>} Whole link text by key.
 */
function markLinks() {
	const texts = new Map();
	for (const link of document.body.querySelectorAll(LINKS)) {
		const key = String(texts.size);
		link.setAttribute(LINK_KEY, key);
		texts.set(key, linkText(link));
	}
	return texts;
}

/**
 * The engine makes images with fixed dimensions lazy, and a lazy image outside
 * the viewport may not have loaded when Chromium prints.
 */
async function loadImages() {
	await Promise.all(Array.from(document.images, (image) => {
		image.loading = "eager";
		if (image.complete) return undefined;
		return new Promise((resolve) => {
			image.addEventListener("load", resolve, { once: true });
			image.addEventListener("error", resolve, { once: true });
		});
	}));
}

/**
 * @param {HTMLElement} page - A `<paged-page>`.
 * @param {Map<string, string>} linkTexts - Text from `markLinks()`.
 * @returns {PageData}
 */
function readPage(page, linkTexts) {
	const sheet = page.renderRoot.querySelector(".sheet");
	const media = sheet.getBoundingClientRect();

	// Resolved grid tracks give the used bleed lengths.
	const style = getComputedStyle(sheet);
	const rows = trackSizes(style.gridTemplateRows);
	const columns = trackSizes(style.gridTemplateColumns);
	const trim = new DOMRect(
		media.left + columns[0],
		media.top + rows[0],
		media.width - columns[0] - columns.at(-1),
		media.height - rows[0] - rows.at(-1),
	);

	const links = [];
	for (const link of page.querySelectorAll(LINKS)) {
		const href = linkURL(link);
		// Chromium annotates atomic inlines, such as images, apart from the link's lines.
		const rects = paintedRects([link, ...link.querySelectorAll("*")], media);
		if (!href || !rects.length) continue;
		const text = linkTexts.get(link.getAttribute(LINK_KEY)) || linkText(link) || href;
		links.push({ href, text, rects });
	}

	return {
		media: { width: media.width * POINTS_PER_PIXEL, height: media.height * POINTS_PER_PIXEL },
		trim: toPoints(trim, media),
		links,
		artifacts: [...marginArtifacts(page, media), ...hiddenArtifacts(page, media)],
	};
}

function* marginArtifacts(page, media) {
	const boxes = page.marginBoxes ?? page.marginsArea?.marginBoxes ?? {};
	for (const box of Object.values(boxes)) {
		if (!box) continue;
		const { content } = getComputedStyle(box, "::before");
		const generated = content !== "none" && content !== "normal";
		const slotted = box.slottedNodes.filter((node) =>
			node.nodeType === Node.ELEMENT_NODE || node.textContent.trim());
		if (!generated && !slotted.length) continue;
		const text = [
			...(generated ? cssStrings(content) : []),
			...slotted.map((node) => node.textContent),
		].join(" ");
		const rects = paintedRects([box], media);
		if (rects.length) yield { text: collapse(text), rects };
	}
}

function* hiddenArtifacts(page, media) {
	for (const element of page.contentArea?.querySelectorAll("[aria-hidden='true']") ?? []) {
		if (element.parentElement.closest("[aria-hidden='true']")) continue;
		const rects = paintedRects([element], media);
		if (rects.length) yield { text: collapse(element.textContent), rects };
	}
}

/**
 * @param {Iterable<Element>} elements
 * @param {DOMRect} media - Sheet that clips the rectangles.
 * @returns {Rect[]} Distinct visible rectangles.
 */
function paintedRects(elements, media) {
	const rects = new Map();
	for (const element of elements) {
		if (getComputedStyle(element).visibility !== "visible") continue;
		for (const client of element.getClientRects()) {
			const left = Math.max(client.left, media.left);
			const top = Math.max(client.top, media.top);
			const width = Math.min(client.right, media.right) - left;
			const height = Math.min(client.bottom, media.bottom) - top;
			if (width <= 0 || height <= 0) continue;
			const rect = toPoints(new DOMRect(left, top, width, height), media);
			rects.set(Object.values(rect).join(), rect);
		}
	}
	return [...rects.values()];
}

function toPoints(rect, media) {
	return {
		x: (rect.left - media.left) * POINTS_PER_PIXEL,
		y: (media.bottom - rect.bottom) * POINTS_PER_PIXEL,
		width: rect.width * POINTS_PER_PIXEL,
		height: rect.height * POINTS_PER_PIXEL,
	};
}

function linkURL(link) {
	const href = link.getAttribute("href") ?? link.getAttributeNS("http://www.w3.org/1999/xlink", "href");
	return URL.canParse(href, link.baseURI) ? new URL(href, link.baseURI).href : null;
}

function linkText(link) {
	const candidates = [labelText(link), contentText(link), link.getAttribute("title")];
	return candidates.map((text) => collapse(text ?? "")).find(Boolean) ?? "";
}

/**
 * @param {Element} element
 * @returns {string} The name that ARIA attributes give the element, or an empty string.
 */
function labelText(element) {
	const root = element.getRootNode();
	const ids = element.getAttribute("aria-labelledby")?.split(/\s+/).filter(Boolean) ?? [];
	const labels = ids.map((id) => root.getElementById(id)).filter(Boolean)
		// A hidden element can still be a label.
		.map((label) => label.getAttribute("aria-label") || collapse(contentText(label)) || label.textContent);
	return collapse(labels.join(" ")) || collapse(element.getAttribute("aria-label") ?? "");
}

/**
 * Read an element's text with the alternatives of the images in it. `innerText`
 * leaves those out, has no value on SVG elements and is empty on a page that
 * `content-visibility` skips.
 *
 * @param {Element} element
 * @returns {string} Text with its whitespace as it is in the document.
 */
function contentText(element) {
	if (element.matches("svg title")) return ` ${element.textContent} `;
	if (element.matches("script, style, svg desc, svg metadata")) return "";
	const { display, visibility } = getComputedStyle(element);
	if (display === "none") return "";
	if (element.matches("br")) return " ";
	if (element.matches("img")) return ` ${labelText(element) || element.alt} `;
	const text = Array.from(element.childNodes, (node) => {
		if (node.nodeType === Node.ELEMENT_NODE) {
			return node.matches("[aria-hidden='true']") ? "" : labelText(node) || contentText(node);
		}
		return node instanceof Text && visibility === "visible" ? node.data : "";
	}).join("");
	return display === "inline" || display === "contents" ? text : ` ${text} `;
}

function trackSizes(grid) {
	return grid.replace(/\[[^\]]*\]/g, "").trim().split(/\s+/).map(parseFloat);
}

function cssStrings(content) {
	return Array.from(content.matchAll(/"((?:[^"\\]|\\.)*)"/g), ([, text]) => text.replace(/\\(.)/g, "$1"));
}

function collapse(text) {
	return text.replace(/\s+/g, " ").trim();
}
