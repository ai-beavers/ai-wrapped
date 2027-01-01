import { homedir } from 'node:os'
import { recapEnd } from './period.js'
import { scan } from './stats.js'

const args = process.argv.slice(2)
if (args.length > 1 || (args.length && args[0] !== '--words')) {
  console.error('Usage: node dist/cli.js [--words]')
  process.exitCode = 2
} else {
  try {
    console.log(JSON.stringify(await scan(homedir(), args[0] === '--words', recapEnd())))
  } catch {
    console.error('Could not read local usage.')
    process.exitCode = 1
  }
}
