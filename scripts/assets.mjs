import { copyFile, mkdir, readdir, rm } from 'node:fs/promises'

await mkdir('dist/ui', { recursive: true })
const assets = await readdir('src/ui')
for (const name of assets) {
  if (/\.(css|html|png|svg)$/.test(name)) {
    await copyFile('src/ui/' + name, 'dist/ui/' + name)
  }
}
// An optional local wallpaper must never linger in a later public build.
if (!assets.includes('hillside.png')) await rm('dist/ui/hillside.png', { force: true })
