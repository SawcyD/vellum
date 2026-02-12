/**
 * Reconcile — deep-merge user data against a template/default.
 *
 * Guarantees:
 * - Missing keys are filled from the template.
 * - Existing keys are never overwritten.
 * - Nested objects are recursively reconciled.
 * - Arrays are NOT merged element-by-element; an existing array is kept as-is.
 * - Primitives are kept if present, filled from template if missing.
 */
export function reconcile<T extends object>(data: Partial<T>, template: T): T {
	const result = table.clone(data) as Record<string, unknown>;
	const tmpl = template as unknown as Record<string, unknown>;

	for (const [key, templateValue] of pairs(tmpl)) {
		const existingValue = result[key as string];

		if (existingValue === undefined) {
			// Missing key → copy from template
			if (typeIs(templateValue, "table")) {
				result[key as string] = table.clone(templateValue as object);
			} else {
				result[key as string] = templateValue;
			}
		} else if (
			typeIs(existingValue, "table") &&
			typeIs(templateValue, "table") &&
			!isArray(existingValue) &&
			!isArray(templateValue)
		) {
			// Both are objects (not arrays) → recurse
			result[key as string] = reconcile(
				existingValue as Record<string, unknown>,
				templateValue as Record<string, unknown>,
			);
		}
		// Existing value present (and it's not a nested-object case) → keep it
	}

	return result as unknown as T;
}

/**
 * Quick check if a Lua table is an array (has consecutive integer keys starting at 1).
 */
function isArray(t: unknown): boolean {
	if (!typeIs(t, "table")) return false;
	const tbl = t as Record<string, unknown>;
	// In Luau, arrays have a non-zero length from #
	return (tbl as unknown as defined[]).size() > 0;
}
