import { fileURLToPath } from 'node:url'
process.env.MYOS_PROMOTION_DEVICE_FILE = fileURLToPath(new URL('./device-fixture.json', import.meta.url))
