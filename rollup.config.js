import { readFile } from "node:fs/promises";
import { nodeResolve } from "@rollup/plugin-node-resolve";

const manifest = new URL("../package.json", import.meta.resolve("pagedjs"));
const { version } = JSON.parse(await readFile(manifest, "utf8"));

export default {
	input: "./src/browser.js",
	output: {
		name: "Paged",
		file: "./dist/browser.js",
		format: "iife",
		banner: `/*! @license Paged.js v${version} | MIT | https://pagedjs.org */`,
	},
	plugins: [nodeResolve({ browser: true })],
	onwarn(warning, warn) {
		// Rollup would otherwise leave a missing dependency as an unusable global.
		if (warning.code === "UNRESOLVED_IMPORT") throw new Error(warning.message);
		warn(warning);
	},
};
