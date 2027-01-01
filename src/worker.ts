import { parentPort, workerData } from 'node:worker_threads'
import { recapEnd } from './period.js'
import { scan } from './stats.js'

parentPort!.postMessage(await scan(workerData.home, workerData.words, recapEnd(), true))
