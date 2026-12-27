import { serviceLogger } from 'grid/log'
import { environment } from './env.js'

export const logger = serviceLogger('bifrost', environment)
