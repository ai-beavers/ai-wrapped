import type { Report } from './stats.js'

declare global {
  interface Window {
    wrapped: {
      scan(words: boolean): Promise<Report>
      control(action: 'minimize' | 'zoom' | 'close'): void
      save(): Promise<boolean>
      onExport(callback: (report: Report) => void): void
      ready(): void
    }
  }
}
