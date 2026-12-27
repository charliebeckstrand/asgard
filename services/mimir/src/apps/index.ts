import type { App } from './app.ts'
import { numbers } from './numbers/index.ts'
import { picks } from './picks/index.ts'
import { places } from './places/index.ts'
import { vinyl } from './vinyl/index.ts'

/** Every app that keeps data here. A new app is a folder beside these, and one entry. */
export const apps: App[] = [places, picks, numbers, vinyl]
