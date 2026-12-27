import { createHealthRoute } from 'grid'
import { db } from '../lib/db.ts'

export const health = createHealthRoute({ database: db.ping })
