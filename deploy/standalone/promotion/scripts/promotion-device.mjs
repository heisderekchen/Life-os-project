// Device-only configuration. Neither the server nor the web client imports this module.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const file = process.env.MYOS_PROMOTION_DEVICE_FILE || join(homedir(), '.config', 'myos', 'promotion.json')
const device = JSON.parse(readFileSync(file, 'utf8'))
export const { store, fast: fastId, standard: standardId } = device
if (![store, fastId, standardId].every(value => typeof value === 'string' && /^[1-9]\d{0,23}$/.test(value))
    || fastId === standardId) {
  throw new Error('Invalid promotion device configuration')
}

// A binding alone authorizes observation only. Reports and switches use different IDs.
const names = {
  massage_morning:'AI·按摩·早', massage_midday:'AI·按摩·中', massage_evening:'AI·按摩·晚',
  fascia:'AI·筋膜刀·专项', spa:'AI·精油SPA·专项'
}
export const bindings = {fast:[fastId,'极速推广20260512557'], standard:[standardId,'按摩']}
export const enabledPlans = new Set()
const seen = new Set([fastId,standardId])
for (const [key,value] of Object.entries(device.campaigns ?? {})) {
  if (!Object.hasOwn(names,key) || value?.name!==names[key]) throw Error('Invalid campaign binding')
  for (const id of [value.launchId,value.planId]) {
    if (typeof id!=='string'|| !/^[1-9]\d{0,23}$/.test(id) || seen.has(id)) throw Error('Invalid campaign ID')
    seen.add(id)
  }
  bindings[key]=[value.launchId,value.name]
  if (value.allowControl===true) enabledPlans.add(key)
}
