import { createRoute, z } from '@hono/zod-openapi'
import { createRouter, errorResponse, jsonRequest, jsonResponse } from 'grid'
import { requireRole, requireUser, type UserEnv } from '../../middleware/user.ts'
import {
	listPublicFolders,
	listPublicRecords,
	listPublicTracks,
	readPublicRecord,
} from './public.ts'
import {
	CollectionDraftSchema,
	CollectionSchema,
	FolderDraftSchema,
	FolderListSchema,
	FolderOrderSchema,
	FolderSchema,
	ImportedVinylSchema,
	ImportVinylSchema,
	MAX_FOLDERS,
	MAX_RECORDS,
	MAX_SNAPSHOTS,
	MoveVinylSchema,
	NewFolderSchema,
	NewVinylRecordSchema,
	PublicVinylListSchema,
	PublicVinylRecordSchema,
	RemoveVinylSchema,
	SnapshotListSchema,
	SnapshotSchema,
	TracksDraftSchema,
	TracksListSchema,
	VinylDraftSchema,
	VinylListSchema,
	VinylRecordSchema,
} from './schemas.ts'
import {
	addFolder,
	addRecord,
	addRecords,
	listFolders,
	listRecords,
	listSnapshots,
	listTracks,
	moveRecords,
	orderFolders,
	readCollection,
	readRecord,
	removeFolder,
	removeRecords,
	removeSnapshot,
	renameFolder,
	restoreSnapshot,
	takeSnapshot,
	updateCollection,
	updateRecord,
	updateTracks,
} from './vinyl.ts'

const tags = ['Vinyl']

const idParams = (of: string) =>
	z.object({ id: z.uuid('`id` must be an id.').openapi({ description: `The id of the ${of}` }) })

const notSignedIn = errorResponse('Not signed in')

const notAllowed = errorResponse('No user role, or email not verified')

const noRecord = errorResponse('No record with that id (`record-not-found`)')

const noFolder = errorResponse('No folder with that id (`folder-not-found`)')

const noSnapshot = errorResponse('No snapshot with that id (`snapshot-not-found`)')

const noRoom = (added: 'it' | 'them') =>
	errorResponse(
		`A user keeps at most ${MAX_RECORDS} records (\`too-many-records\`), no room is left for ${added} (\`too-many-photos\`, \`too-much-data\`), or a photo is no longer available (\`photo-missing\`)`,
	)

const noCollection = errorResponse('No public collection with that id (`collection-not-found`)')

const readCollectionRoute = createRoute({
	method: 'get',
	path: '/collection',
	tags,
	summary: 'Get how others reach your collection',
	responses: {
		200: jsonResponse(CollectionSchema, 'Collection'),
		401: notSignedIn,
	},
})

const updateCollectionRoute = createRoute({
	method: 'put',
	path: '/collection',
	tags,
	summary: 'Make your collection public or private',
	middleware: [requireRole('user')] as const,
	request: { body: jsonRequest(CollectionDraftSchema) },
	responses: {
		200: jsonResponse(CollectionSchema, 'Collection'),
		401: notSignedIn,
		403: notAllowed,
	},
})

const listPublicRecordsRoute = createRoute({
	method: 'get',
	path: '/collections/{id}/records',
	tags,
	summary: 'List the records of a public collection',
	description: 'Needs no session. Newest added first, without their tracks.',
	request: { params: idParams('collection') },
	responses: {
		200: jsonResponse(PublicVinylListSchema, 'Records'),
		404: noCollection,
	},
})

const listPublicTracksRoute = createRoute({
	method: 'get',
	path: '/collections/{id}/tracks',
	tags,
	summary: 'List the tracks of a public collection',
	description: 'Needs no session. Those of each record that keeps any.',
	request: { params: idParams('collection') },
	responses: {
		200: jsonResponse(TracksListSchema, 'Tracks'),
		404: noCollection,
	},
})

const listPublicFoldersRoute = createRoute({
	method: 'get',
	path: '/collections/{id}/folders',
	tags,
	summary: 'List the folders of a public collection',
	description: 'Needs no session. In the order its owner put them.',
	request: { params: idParams('collection') },
	responses: {
		200: jsonResponse(FolderListSchema, 'Folders'),
		404: noCollection,
	},
})

const readPublicRecordRoute = createRoute({
	method: 'get',
	path: '/collections/{id}/records/{recordId}',
	tags,
	summary: 'Get a record of a public collection',
	description: 'Needs no session. With its tracks.',
	request: {
		params: idParams('collection').extend({
			recordId: z
				.uuid('`recordId` must be an id.')
				.openapi({ description: 'The id of the record' }),
		}),
	},
	responses: {
		200: jsonResponse(PublicVinylRecordSchema, 'Record'),
		404: errorResponse(
			'No record with that id (`record-not-found`), or no public collection (`collection-not-found`)',
		),
	},
})

const listFoldersRoute = createRoute({
	method: 'get',
	path: '/folders',
	tags,
	summary: 'List your folders',
	description: 'In the order you put them.',
	responses: {
		200: jsonResponse(FolderListSchema, 'Folders'),
		401: notSignedIn,
	},
})

const addFolderRoute = createRoute({
	method: 'post',
	path: '/folders',
	tags,
	summary: 'Add a folder',
	description: 'It comes after the others. `recordIds` move into it in the same change.',
	middleware: [requireRole('user')] as const,
	request: { body: jsonRequest(NewFolderSchema) },
	responses: {
		201: jsonResponse(FolderSchema, 'Folder added'),
		400: errorResponse('Invalid folder'),
		401: notSignedIn,
		403: notAllowed,
		409: errorResponse(`Already keeping ${MAX_FOLDERS} folders (\`too-many-folders\`)`),
	},
})

const orderFoldersRoute = createRoute({
	method: 'put',
	path: '/folders/order',
	tags,
	summary: 'Order your folders',
	description: 'A folder that the order leaves out comes last.',
	middleware: [requireRole('user')] as const,
	request: { body: jsonRequest(FolderOrderSchema) },
	responses: {
		200: jsonResponse(FolderListSchema, 'Folders ordered'),
		400: errorResponse('Invalid order'),
		401: notSignedIn,
		403: notAllowed,
	},
})

const renameFolderRoute = createRoute({
	method: 'put',
	path: '/folders/{id}',
	tags,
	summary: 'Rename a folder',
	middleware: [requireRole('user')] as const,
	request: { params: idParams('folder'), body: jsonRequest(FolderDraftSchema) },
	responses: {
		200: jsonResponse(FolderSchema, 'Folder renamed'),
		400: errorResponse('Invalid folder'),
		401: notSignedIn,
		403: notAllowed,
		404: noFolder,
	},
})

const removeFolderRoute = createRoute({
	method: 'delete',
	path: '/folders/{id}',
	tags,
	summary: 'Remove a folder',
	description: 'Its records stay, in no folder.',
	middleware: [requireRole('user')] as const,
	request: { params: idParams('folder') },
	responses: {
		204: { description: 'Folder removed' },
		401: notSignedIn,
		403: notAllowed,
		404: noFolder,
	},
})

const listSnapshotsRoute = createRoute({
	method: 'get',
	path: '/snapshots',
	tags,
	summary: 'List your snapshots',
	description: 'Newest first.',
	responses: {
		200: jsonResponse(SnapshotListSchema, 'Snapshots'),
		401: notSignedIn,
	},
})

const takeSnapshotRoute = createRoute({
	method: 'post',
	path: '/snapshots',
	tags,
	summary: 'Take a snapshot of your collection',
	description: `Every record and folder as it is. The newest ${MAX_SNAPSHOTS} stay.`,
	middleware: [requireRole('user')] as const,
	responses: {
		201: jsonResponse(SnapshotSchema, 'Snapshot taken'),
		401: notSignedIn,
		403: notAllowed,
	},
})

const restoreSnapshotRoute = createRoute({
	method: 'post',
	path: '/snapshots/{id}/restore',
	tags,
	summary: 'Restore a snapshot',
	description:
		'Replaces every record and folder with those of the snapshot, all in one change. Answers a snapshot of what it replaced, to go back to.',
	middleware: [requireRole('user')] as const,
	request: { params: idParams('snapshot') },
	responses: {
		200: jsonResponse(SnapshotSchema, 'Snapshot of the collection from before'),
		401: notSignedIn,
		403: notAllowed,
		404: noSnapshot,
	},
})

const removeSnapshotRoute = createRoute({
	method: 'delete',
	path: '/snapshots/{id}',
	tags,
	summary: 'Remove a snapshot',
	middleware: [requireRole('user')] as const,
	request: { params: idParams('snapshot') },
	responses: {
		204: { description: 'Snapshot removed' },
		401: notSignedIn,
		403: notAllowed,
		404: noSnapshot,
	},
})

const listRecordsRoute = createRoute({
	method: 'get',
	path: '/',
	tags,
	summary: 'List your records',
	description: 'Newest added first, without their tracks.',
	responses: {
		200: jsonResponse(VinylListSchema, 'Records'),
		401: notSignedIn,
	},
})

const listTracksRoute = createRoute({
	method: 'get',
	path: '/tracks',
	tags,
	summary: 'List the tracks of your records',
	description: 'Those of each record that keeps any, so an app can show a record whole at once.',
	responses: {
		200: jsonResponse(TracksListSchema, 'Tracks'),
		401: notSignedIn,
	},
})

const addRecordRoute = createRoute({
	method: 'post',
	path: '/',
	tags,
	summary: 'Add a record',
	middleware: [requireRole('user')] as const,
	request: { body: jsonRequest(NewVinylRecordSchema) },
	responses: {
		201: jsonResponse(VinylRecordSchema, 'Record added'),
		400: errorResponse('Invalid record, or another user’s photo (`photo-not-yours`)'),
		401: notSignedIn,
		403: notAllowed,
		404: noFolder,
		409: noRoom('it'),
	},
})

const importRecordsRoute = createRoute({
	method: 'post',
	path: '/import',
	tags,
	summary: 'Add records from another collection',
	description: 'All in one change: a refused import adds none.',
	middleware: [requireRole('user')] as const,
	request: { body: jsonRequest(ImportVinylSchema) },
	responses: {
		201: jsonResponse(ImportedVinylSchema, 'Records added'),
		400: errorResponse('Invalid record, or another user’s photo (`photo-not-yours`)'),
		401: notSignedIn,
		403: notAllowed,
		404: noFolder,
		409: noRoom('them'),
	},
})

const moveRecordsRoute = createRoute({
	method: 'post',
	path: '/move',
	tags,
	summary: 'Move records to a folder',
	description: 'All in one change.',
	middleware: [requireRole('user')] as const,
	request: { body: jsonRequest(MoveVinylSchema) },
	responses: {
		204: { description: 'Records moved' },
		400: errorResponse('Invalid ids'),
		401: notSignedIn,
		403: notAllowed,
		404: noFolder,
	},
})

const removeRecordsRoute = createRoute({
	method: 'post',
	path: '/remove',
	tags,
	summary: 'Remove records',
	description: 'All in one change. Their photos are deleted.',
	middleware: [requireRole('user')] as const,
	request: { body: jsonRequest(RemoveVinylSchema) },
	responses: {
		204: { description: 'Records removed' },
		400: errorResponse('Invalid ids'),
		401: notSignedIn,
		403: notAllowed,
	},
})

const readRecordRoute = createRoute({
	method: 'get',
	path: '/{id}',
	tags,
	summary: 'Get a record',
	description: 'With its tracks.',
	request: { params: idParams('record') },
	responses: {
		200: jsonResponse(VinylRecordSchema, 'Record'),
		401: notSignedIn,
		404: noRecord,
	},
})

const updateRecordRoute = createRoute({
	method: 'put',
	path: '/{id}',
	tags,
	summary: 'Replace a record',
	description: 'Keeps its id, its folder and when it was added.',
	middleware: [requireRole('user')] as const,
	request: { params: idParams('record'), body: jsonRequest(VinylDraftSchema) },
	responses: {
		200: jsonResponse(VinylRecordSchema, 'Record replaced'),
		400: errorResponse('Invalid record, or another user’s photo (`photo-not-yours`)'),
		401: notSignedIn,
		403: notAllowed,
		404: noRecord,
		409: errorResponse(
			'A photo is no longer available (`photo-missing`), or no room is left for it (`too-many-photos`, `too-much-data`)',
		),
	},
})

const updateTracksRoute = createRoute({
	method: 'put',
	path: '/{id}/tracks',
	tags,
	summary: 'Replace the tracks of a record',
	description: 'Keeps every other field, so it can’t undo an edit made in between.',
	middleware: [requireRole('user')] as const,
	request: { params: idParams('record'), body: jsonRequest(TracksDraftSchema) },
	responses: {
		204: { description: 'Tracks replaced' },
		400: errorResponse('Invalid tracks'),
		401: notSignedIn,
		403: notAllowed,
		404: noRecord,
		409: errorResponse('No room is left for them (`too-much-data`)'),
	},
})

const vinylRoutes = createRouter<UserEnv>()

// The collection, the folders, the snapshots and the tracks come before
// `/vinyl/{id}`, which would take their paths for an id.
vinylRoutes.openapi(readCollectionRoute, async (c) => {
	return c.json(await readCollection(requireUser(c).id), 200)
})

vinylRoutes.openapi(updateCollectionRoute, async (c) => {
	return c.json(await updateCollection(requireUser(c).id, c.req.valid('json')), 200)
})

vinylRoutes.openapi(listPublicRecordsRoute, async (c) => {
	return c.json(await listPublicRecords(c.req.valid('param').id), 200)
})

vinylRoutes.openapi(listPublicTracksRoute, async (c) => {
	return c.json(await listPublicTracks(c.req.valid('param').id), 200)
})

vinylRoutes.openapi(listPublicFoldersRoute, async (c) => {
	return c.json(await listPublicFolders(c.req.valid('param').id), 200)
})

vinylRoutes.openapi(readPublicRecordRoute, async (c) => {
	const { id, recordId } = c.req.valid('param')

	return c.json(await readPublicRecord(id, recordId), 200)
})

vinylRoutes.openapi(listFoldersRoute, async (c) => {
	return c.json(await listFolders(requireUser(c).id), 200)
})

vinylRoutes.openapi(addFolderRoute, async (c) => {
	return c.json(await addFolder(requireUser(c).id, c.req.valid('json')), 201)
})

vinylRoutes.openapi(orderFoldersRoute, async (c) => {
	return c.json(await orderFolders(requireUser(c).id, c.req.valid('json').ids), 200)
})

vinylRoutes.openapi(renameFolderRoute, async (c) => {
	const { id } = c.req.valid('param')

	return c.json(await renameFolder(requireUser(c).id, id, c.req.valid('json').name), 200)
})

vinylRoutes.openapi(removeFolderRoute, async (c) => {
	await removeFolder(requireUser(c).id, c.req.valid('param').id)

	return c.body(null, 204)
})

vinylRoutes.openapi(listSnapshotsRoute, async (c) => {
	return c.json(await listSnapshots(requireUser(c).id), 200)
})

vinylRoutes.openapi(takeSnapshotRoute, async (c) => {
	return c.json(await takeSnapshot(requireUser(c).id), 201)
})

vinylRoutes.openapi(restoreSnapshotRoute, async (c) => {
	return c.json(await restoreSnapshot(requireUser(c).id, c.req.valid('param').id), 200)
})

vinylRoutes.openapi(removeSnapshotRoute, async (c) => {
	await removeSnapshot(requireUser(c).id, c.req.valid('param').id)

	return c.body(null, 204)
})

vinylRoutes.openapi(listRecordsRoute, async (c) => {
	return c.json(await listRecords(requireUser(c).id), 200)
})

vinylRoutes.openapi(listTracksRoute, async (c) => {
	return c.json(await listTracks(requireUser(c).id), 200)
})

vinylRoutes.openapi(addRecordRoute, async (c) => {
	return c.json(await addRecord(requireUser(c).id, c.req.valid('json')), 201)
})

vinylRoutes.openapi(importRecordsRoute, async (c) => {
	const ids = await addRecords(requireUser(c).id, c.req.valid('json').records)

	return c.json({ ids }, 201)
})

vinylRoutes.openapi(moveRecordsRoute, async (c) => {
	const { ids, folderId } = c.req.valid('json')

	await moveRecords(requireUser(c).id, ids, folderId)

	return c.body(null, 204)
})

vinylRoutes.openapi(removeRecordsRoute, async (c) => {
	await removeRecords(requireUser(c).id, c.req.valid('json').ids)

	return c.body(null, 204)
})

vinylRoutes.openapi(readRecordRoute, async (c) => {
	return c.json(await readRecord(requireUser(c).id, c.req.valid('param').id), 200)
})

vinylRoutes.openapi(updateRecordRoute, async (c) => {
	const { id } = c.req.valid('param')

	return c.json(await updateRecord(requireUser(c).id, id, c.req.valid('json')), 200)
})

vinylRoutes.openapi(updateTracksRoute, async (c) => {
	await updateTracks(requireUser(c).id, c.req.valid('param').id, c.req.valid('json').tracks)

	return c.body(null, 204)
})

export { vinylRoutes }
