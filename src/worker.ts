import { parentPort, workerData } from 'node:worker_threads'
import { scan } from './stats.js'

parentPort!.postMessage(await scan(workerData.home, workerData.words, new Date(), true))
