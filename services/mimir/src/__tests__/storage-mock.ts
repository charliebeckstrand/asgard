// The photo storage with no bucket. Used in vi.mock('../../../lib/storage.ts', …).

/** Signs a key as `read` in photo-keys.ts expects it. */
export const photoUrl = async (key: string) => `https://bucket.test/${key}?signed`

export const deletePhotos = vi.fn(async (_keys: Iterable<string>) => {})

export const keepPhoto = vi.fn(async (_key: string) => true)
