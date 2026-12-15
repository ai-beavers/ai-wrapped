import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { constants as zstd, createZstdDecompress } from 'node:zlib'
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

export function* files(home: string, roots: string[], depth: number, warn: Warn, archives = false): Generator<string> {
  try {
    const dir = local(home, ...roots)
    if (!dir) return
    const entries = readdirSync(dir, { withFileTypes: true })
    const plain = new Set(entries.filter(e => e.isFile() && e.name.endsWith('.jsonl')).map(e => e.name))
    for (const entry of entries) {
      if (plain.has(entry.name) || (archives && entry.isFile() && entry.name.endsWith('.jsonl.zst')
        && !plain.has(entry.name.slice(0, -4)))) yield join(dir, entry.name)
      if (depth && entry.isDirectory()) yield* files(home, [...roots, entry.name], depth - 1, warn, archives)
    }
  } catch { warn() }
}

type Handle = (row: Record<string, any>) => void
const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const chunkSize = 64 * 1024

function fileSize(fd: number) {
  const stat = fstatSync(fd)
  if (!stat.isFile()) throw Error()
  return stat.size
}

function* chunks(fd: number, size: number, offset = 0) {
  while (offset < size) {
    const buf = Buffer.allocUnsafe(Math.min(size - offset, chunkSize))
    const n = readSync(fd, buf, 0, buf.length, offset)
    if (!n) throw Error()
    offset += n
    yield buf.subarray(0, n)
  }
}

// Skip oversized records before decoding. A UTF-8 character may span chunks.
function records(warn: Warn, handle: Handle, index = false) {
  let size = 0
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
  function push(buf: Buffer) {
    let pos = 0
    while (pos < buf.length) {
      const newline = index ? -1 : buf.indexOf(10, pos)
      const end = newline < 0 ? buf.length : newline
      size += end - pos
      if (size <= limit) parts.push(buf.subarray(pos, end))
      if (newline >= 0) flush()
      pos = end + 1
    }
  }
  return { push, flush }
}

export function lines(path: string, warn: Warn, handle: Handle, index = false) {
  let fd: number | undefined
  try {
    fd = openSync(path, flags)
    const rows = records(warn, handle, index)
    for (const buf of chunks(fd, fileSize(fd))) rows.push(buf)
    rows.flush()
  } catch { warn() }
  finally { if (fd !== undefined) closeSync(fd) }
}

export async function rolloutLines(path: string, warn: Warn, handle: Handle) {
  if (!path.endsWith('.zst')) return lines(path, warn, handle)
  let fd: number | undefined
  try {
    fd = openSync(path, flags)
    const size = fileSize(fd)
    const rows = records(warn, handle)
    let offset = 0
    // Node can stop at the first Zstd frame even when more share its last
    // input chunk. Resume at the consumed byte count, keeping partial lines.
    while (offset < size) {
      const decoder = createZstdDecompress({ chunkSize, params: { [zstd.ZSTD_d_windowLogMax]: 26 } })
      try {
        await pipeline(chunks(fd, size, offset), decoder, async stream => {
          for await (const chunk of stream) rows.push(chunk)
        })
      } catch (error) {
        // A completed frame can abort the upstream read-ahead.
        const code = (error as NodeJS.ErrnoException).code
        if (!decoder.readableEnded || (code !== 'ABORT_ERR' && code !== 'ERR_STREAM_PREMATURE_CLOSE')) throw error
      }
      if (!decoder.bytesWritten) throw Error()
      offset += decoder.bytesWritten
    }
    rows.flush()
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
