import type { App } from '../app.ts'
import { vinylRoutes } from './routes.ts'
import { deleteVinyl, exportRecords, listFolders } from './vinyl.ts'

export const vinyl: App = {
	name: 'vinyl',
	routes: vinylRoutes,
	async exportData(userId) {
		const [folders, records] = await Promise.all([listFolders(userId), exportRecords(userId)])

		return { folders, records }
	},
	deleteData: deleteVinyl,
}
