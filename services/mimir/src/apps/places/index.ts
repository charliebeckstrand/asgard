import { createRouter } from 'grid'
import type { UserEnv } from '../../middleware/user.ts'
import type { App } from '../app.ts'
import { listPlaces } from './places.ts'
import { placesRoutes } from './routes/places.ts'
import { tripsRoutes } from './routes/trips.ts'
import { listTrips } from './trips.ts'

export const places: App = {
	name: 'places',
	routes: createRouter<UserEnv>().route('/', placesRoutes).route('/', tripsRoutes),
	async exportData(userId) {
		const [places, trips] = await Promise.all([listPlaces(userId), listTrips(userId)])

		return { places, trips }
	},
}
