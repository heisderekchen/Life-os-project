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
