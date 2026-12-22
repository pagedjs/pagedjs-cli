import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/** @import { RequestListener } from "node:http" */
/** @import { TestContext } from "node:test" */

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const TYPES = {
	".html": "text/html",
	".xhtml": "application/xhtml+xml",
	".css": "text/css",
	".js": "text/javascript",
	".svg": "image/svg+xml",
};

/**
 * Run the command to completion.
 *
 * @param {string[]} args
 * @param {string} [cwd]
 * @param {object} [options]
 * @param {boolean} [options.closeOutput] - Whether to close stdout before the command writes to it.
 * @returns {Promise<{code: number, stdout: Buffer, stderr: string}>}
 */
export function run(args, cwd, { closeOutput = false } = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [CLI, ...args], { cwd });
		if (closeOutput) child.stdout.destroy();
		const stdout = [];
		const stderr = [];
		child.stdout.on("data", (chunk) => stdout.push(chunk));
		child.stderr.on("data", (chunk) => stderr.push(chunk));
		child.on("error", reject);
		child.on("close", (code) => {
			resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() });
		});
	});
}

/**
 * Write files to a temporary directory that lasts for one test.
 *
 * @param {TestContext} t
 * @param {Object<string, string>} files - Contents by filename.
 * @returns {Promise<string>} Directory path.
 */
export async function workspace(t, files) {
	const directory = await mkdtemp(join(tmpdir(), "pagedjs-cli-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	for (const [name, contents] of Object.entries(files)) {
		await writeFile(join(directory, name), contents);
	}
	return directory;
}

/**
 * Serve files over HTTP for one test. A function value handles its own response.
 *
 * @param {TestContext} t
 * @param {Object<string, (string|RequestListener)>} files - By filename.
 * @returns {Promise<string>} Base URL with a trailing slash.
 */
export async function serve(t, files) {
	const server = createServer((request, response) => {
		const file = files[request.url.slice(1)];
		if (typeof file === "function") {
			file(request, response);
			return;
		}
		if (file === undefined) response.statusCode = 404;
		response.setHeader("Content-Type", TYPES[extname(request.url)] ?? "text/plain");
		response.end(file ?? "Not found");
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	return `http://127.0.0.1:${server.address().port}/`;
}

/**
 * Read the parts of a PDF that the tests compare.
 *
 * @param {Buffer} bytes
 * @returns {Promise<{info: object, tagged: boolean, outline: string[], pages: Array<{width: number, height: number, text: string, links: object[]}>}>}
 */
export async function readPDF(bytes) {
	const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
	const pdf = await task.promise;
	const pages = [];
	for (let number = 1; number <= pdf.numPages; number++) {
		const page = await pdf.getPage(number);
		const [, , width, height] = page.view;
		const { items } = await page.getTextContent();
		pages.push({
			width,
			height,
			text: items.map((item) => item.str).join(" ").replace(/\s+/g, " ").trim(),
			links: await page.getAnnotations(),
		});
	}
	const { info } = await pdf.getMetadata();
	const outline = (await pdf.getOutline() ?? []).map(({ title }) => title);
	const tagged = Boolean((await pdf.getMarkInfo())?.Marked);
	await task.destroy();
	return { info, tagged, outline, pages };
}
