import { packager } from '@electron/packager'
import { flipFuses, FuseVersion, FuseV1Options as Fuse } from '@electron/fuses'
import { join } from 'node:path'
import pkg from '../package.json' with { type: 'json' }

const [output] = await packager({
  dir: '.', out: 'artifacts', overwrite: true,
  icon: process.platform === "darwin" ? "scripts/icon.icns" : undefined,
  name: pkg.productName, appBundleId: 'com.ai-beavers.ai-wrapped',
  electronVersion: pkg.devDependencies.electron, asar: true, prune: false,
  ignore: path => !!path && (!/^\/(?:package\.json$|dist(?:\/|$))/.test(path) || path === '/dist/cli.js')
})
const mac = process.platform === 'darwin'
const suffix = mac ? '.app' : process.platform === 'win32' ? '.exe' : ''
await flipFuses(join(output, pkg.productName + suffix), {
  version: FuseVersion.V1,
  resetAdHocDarwinSignature: mac,
  [Fuse.RunAsNode]: false,
  [Fuse.EnableNodeOptionsEnvironmentVariable]: false,
  [Fuse.EnableNodeCliInspectArguments]: false,
  [Fuse.EnableEmbeddedAsarIntegrityValidation]: mac || process.platform === 'win32',
  [Fuse.OnlyLoadAppFromAsar]: true,
  [Fuse.GrantFileProtocolExtraPrivileges]: false
})
console.log(output)
