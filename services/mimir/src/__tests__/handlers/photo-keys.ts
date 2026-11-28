// The keys of the user's photos in the bucket, for tests of the handlers that keep them.
// They match the storage mock's `photoUrl`, which signs a key as `https://bucket.test/<key>?signed`.

export const USER = '00000000-0000-4000-8000-000000000001'

/** The key of an upload. */
export const photo = (name: string) => `uploads/${USER}/${name}.jpg`

/** The key the save keeps an upload under. */
export const saved = (name: string) => `users/${USER}/${name}/original.jpg`

/** The key of the view the save writes beside it. */
const view = (name: string) => `users/${USER}/${name}/view.webp`

/** A saved photo as a read answers with it. */
export const read = (name: string) => ({
	key: saved(name),
	url: `https://bucket.test/${view(name)}?signed`,
	originalUrl: `https://bucket.test/${saved(name)}?signed`,
})
