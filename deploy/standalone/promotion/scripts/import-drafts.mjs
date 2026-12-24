// One-time offline copy. No credentials, remote connections, execution records or ad commands.
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { basename } from 'node:path'
import { openStore } from '../gateway.mjs'
import { validateDraft } from '../src/daily-operations-draft.mjs'

export function importDrafts(db, data) {
  const rows = data?.length === 1 && data[0]?.success === true ? data[0].results : data
  if (!Array.isArray(rows)) throw Error('Expected an array of draft rows')
  const insert = db.prepare('INSERT INTO daily_operations_drafts (business_date, revision, plan) VALUES (?, ?, ?)')
  const existing = db.prepare('SELECT plan FROM daily_operations_drafts WHERE business_date=?')
  let added = 0
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) {
      const day = row.business_date
      if (Object.keys(row).sort().join(',') !== 'business_date,plan' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(day) || !new Date(day).toISOString().startsWith(day))
        throw Error('Expected only business_date and plan')
      const { automatic, ...draft } = JSON.parse(row.plan)
      if (automatic !== undefined && typeof automatic !== 'boolean') throw Error('Invalid plan')
      const plan = JSON.stringify({ ...validateDraft(draft), automatic:false })
      const prior = existing.get(day)
      if (prior) {
        if (prior.plan !== plan) throw Error('Conflicting draft for ' + day)
        continue
      }
      insert.run(day, randomUUID(), plan)
      added++
    }
    db.exec('COMMIT')
    return { added, unchanged:rows.length-added }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , file, input] = process.argv
  if (!file || basename(file) !== 'promotion.db' || !input) throw Error('Usage: import-drafts.mjs <dir>/promotion.db drafts.json')
  const data = JSON.parse(readFileSync(input,'utf8'))
  const db = openStore(file)
  try { console.log(importDrafts(db, data)) } finally { db.close() }
}
