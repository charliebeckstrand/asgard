import base from '../../tsup.config.js'

export default {
	...base,
	entry: {
		fixtures: 'src/fixtures.ts',
		containers: 'src/containers.ts',
		config: 'src/config.ts',
		env: 'src/env.ts',
	},
}
