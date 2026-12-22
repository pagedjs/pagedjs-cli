#!/usr/bin/env node
import { Command, InvalidArgumentError } from "commander";
import { writeFile } from "node:fs/promises";
import Printer from "./printer.js";

const program = new Command();
program
	.name("pagedjs-cli")
	.description("Print an HTML document to PDF with Paged.js")
	.argument("<input>", "HTML/XHTML file or URL")
	.option("-o, --output <file>", "Write the PDF to a file (defaults to stdout)")
	.option("--style <style>", "Add a CSS stylesheet (repeatable)", collect, [])
	.option("--additional-script <script>", "Add a JavaScript file before rendering (repeatable)", collect, [])
	.option("-t, --timeout <ms>", "Maximum render time in milliseconds (0 disables the timeout)", timeout, 0)
	.option("--claim-pdf-ua", "Declare that the PDF conforms to PDF/UA-1, once you have checked that it does")
	.parse();

function collect(value, previous) {
	return [...previous, value];
}

function timeout(value) {
	const milliseconds = Number(value);
	if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) {
		throw new InvalidArgumentError("Timeout must be a nonnegative integer");
	}
	return milliseconds;
}

function writeOutput(bytes) {
	return new Promise((resolve, reject) => {
		// A reader that closes the pipe early causes an error event as well as a failed write.
		process.stdout.on("error", reject);
		process.stdout.write(bytes, (error) => error ? reject(error) : resolve());
	});
}

const [input] = program.args;
const options = program.opts();
const printer = new Printer({
	styles: options.style,
	additionalScripts: options.additionalScript,
	timeout: options.timeout,
	claimPdfUA: options.claimPdfUa,
});

// PDF bytes can go to stdout, so every message goes to stderr.
printer.on("loading", (url) => console.error(`Loading ${url}`));
printer.on("rendered", (pages) => console.error(`Rendered ${pages} ${pages === 1 ? "page" : "pages"}`));
printer.on("warning", (message) => console.error(`Warning: ${message}`));

try {
	const pdf = await printer.pdf(input);
	if (options.output) {
		await writeFile(options.output, pdf);
		console.error(`Saved ${options.output}`);
	} else {
		await writeOutput(pdf);
	}
} catch (error) {
	console.error(`Error: ${error.message}`);
	process.exitCode = 1;
}
