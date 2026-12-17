import { isAbsolute, resolve } from 'node:path'
import type { ConnectionConfig } from '../../shared/protocol'
import { openMysql } from './mysql'
import { openPostgres } from './postgres'
import { openSqlite } from './sqlite'
import type { Session } from './types'

export type { Session } from './types'

export function sqlitePath(file: string, folder: string | null): string {
  const f = file.replace(/^~(?=\/)/, process.env.HOME ?? '~')
  return isAbsolute(f) || !folder ? f : resolve(folder, f)
}

/** `folder` = Projektordner, gegen den relative SQLite-Pfade aufgelöst werden. */
export async function openSession(
  config: ConnectionConfig,
  password: string,
  folder: string | null,
): Promise<Session> {
  const opts = {
    host: config.host || 'localhost',
    port: config.port,
    database: config.database,
    user: config.user,
    password,
    file: sqlitePath(config.file, folder),
    readOnly: config.readOnly,
  }
  switch (config.dialect) {
    case 'postgres':
      return openPostgres({ ...opts, port: opts.port || 5432 })
    case 'mysql':
      return openMysql({ ...opts, port: opts.port || 3306 })
    case 'sqlite':
      return openSqlite(opts)
  }
}
