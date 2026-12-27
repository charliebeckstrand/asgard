import { serviceLogger } from 'grid/log'
import { environment } from './env.ts'

export const logger = serviceLogger('mimir', environment)
