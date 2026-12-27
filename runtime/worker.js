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
  const body = new Uint8Array(await request.arrayBuffer())
  return joined([head, body])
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

class Exit { constructor(code) { this.code = code } }

// The part of WASI that a server uses. Its files are the request, to read, and the response, to write.
function run(input) {
  let memory
  let position = 0
  const written = { 1: [], 2: [], 5: [] }
  const view = () => new DataView(memory.buffer)
  const parts = (at, n) => Array.from({ length: n }, (_, i) => {
    const v = view()
    return new Uint8Array(memory.buffer, v.getUint32(at + i * 8, true), v.getUint32(at + i * 8 + 4, true))
  })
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
      view().setBigUint64(out, BigInt(Date.now()) * 1000000n, true)
      return 0
    },
    random_get(at, n) {
      crypto.getRandomValues(new Uint8Array(memory.buffer, at, n))
      return 0
    },
    args_sizes_get(count, size) { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return 0 },
    environ_sizes_get(count, size) { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return 0 },
    args_get: () => 0,
    environ_get: () => 0,
    proc_exit(code) { throw new Exit(code) },
  }
  // What else a program may ask for does not exist here.
  const host = new Proxy(calls, { get: (all, name) => all[name] ?? (() => 52) })
  const instance = new WebAssembly.Instance(program, { wasi_snapshot_preview1: host })
  memory = instance.exports.memory
  let code = 0
  try {
    instance.exports._start()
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
  async fetch(request) {
    const { code, response } = run(await pack(request))
    return code === 0 ? unpack(response, request.method) : new Response('Internal Server Error', { status: 500 })
  },
}
