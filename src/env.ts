import type { Db } from './db/client'
import type { User } from './db/schema'

export type Env = {
  Bindings: {
    DATABASE_URL: string
    /** Fotoğraflar: `public/` altı sitede yayınlanır, `private/` altı (filigransız orijinaller) yalnızca saklanır. */
    MEDIA: R2Bucket
  }
  Variables: {
    db: Db
    /** Yalnızca /api/admin altında, oturum doğrulandıktan sonra dolu. */
    user: User
    sessionId: number
  }
}
