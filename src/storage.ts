import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

export const limit = 4 * 1024 * 1024
type Warn = () => void

// Only fixed app paths or names listed by the directory itself. Never follow a
// transcript-supplied path or a symlink (including a link higher in the tree).
export function local(home: string, ...segments: string[]) {
  const base = realpathSync(home)
  let path = base
  for (const segment of segments) {
    path = join(path, segment)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw Error()
  }
  if (relative(base, resolve(path)).startsWith('..') || realpathSync(path) !== path) throw Error()
  return path
}

export function* files(home: string, roots: string[], depth: number, warn: Warn): Generator<string> {
  try {
    const dir = local(home, ...roots)
    if (!dir) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.jsonl')) yield join(dir, entry.name)
      if (depth && entry.isDirectory()) yield* files(home, [...roots, entry.name], depth - 1, warn)
    }
  } catch { warn() }
}

// Buffer only one record. Skip oversized lines before UTF-8 conversion or JSON.parse.
// Limit reads to the size when opened, even if an agent keeps appending.
export function lines(path: string, warn: Warn, handle: (row: Record<string, any>) => void, index = false) {
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw Error()
    let remaining = stat.size, size = 0
    const parts: Buffer[] = []
    function flush() {
      if (size > limit) warn()
      else if (size > 0) {
        try {
          const value = JSON.parse(Buffer.concat(parts, size).toString())
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error()
          handle(value)
        } catch { warn() }
      }
      parts.length = size = 0
    }
    while (remaining > 0) {
      const buf = Buffer.allocUnsafe(Math.min(remaining, 64 * 1024))
      const read = readSync(fd, buf)
      if (!read) break
      remaining -= read
      let pos = 0
      while (pos < read) {
        let end = index ? -1 : buf.indexOf(10, pos)
        if (end < 0 || end > read) end = read
        size += end - pos
        if (size <= limit) parts.push(buf.subarray(pos, end))
        if (end < read) flush()
        pos = end + 1
      }
    }
    flush()
  } catch { warn() }
  finally { if (fd !== undefined) closeSync(fd) }
}

export function database(path: string, read: (db: DatabaseSync) => void) {
  // A normal "read-only" SQLite open can create missing WAL/SHM sidecars.
  const sidecar = (suffix: string) => {
    const s = lstatSync(path + suffix, { throwIfNoEntry: false })
    if (s && !s.isFile()) throw Error()
    return s
  }
  const wal = sidecar('-wal'), shm = sidecar('-shm')
  if ((wal && !shm) || sidecar('-journal')) throw Error()
  const url = pathToFileURL(path)
  if (!wal) url.searchParams.set('immutable', '1')
  const db = new DatabaseSync(url.href, { readOnly: true, limits: { length: limit * 2 } })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN')
    read(db)
  } finally { db.close() }
}
