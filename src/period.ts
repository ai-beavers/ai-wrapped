// In January the year that just ended is the one worth a recap.
export function recapEnd(now = new Date()) {
  return now.getMonth() === 0 ? new Date(+new Date(now.getFullYear(), 0, 1) - 1) : now
}
