// The host for programs that the test suite builds for WebAssembly: `node tests/web.mjs run FILE` runs one, and
// `node tests/web.mjs serve FOLDER` asks a Worker for a few pages. With `wait`, it stands in for what a Worker waits for.
import { WASI } from 'node:wasi'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [verb, path] = process.argv.slice(2)
if (verb === 'run') {
  const wasi = new WASI({ version: 'preview1', args: [path], preopens: { '/': '/' }, returnOnExit: true })
  process.exitCode = wasi.start(new WebAssembly.Instance(new WebAssembly.Module(readFileSync(path)), wasi.getImportObject()))
} else {
  // Workers import a program as a module of its own, which Node does not do.
  const own = "import { readFileSync } from 'node:fs'\nconst program = new WebAssembly.Module(readFileSync(new URL('./program.wasm', import.meta.url)))"
  const file = resolve(path, 'worker.mjs')
  writeFileSync(file, readFileSync(resolve(path, 'worker.js'), 'utf8').replace("import program from './program.wasm'", own))
  const worker = (await import(pathToFileURL(file))).default
  // All that wait at the same time get their answers at the same time, which is when they could mix them up.
  let next
  const later = async v => {
    next ??= new Promise(done => setTimeout(() => { next = undefined; done() }, 5))
    await next
    return v
  }
  const kept = new Map()
  // The database gives back what it was asked, and the bucket keeps what it gets.
  const env = {
    DATABASE: {
      prepare: sql => ({ bind: (...values) => ({ raw: async () => {
        if (sql === 'conflict') { await later(); throw new Error('UNIQUE constraint failed: t.name') }
        return later([[sql, null, 1.5 * values.length, ...values], []])
      } }) }),
      batch: all => later(all),
    },
    BUCKET: {
      get: key => later(kept.has(key) ? { arrayBuffer: () => later(kept.get(key).slice().buffer) } : null),
      put: async (key, bytes, only) => {
        await later()
        if (only?.onlyIf.get('if-none-match') === '*' && kept.has(key)) return null
        kept.set(key, bytes.slice())
        return { key }
      },
      list: ({ prefix, startAfter = '' }) => later({ objects: [...kept.keys()].filter(k => k.startsWith(prefix) && k > startAfter).sort().map(key => ({ key })) }),
      delete: key => later(kept.delete(key)),
    },
    LIMITER: { limit: ({ key, delta }) => { const used = kept.get(`limit ${key}`) ?? 0; if (used < 2) kept.set(`limit ${key}`, used + delta); return later({ success: used < 2 }) } },
    EMAIL: { send: message => { console.log(JSON.stringify(message)); return later() } },
  }
  globalThis.fetch = async (url, options) => {
    if (url !== 'https://other/') throw new Error(`cannot reach ${url}`)
    return later(new Response(`${options.method} ${new TextDecoder().decode(options.body)}`, { status: 418, headers: options.headers }))
  }
  const ask = async (method, at, body) => {
    const answer = await worker.fetch(new Request('http://agua' + at, { method, body }), env)
    console.log(method, at, answer.status, answer.headers.get('x-query'), await answer.text())
  }
  if (verb === 'wait') {
    for (const at of ['/query', '/half', '/conflict', '/bucket', '/http', '/lost', '/email', '/limit', '/crypto', '/weak', '/trap']) await ask('GET', at)
    // Two programs that wait at the same time do not get each other's answers.
    const both = await Promise.all(['/echo?one', '/echo?two'].map(at => worker.fetch(new Request('http://agua' + at), env)))
    console.log(await both[0].text(), await both[1].text())
  } else {
    await ask('GET', '/a?b=1')
    await ask('POST', '/a', 'one\ntwo\n\n')
    await ask('GET', '/trap')
    for (const more of [0, 1]) {
      const answer = await worker.fetch(new Request('http://agua/a', { method: 'POST', body: new Uint8Array(16 * 1024 * 1024 + more).fill(65) }), env)
      console.log(answer.status, (await answer.text()).length)
    }
    const fill = crypto.getRandomValues.bind(crypto)
    crypto.getRandomValues = bytes => {
      if (bytes.length === 1) throw new Error('entropy unavailable')
      return fill(bytes)
    }
    await ask('GET', '/unavailable')
  }
}
