// Private Android feed. Only a verification key ships in the release. Keep both
// the publishing key and the per-recipient read URL out of source and logs.
import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto'
import { mkdir, open, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const publisher = createPublicKey(`-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAnToA/mzaq0wOiZdyjaQytMtMLt2XV0uzoHiggND6mWE=
-----END PUBLIC KEY-----`)
const HEADER = 2048
const MAX = 96 * 1024 * 1024
const SHA = /^[a-f0-9]{64}$/
const hash = b => createHash('sha256').update(b).digest('hex')
const end = (res, code) => { res.writeHead(code); res.end() }

async function readHeader(file) {
  const block = Buffer.alloc(HEADER)
  if ((await file.read(block, 0, HEADER, 0)).bytesRead !== HEADER) throw Error('Incomplete release')
  const { access, manifest: m } = JSON.parse(block.toString('utf8'))
  if (!SHA.test(access) || m.package !== 'local.courtcoach.foldpreview' ||
      !Number.isSafeInteger(m.code) || m.code < 1 || !Number.isSafeInteger(m.size) || m.size < 1 ||
      m.size > MAX || m.size + HEADER !== (await file.stat()).size ||
      !SHA.test(m.sha256) || !/^[A-Za-z0-9._-]{1,48}$/.test(m.version) ||
      typeof m.notes !== 'string') throw Error('Invalid release header')
  return { access, manifest: m }
}

async function openRelease(path) {
  const file = await open(path, 'r')
  try { return { ...await readHeader(file), file } }
  catch (e) { await file.close(); throw e }
}

function signedChunk(req, key) {
  // Authenticate the declared body digest before reading or writing anything.
  const fields = /^(\d{10}):(\d{1,9}):(\d{1,9}):([a-f0-9]{64})$/.exec(req.headers['x-release-chunk'] || '')
  const signature = /^Ed25519 ([\w-]{86})$/.exec(req.headers.authorization || '')
  if (!fields || !signature || Math.abs(Date.now()/1000 - Number(fields[1])) > 300) return
  const offset = Number(fields[2]), total = Number(fields[3]), length = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(length) || length < 1 || length > 768*1024 || total <= HEADER ||
      total > MAX + HEADER || offset + length > total) return
  if (!verify(null, Buffer.from('tennislab/v1:' + fields[0]), key, Buffer.from(signature[1], 'base64url'))) return
  return { offset, total, length, sha: fields[4] }
}

// A single bounded staging file. Never expose partial bytes. Each reader pins
// one inode for both metadata and content, even during a concurrent promotion.
export function createTennisFeed(directory, key = publisher) {
  const active = join(directory, 'current'), staged = join(directory, 'incoming')
  let writing = false
  async function publish(req, res, part) {
    const chunks = []
    let received = 0
    for await (const chunk of req) {
      received += chunk.length
      if (received > part.length) return end(res, 413)
      chunks.push(chunk)
    }
    const data = Buffer.concat(chunks)
    if (received !== part.length || hash(data) !== part.sha) return end(res, 400)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (part.offset && (await stat(staged).catch(() => null))?.size !== part.offset) return end(res, 409)
    const out = await open(staged, part.offset ? 'a' : 'w', 0o600)
    try { await out.writeFile(data); await out.sync() } finally { await out.close() }
    if (received + part.offset < part.total) return end(res, 202)
    const next = await openRelease(staged)
    try {
      const digest = createHash('sha256')
      for await (const chunk of next.file.createReadStream({ start: HEADER, autoClose: false })) digest.update(chunk)
      if (digest.digest('hex') !== next.manifest.sha256) return end(res, 422)
      const old = await openRelease(active).catch(e => { if (e.code !== 'ENOENT') throw e })
      if (old) {
        await old.file.close()
        if (old.manifest.code >= next.manifest.code) return end(res, 409)
      }
    } finally { await next.file.close() }
    await rename(staged, active)
    end(res, 201)
  }
  return async function serve(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, no-transform')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (req.url === '/tennislab/release' && req.method === 'POST') {
      const part = signedChunk(req, key)
      if (!part) return end(res, 404)
      if (writing) return end(res, 409)
      writing = true
      try { return await publish(req, res, part) } finally { writing = false }
    }
    const match = /^\/tennislab\/([\w-]{43})\/(latest\.json|TennisLAB-Fold8\.apk)$/.exec(req.url)
    if (!match || !['GET','HEAD'].includes(req.method)) return end(res, 404)
    const release = await openRelease(active).catch(e => { if (e.code !== 'ENOENT') throw e })
    if (!release) return end(res, 404)
    const { file, manifest, access } = release
    try {
      if (!timingSafeEqual(Buffer.from(hash(match[1])), Buffer.from(access))) return end(res, 404)
      const json = match[2] === 'latest.json' ? Buffer.from(JSON.stringify(manifest)) : null
      res.setHeader('Content-Length', json ? json.length : manifest.size)
      res.setHeader('Content-Type', json ? 'application/json; charset=utf-8' : 'application/vnd.android.package-archive')
      if (!json) res.setHeader('Content-Disposition', 'attachment; filename="TennisLAB-Fold8.apk"')
      if (req.method === 'HEAD') return res.end()
      if (json) return res.end(json)
      await pipeline(file.createReadStream({ start: HEADER, autoClose: false }), res)
    } finally { await file.close() }
  }
}
