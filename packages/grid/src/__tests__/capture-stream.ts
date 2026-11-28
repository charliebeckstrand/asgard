import { Writable } from 'node:stream'

/** A destination for a pino logger that keeps each line it writes. */
export class CaptureStream extends Writable {
	chunks: string[] = []

	override _write(chunk: Buffer | string, _enc: BufferEncoding, cb: () => void) {
		this.chunks.push(chunk.toString())

		cb()
	}

	/** Each line written so far, parsed. */
	lines(): Array<Record<string, unknown>> {
		return this.chunks
			.flatMap((c) => c.split('\n'))
			.filter(Boolean)
			.map((line) => JSON.parse(line) as Record<string, unknown>)
	}
}

/** Waits for the writes already queued to reach the stream. */
export function flush() {
	return new Promise((resolve) => setImmediate(resolve))
}
