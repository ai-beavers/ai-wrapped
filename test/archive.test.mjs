import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import * as storage from '../dist/storage.js'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'wrapped-archive-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const rows = []
  let warnings = 0
  const warn = () => warnings++
  const write = (name, data) => writeFileSync(join(home, name), data)
  const list = (archives = true) => [...storage.files(home, [], 0, warn, archives)]
  async function read() {
    for (const file of list()) await storage.rolloutLines(file, warn, row => rows.push(row.id))
    return { rows: rows.sort(), warnings }
  }
  return { home, write, read, list }
}

test('Codex discovers compressed rollouts and prefers a matching plain log', async t => {
  const { home, write, list, read } = fixture(t)
  write('a.jsonl', '{"id":"plain"}')
  write('a.jsonl.zst', zstdCompressSync('{"id":"stale"}'))
  write('b.jsonl.zst', zstdCompressSync('{"id":"archive"}'))
  symlinkSync(join(home, 'b.jsonl.zst'), join(home, 'link.jsonl.zst'))
  assert.deepEqual(list(false).map(p => basename(p)), ['a.jsonl'])
  assert.deepEqual(list().map(p => basename(p)).sort(), ['a.jsonl','b.jsonl.zst'])
  assert.deepEqual(await read(), { rows: ['archive','plain'], warnings: 0 })
})

test('compressed frames span records and recover after oversized and corrupt input', async t => {
  const { write, read } = fixture(t)
  write('a.jsonl.zst', Buffer.concat([
    zstdCompressSync('{"id":"one"}\n{"id":'),
    zstdCompressSync('"two"}\n' + 'x'.repeat(storage.limit + 1) + '\n{"id":"three"}')
  ]))
  write('b.jsonl.zst', 'invalid')
  assert.deepEqual(await read(), { rows: ['one','three','two'], warnings: 2 })
})

test('a later frame can extend beyond the decoder read-ahead buffer', async t => {
  const { write, read } = fixture(t)
  const big = JSON.stringify({ id: 2, pad: randomBytes(512 * 1024).toString('base64') })
  write('large.jsonl.zst', Buffer.concat([
    zstdCompressSync('{"id":1}\n'), zstdCompressSync(big + '\n'), zstdCompressSync('{"id":3}')
  ]))
  assert.deepEqual(await read(), { rows: [1,2,3], warnings: 0 })
})
