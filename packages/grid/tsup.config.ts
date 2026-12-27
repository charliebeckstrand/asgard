import base from '../../tsup.config.js'

export default {
	...base,
	entry: {
		index: 'src/index.ts',
		log: 'src/entry/log.ts',
		middleware: 'src/entry/middleware.ts',
		environment: 'src/entry/environment.ts',
		manifest: 'src/entry/manifest.ts',
		'server-lifecycle': 'src/entry/server-lifecycle.ts',
	},
}
