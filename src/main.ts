import { app, dialog } from 'electron'
import { homedir } from 'node:os'
import { launch } from './desktop.js'

launch(homedir(), process.argv.includes('--demo')).catch(() => {
  dialog.showErrorBox('AI Wrapped', 'The app could not start. Please try opening it again.')
  app.quit()
})
