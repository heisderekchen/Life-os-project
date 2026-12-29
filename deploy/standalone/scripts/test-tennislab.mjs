import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, createHash, generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import { createTennisFeed } from '../tennislab.mjs'

test('only signed, complete, monotonically increasing releases are served with the matching read URL', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'feed-test-'))
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const route = createTennisFeed(dir, publicKey)
  const server = createServer((req, res) => route(req, res).catch(error => res.destroy(error)))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.close()
    await rm(dir, { recursive: true, force: true })
  })
  const root = 'http://127.0.0.1:' + server.address().port + '/tennislab/'
  const token = randomBytes(32).toString('base64url')
  const latest = root + token + '/latest.json', apk = root + token + '/TennisLAB-Fold8.apk'
  const hash = bytes => createHash('sha256').update(bytes).digest('hex')
  const payload = randomBytes(10371)
  const manifest = { package:'local.courtcoach.foldpreview', code:2, version:'2.0', size:payload.length, sha256:hash(payload), notes:'test' }
  function bundle(m) {
    const header = Buffer.alloc(2048, ' ')
    header.write(JSON.stringify({access:hash(token), manifest:m}))
    return Buffer.concat([header,payload])
  }
  const bytes = bundle(manifest)
  async function send(chunk, offset = 0, time = 0, key = privateKey) {
    const fields = [Math.floor(Date.now()/1000) + time, offset, bytes.length, hash(chunk)].join(':')
    const signature = sign(null, Buffer.from('tennislab/v1:' + fields), key)
    const response = await fetch(root+'release',{ method:'POST', body:chunk, headers: {
      authorization:'Ed25519 ' + signature.toString('base64url'), 'x-release-chunk':fields,
    }})
    return response.status
  }
  assert.equal((await fetch(latest)).status, 404)
  assert.equal(await send(bytes, 0, -600), 404)
  assert.equal(await send(bytes, 0, 0, generateKeyPairSync('ed25519').privateKey), 404)
  assert.equal(await send(bytes.subarray(0,3000)), 202)
  assert.equal((await fetch(apk)).status, 404)
  assert.equal(await send(bytes.subarray(4000),4000), 409)
  assert.equal(await send(bytes.subarray(3000),3000), 201)
  assert.equal(await send(bytes), 409)
  assert.equal(await send(bundle({...manifest, code:1})), 409)
  assert.equal(await send(bundle({...manifest, code:3, sha256:'0'.repeat(64)})), 422)
  assert.deepEqual(await (await fetch(latest)).json(), manifest)
  assert.equal((await fetch(root + 'x'.repeat(43) + '/latest.json')).status, 404)
  assert.equal((await fetch(root+'latest.json')).status, 404)
  assert.equal((await fetch(apk+'?q=123')).status, 404)
  assert.equal((await fetch(apk,{method:'HEAD'})).headers.get('content-length'), String(payload.length))
  const download = await fetch(apk)
  assert.match(download.headers.get('cache-control'), /no-store/)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), payload)
})
