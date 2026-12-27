/**
 * A piece of SQL and the values bound to it. Fragments nest: interpolating one
 * into `sql` splices its text and values in place, so placeholders are numbered
 * once, when the query text is read, never rewritten.
 */
export class SqlFragment {
	readonly strings: readonly string[]
	readonly values: readonly unknown[]

	constructor(strings: readonly string[], values: readonly unknown[]) {
		this.strings = strings
		this.values = values
	}

	/** The query text, with `$1`, `$2`, … in place of each value. */
	get text(): string {
		return this.strings.reduce((query, part, i) => `${query}$${i}${part}`)
	}
}

/**
 * Tagged template that turns every interpolation into a bound value, except a
 * `SqlFragment`, which is spliced in as SQL. An empty `` sql`` `` adds nothing.
 */
export function sql(strings: TemplateStringsArray, ...params: unknown[]): SqlFragment {
	const parts = [strings[0]]

	const values: unknown[] = []

	for (const [i, param] of params.entries()) {
		if (param instanceof SqlFragment) {
			parts[parts.length - 1] += param.strings[0]

			parts.push(...param.strings.slice(1))

			values.push(...param.values)

			parts[parts.length - 1] += strings[i + 1]
		} else {
			parts.push(strings[i + 1])

			values.push(param)
		}
	}

	return new SqlFragment(parts, values)
}

/** Binds a value as JSON text. node-postgres would send an array as a Postgres array. */
sql.json = function json(value: unknown): SqlFragment {
	return new SqlFragment(['', ''], [JSON.stringify(value)])
}
