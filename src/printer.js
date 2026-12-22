import { EventEmitter } from "node:events";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { postprocess } from "./postprocess.js";

/** @import { Page } from "playwright" */
/** @import { PageData } from "./browser.js" */

/**
 * @typedef {object} PrintResult
 * @property {Buffer} pdf - PDF bytes with the document's metadata, trim boxes, link descriptions and artifacts.
 * @property {Object<string, string>} metadata - Title, `lang` and named meta tags by lowercase name.
 * @property {PageData[]} pages - Geometry, links and artifacts of each sheet.
 */

const SCRIPT_PATH = fileURLToPath(new URL("../dist/browser.js", import.meta.url));

/**
 * Render HTML to a tagged PDF in Chromium using Paged.js.
 *
 * Emits `loading` with the input URL, `rendered` with the number of pages and
 * `warning` with the text of each console warning, console error or uncaught
 * exception in the document, and of each problem found while finishing the PDF.
 */
export default class Printer extends EventEmitter {
	#styles;
	#additionalScripts;
	#timeout;
	#claimPdfUA;

	/**
	 * @param {object} [options]
	 * @param {string[]} [options.styles] - Stylesheet paths or URLs, added after the document's own.
	 * @param {string[]} [options.additionalScripts] - Script paths or URLs, run before rendering.
	 * @param {number} [options.timeout] - Milliseconds allowed from launching Chromium to the
	 *   finished PDF. Zero disables the limit.
	 * @param {boolean} [options.claimPdfUA] - Declare that the PDF conforms to PDF/UA-1. The caller
	 *   is responsible for checking that it does.
	 */
	constructor({ styles = [], additionalScripts = [], timeout = 0, claimPdfUA = false } = {}) {
		super();
		this.#styles = styles;
		this.#additionalScripts = additionalScripts;
		this.#timeout = timeout;
		this.#claimPdfUA = claimPdfUA;
	}

	/**
	 * @param {string} input - Local HTML or XHTML path, or a URL.
	 * @returns {Promise<Buffer>} PDF bytes.
	 */
	async pdf(input) {
		return (await this.print(input)).pdf;
	}

	/**
	 * Print a document, keeping the data read from it.
	 *
	 * @param {string} input - Local HTML or XHTML path, or a URL.
	 * @returns {Promise<PrintResult>}
	 */
	async print(input) {
		const url = await inputURL(input);
		let timer;
		const deadline = new Promise((_, reject) => {
			if (!this.#timeout) return;
			timer = setTimeout(() => reject(new Error(`Printing timed out after ${this.#timeout} ms`)), this.#timeout);
		});
		const launch = chromium.launch({
			timeout: this.#timeout,
			// Containers and some Linux distributions block the sandbox's user namespaces.
			chromiumSandbox: process.platform !== "linux",
			args: url.protocol === "file:" ? ["--allow-file-access-from-files"] : [],
		});
		try {
			return await Promise.race([launch.then((browser) => this.#print(browser, url)), deadline]);
		} finally {
			clearTimeout(timer);
			await launch.then((browser) => browser.close(), () => {});
		}
	}

	async #print(browser, url) {
		const page = await browser.newPage();
		// The deadline covers every step.
		page.setDefaultTimeout(0);
		page.on("console", (message) => {
			if (!["warning", "error"].includes(message.type())) return;
			const { url: source } = message.location();
			this.emit("warning", source ? `${message.text()} (${source})` : message.text());
		});
		page.on("pageerror", (error) => this.emit("warning", error.message));
		const assets = trackAssets(page);

		await page.emulateMedia({ media: "print" });
		await page.addInitScript(disableAutoPreview);
		this.emit("loading", url.href);
		const response = await page.goto(url.href);
		if (response && !response.ok()) throw new Error(`Failed to load ${url.href}: HTTP ${response.status()}`);
		if (await page.evaluate(() => document.contentType === "application/xhtml+xml")) await reloadAsHTML(page);
		if (await page.evaluate(() => Boolean(customElements.get("paged-page")))) {
			throw new Error("The document already loads Paged.js. Remove its script to print it with pagedjs-cli.");
		}

		await page.addScriptTag({ path: SCRIPT_PATH });
		for (const style of this.#styles) await page.addStyleTag(resource(style));
		for (const script of this.#additionalScripts) await page.addScriptTag(resource(script));

		const data = await page.evaluate(() => window.Paged.render());
		// Reading the pages resolves their styles, which can request more images.
		await assets.settled();
		this.emit("rendered", data.pages.length);

		const printed = await page.pdf({
			tagged: true,
			outline: true,
			preferCSSPageSize: true,
			printBackground: true,
		});
		const pdf = await postprocess(printed, data, {
			claimPdfUA: this.#claimPdfUA,
			warn: (message) => this.emit("warning", message),
		});
		return { pdf, ...data };
	}
}

/**
 * Keep a Paged.js polyfill in the document from rendering a preview first, while
 * leaving the document's other `PagedConfig` settings in place.
 */
function disableAutoPreview() {
	let config = { auto: false };
	Object.defineProperty(window, "PagedConfig", {
		configurable: true,
		get: () => config,
		set: (value) => {
			config = Object.assign(value ?? {}, { auto: false });
		},
	});
}

/**
 * Load an XHTML document again through the HTML parser. The page components set
 * `innerHTML` to HTML templates, which an XML document rejects.
 *
 * @param {Page} page
 */
async function reloadAsHTML(page) {
	const [address] = page.url().split("#");
	const body = await page.evaluate(serializeXHTML);
	if (!body) throw new Error(`${address} is not well-formed XHTML`);
	await page.route(
		(url) => url.href.split("#")[0] === address,
		(route) => route.fulfill({ body, contentType: "text/html; charset=utf-8" }),
		{ times: 1 },
	);
	await page.reload();
}

async function serializeXHTML() {
	// The loaded document can already contain changes made by its scripts.
	const source = await new Promise((resolve, reject) => {
		const request = new XMLHttpRequest();
		request.open("GET", location.href);
		request.responseType = "document";
		request.onload = () => resolve(request.responseXML);
		request.onerror = () => reject(new Error(`Failed to read ${location.href}`));
		request.send();
	});
	if (!source) return null;

	// HTML has no CDATA sections outside SVG and MathML.
	const walker = source.createTreeWalker(source, NodeFilter.SHOW_CDATA_SECTION);
	const sections = [];
	while (walker.nextNode()) sections.push(walker.currentNode);
	for (const section of sections) section.replaceWith(section.data);

	const html = document.implementation.createHTMLDocument("");
	html.documentElement.replaceWith(html.importNode(source.documentElement, true));
	for (const element of html.querySelectorAll("*")) {
		// The HTML parser gives xml:lang no meaning.
		const lang = element.getAttributeNS("http://www.w3.org/XML/1998/namespace", "lang");
		if (lang && !element.hasAttribute("lang")) element.setAttribute("lang", lang);
	}
	return `<!DOCTYPE html>${html.documentElement.outerHTML}`;
}

/**
 * Follow a page's image and font requests. Playwright's `networkidle` state
 * covers only the initial load.
 *
 * @param {Page} page
 * @returns {{settled: function(): Promise<void>}} `settled()` resolves once no request is pending.
 */
function trackAssets(page) {
	const pending = new Set();
	const waiting = [];
	function finish(request) {
		pending.delete(request);
		if (!pending.size) waiting.splice(0).forEach((done) => done());
	}
	page.on("request", (request) => {
		if (["image", "font"].includes(request.resourceType())) pending.add(request);
	});
	page.on("requestfinished", finish);
	page.on("requestfailed", finish);
	return {
		settled: () => pending.size ? new Promise((done) => waiting.push(done)) : Promise.resolve(),
	};
}

/**
 * @param {string} input
 * @returns {URL|null} Null for a path, including a Windows path with a drive letter.
 */
function parseURL(input) {
	return /^[a-z][a-z\d+.-]+:/i.test(input) && URL.canParse(input) ? new URL(input) : null;
}

async function inputURL(input) {
	const url = parseURL(input) ?? pathToFileURL(resolve(input));
	if (url.protocol === "file:") {
		const path = fileURLToPath(url);
		if (!/\.x?html$/i.test(path)) throw new Error("Input must be an HTML or XHTML file");
		await access(path);
	} else if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(`Unsupported input URL scheme ${url.protocol}`);
	}
	return url;
}

function resource(input) {
	const url = parseURL(input);
	if (!url) return { path: resolve(input) };
	return url.protocol === "file:" ? { path: fileURLToPath(url) } : { url: url.href };
}
