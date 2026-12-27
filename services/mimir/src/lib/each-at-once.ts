/** Runs `task` for each item, at most `limit` at once. The first failure starts no more. */
export async function eachAtOnce<T>(
	limit: number,
	items: Iterable<T>,
	task: (item: T) => Promise<unknown>,
): Promise<void> {
	const queue = [...items]

	const worker = async () => {
		for (let item = queue.shift(); item !== undefined; item = queue.shift()) await task(item)
	}

	await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker)).finally(() => {
		queue.length = 0
	})
}
