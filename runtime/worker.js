// Runs a program that Agua compiled to WebAssembly for each request, on Cloudflare Workers. Each run starts with fresh memory.
import program from './program.wasm'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

// Lines, then the body, as runtime/server.agua reads them.
async function pack(request) {
  const url = new URL(request.url)
  const headers = [...request.headers]
  const lines = [request.method, url.pathname, url.search.slice(1), headers.length, ...headers.flat()]
  const head = encoder.encode(lines.join('\n') + '\n')
  return joined([head, ...await parts(request)])
}

// A Worker has 128 MB of memory, and a body is copied a few times on its way into the program.
const largest = 16 * 1024 * 1024
class TooLarge extends Error {}

async function parts(request) {
  const all = []
  let size = 0
  for await (const part of request.body ?? []) {
    size += part.length
    if (size > largest) throw new TooLarge()
    all.push(part)
  }
  return all
}

function unpack(bytes, method) {
  let at = 0
  const line = () => {
    const end = bytes.indexOf(10, at)
    const text = decoder.decode(bytes.subarray(at, end))
    at = end + 1
    return text
  }
  const status = Number(line())
  const headers = new Headers()
  for (let n = Number(line()); n > 0; n--) headers.append(line(), line())
  const empty = method === 'HEAD' || [204, 205, 304].includes(status)
  return new Response(empty ? null : bytes.subarray(at), { status, headers })
}

function joined(parts) {
  const all = new Uint8Array(parts.reduce((n, part) => n + part.length, 0))
  let at = 0
  for (const part of parts) { all.set(part, at); at += part.length }
  return all
}

// ---- What runtime/worker.agua asks for ----

// A program that asks for nothing runs as it is, also where WebAssembly cannot wait.
const waits = WebAssembly.Module.imports(program).some(i => i.name === 'ask')

class Reader {
  constructor(bytes) { this.bytes = bytes; this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length); this.at = 0 }
  int() { this.at += 8; return this.view.getBigInt64(this.at - 8, true) }
  size() { return Number(this.int()) }
  data() { const n = this.size(); this.at += n; return this.bytes.subarray(this.at - n, this.at) }
  text() { return decoder.decode(this.data()) }
  rest() { return this.bytes.subarray(this.at) }
  list(next) { return Array.from({ length: this.size() }, () => next()) }
  value() {
    const kind = this.size()
    if (kind === 0) return null
    if (kind === 1) return safe(Number(this.int()))
    return kind === 2 ? this.text() : this.data().slice()
  }
}

const int = n => new Uint8Array(new BigInt64Array([BigInt(n)]).buffer)
const data = bytes => joined([int(bytes.length), bytes])
const text = s => data(encoder.encode(s))
const list = all => joined([int(all.length), ...all])

// D1 passes numbers as JavaScript does, which cannot hold every number of 64 bits.
function safe(n) {
  if (Number.isSafeInteger(n)) return n
  throw new Error(Number.isInteger(n) ? 'D1 cannot pass whole numbers beyond 2^53; store them as text' : `${n} is not a whole number; let the query round it or CAST it to TEXT`)
}

function value(v) {
  if (v === null) return int(0)
  if (typeof v === 'number') return joined([int(1), int(safe(v))])
  return typeof v === 'string' ? joined([int(2), text(v)]) : joined([int(3), data(Uint8Array.from(v))])
}

function bound(env, name) {
  if (env[name]) return env[name]
  throw new Error(`this Worker has no binding named ${name}; add it to wrangler.jsonc`)
}

const statement = (env, r) => bound(env, 'DATABASE').prepare(r.text()).bind(...r.list(() => r.value()))

const operations = {
  async query(r, env) {
    const rows = await statement(env, r).raw()
    return list(rows.map(row => list(row.map(value))))
  },
  async change(r, env) {
    const all = r.list(() => statement(env, r))
    if (all.length > 0) await bound(env, 'DATABASE').batch(all)
    return int(0)
  },
  async read(r, env) {
    const found = await bound(env, 'BUCKET').get(r.text())
    return found ? joined([int(1), new Uint8Array(await found.arrayBuffer())]) : int(0)
  },
  async write(r, env) {
    await bound(env, 'BUCKET').put(r.text(), r.rest())
    return int(0)
  },
  async create(r, env) {
    try {
      const made = await bound(env, 'BUCKET').put(r.text(), r.rest(), { onlyIf: new Headers({ 'if-none-match': '*' }) })
      return int(made ? 1 : 0)
    } catch (e) {
      // A locked bucket refuses to replace a file before it looks at the condition. It never refuses a new one.
      if (String(e?.message).endsWith('(10069)')) return int(0)
      throw e
    }
  },
  async remove(r, env) {
    await bound(env, 'BUCKET').delete(r.text())
    return int(0)
  },
  async list(r, env) {
    const [prefix, startAfter] = [r.text(), r.text()]
    const { objects } = await bound(env, 'BUCKET').list({ prefix, ...(startAfter && { startAfter }) })
    return list(objects.map(o => text(o.key)))
  },
  async http(r) {
    const [method, url] = [r.text(), r.text()]
    const headers = r.list(() => [r.text(), r.text()])
    const body = r.data()
    const answer = await fetch(url, { method, headers, redirect: 'manual', ...(body.length > 0 && { body }) })
    const given = [...answer.headers].map(([name, v]) => joined([text(name), text(v)]))
    return joined([int(answer.status), list(given), data(new Uint8Array(await answer.arrayBuffer()))])
  },
  async email(r, env) {
    const [from, to, subject, plain] = [r.text(), r.text(), r.text(), r.text()]
    const html = r.size() === 1 ? { html: r.text() } : {}
    await bound(env, 'EMAIL').send({ from, to, subject, text: plain, ...html })
    return int(0)
  },
  async allow(r, env) {
    const { success } = await bound(env, 'LIMITER').limit({ key: r.text(), delta: r.size() })
    return int(success ? 1 : 0)
  },
  async random(r) {
    const all = new Uint8Array(r.size())
    // One call gives 65536 bytes at most.
    for (let at = 0; at < all.length; at += 65536) crypto.getRandomValues(all.subarray(at, at + 65536))
    return all
  },
  async sha256(r) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', r.rest()))
  },
  async verify(r) {
    const [format, key, algorithm] = keyed(r.text(), r.data(), r.data())
    const signature = r.data()
    // For the others this is wrong like any other signature, but here it would throw.
    if (algorithm.name === 'Ed25519' && signature.length !== 64) return int(0)
    const imported = await crypto.subtle.importKey(format, key, algorithm, false, ['verify'])
    return int(await crypto.subtle.verify(algorithm, imported, signature, r.rest()) ? 1 : 0)
  },
}

const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

// How Web Crypto takes a public key: its format, the key itself, and what signs with it.
function keyed(kind, a, b) {
  const sized = (bytes, n) => { if (bytes.length !== n) throw new Error(`a part of this key has ${bytes.length} bytes and not ${n}`) }
  if (kind === 'rsa') {
    const start = a.findIndex(byte => byte !== 0)
    const bits = start < 0 ? 0 : (a.length - start) * 8 - Math.clz32(a[start]) + 24
    if (bits < 2048) throw new Error(`an RSA key of ${bits} bits is not safe; it needs 2048`)
    return ['jwk', { kty: 'RSA', n: base64url(a.subarray(start)), e: base64url(b) }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }]
  }
  sized(a, 32)
  if (kind === 'ed25519') return ['raw', a, { name: 'Ed25519' }]
  sized(b, 32)
  return ['raw', joined([Uint8Array.of(4), a, b]), { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }]
}

async function ask(request, env) {
  const r = new Reader(request)
  const name = r.text()
  try {
    return joined([text(''), await operations[name](r, env)])
  } catch (e) {
    const conflict = (name === 'query' || name === 'change') && /constraint failed/i.test(e.message)
    return joined([text(conflict ? 'conflict' : 'failed'), text(String(e.message))])
  }
}

class Exit { constructor(code) { this.code = code } }

// The part of WASI that a server uses. Its files are the request, to read, and the response, to write.
async function run(input, env) {
  let memory
  let steady = 0
  let position = 0
  let answer
  const written = { 1: [], 2: [], 5: [] }
  const view = () => new DataView(memory.buffer)
  const parts = (at, n) => Array.from({ length: n }, (_, i) => {
    const v = view()
    return new Uint8Array(memory.buffer, v.getUint32(at + i * 8, true), v.getUint32(at + i * 8 + 4, true))
  })
  // The texts among the settings and secrets of the Worker, which `Process.variable` reads.
  const variables = Object.entries(env).filter(([, v]) => typeof v === 'string').map(([name, v]) => encoder.encode(`${name}=${v}\0`))
  const calls = {
    fd_write(f, at, n, done) {
      let size = 0
      for (const part of parts(at, n)) { written[f].push(part.slice()); size += part.length }
      view().setUint32(done, size, true)
      return 0
    },
    fd_read(f, at, n, done) {
      let size = 0
      for (const part of f === 4 ? parts(at, n) : []) {
        const some = input.subarray(position, position + part.length)
        part.set(some)
        position += some.length
        size += some.length
      }
      view().setUint32(done, size, true)
      return 0
    },
    fd_seek(f, by, from, done) {
      position = from === 0 ? Number(by) : from === 1 ? position + Number(by) : input.length + Number(by)
      view().setBigUint64(done, BigInt(position), true)
      return 0
    },
    fd_close: () => 0,
    path_open(folder, look, at, n, flags, rights, more, how, out) {
      const name = decoder.decode(new Uint8Array(memory.buffer, at, n))
      if (name !== 'request' && name !== 'response') return 44
      view().setUint32(out, name === 'request' ? 4 : 5, true)
      return 0
    },
    clock_time_get(clock, precision, out) {
      // Workers can freeze time between I/O events. Never step backwards within a request.
      if (clock === 1) steady = Math.max(steady, Math.floor(performance.now()))
      view().setBigUint64(out, BigInt(clock === 1 ? steady : Date.now()) * 1000000n, true)
      return 0
    },
    random_get(at, n) {
      try {
        crypto.getRandomValues(new Uint8Array(memory.buffer, at, n))
        return 0
      } catch { return 29 } // WASI EIO
    },
    args_sizes_get(count, size) { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return 0 },
    environ_sizes_get(count, size) {
      view().setUint32(count, variables.length, true)
      view().setUint32(size, joined(variables).length, true)
      return 0
    },
    args_get: () => 0,
    environ_get(list, at) {
      for (const [i, v] of variables.entries()) {
        view().setUint32(list + i * 4, at, true)
        new Uint8Array(memory.buffer).set(v, at)
        at += v.length
      }
      return 0
    },
    proc_exit(code) { throw new Exit(code) },
  }
  if (waits) {
    calls.ask = new WebAssembly.Suspending(async (at, n) => {
      answer = await ask(new Uint8Array(memory.buffer, at, n).slice(), env)
      return answer.length
    })
    calls.answer = at => { new Uint8Array(memory.buffer).set(answer, at); return 0 }
  }
  // What else a program may ask for does not exist here.
  const host = new Proxy(calls, { get: (all, name) => all[name] ?? (() => 52) })
  const instance = new WebAssembly.Instance(program, { wasi_snapshot_preview1: host })
  memory = instance.exports.memory
  let code = 0
  try {
    await (waits ? WebAssembly.promising(instance.exports._start) : instance.exports._start)()
  } catch (e) {
    code = e instanceof Exit ? e.code : 1
    if (!(e instanceof Exit)) written[2].push(encoder.encode(`trap: ${e.message}\n`))
  }
  const [out, err] = [decoder.decode(joined(written[1])), decoder.decode(joined(written[2]))]
  if (out) console.log(out.trimEnd())
  if (err) console.error(err.trimEnd())
  return { code, response: joined(written[5]) }
}

export default {
  async fetch(request, env) {
    let input
    try { input = await pack(request) } catch (e) {
      if (e instanceof TooLarge) return new Response('Content Too Large', { status: 413 })
      throw e
    }
    const { code, response } = await run(input, env)
    return code === 0 ? unpack(response, request.method) : new Response('Internal Server Error', { status: 500 })
  },
}
