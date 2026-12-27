// Three paths didn't start with their app's name until 2026-12-27, and Midgard
// still calls them. Once it doesn't, delete this file and Bifrost's rules for them.
const MOVED = [
	['/api/trips', '/api/places/trips'],
	['/api/predictions', '/api/picks'],
	['/api/games/numbers', '/api/numbers'],
] as const

/** The path that answers `path` now. */
export function currentPath(path: string): string {
	for (const [old, current] of MOVED) {
		if (path === old || path.startsWith(`${old}/`)) return current + path.slice(old.length)
	}

	return path
}
