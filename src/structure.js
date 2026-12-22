import { PdfArray, PdfDict, PdfRef } from "@libpdf/core";

/** @import { PDF } from "@libpdf/core" */

/**
 * Collect the alternative text in a tagged PDF.
 *
 * @param {PDF} pdf
 * @returns {Map<string, Set<string>>} Alternative texts by the reference of the
 *   page that shows them, such as `2 0 R`.
 */
export function readAlternatives(pdf) {
	const resolve = (ref) => pdf.getObject(ref);
	const alternatives = new Map();
	const root = pdf.getCatalog().getDict("StructTreeRoot", resolve);
	const pending = [root?.get("K", resolve)];
	while (pending.length) {
		const item = pending.pop();
		if (item instanceof PdfRef) {
			pending.push(resolve(item));
		} else if (item instanceof PdfArray) {
			pending.push(...item);
		} else if (item instanceof PdfDict) {
			const page = item.getRef("Pg")?.toString();
			const text = item.getString("Alt", resolve)?.asString();
			if (page && text) {
				if (!alternatives.has(page)) alternatives.set(page, new Set());
				alternatives.get(page).add(text.replace(/\s+/g, " ").trim());
			}
			pending.push(item.get("K", resolve));
		}
	}
	return alternatives;
}
