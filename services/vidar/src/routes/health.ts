import { createHealthRoute } from 'grid'
import { db } from '../lib/db.js'

export const health = createHealthRoute({ database: db.ping })
