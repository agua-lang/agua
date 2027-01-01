// Host the ordinary `agua build` command without opening a host directory.
import { budget, MemoryLimit } from './memory.mjs'

export const targets = [
  'linux-x64', 'linux-arm64', 'macos-x64', 'macos-arm64', 'windows-x64',
  'windows-arm64', 'ios-arm64', 'ios-sim-arm64', 'android-arm64', 'wasm',
]

const encoder = new TextEncoder()

// Only lookups made by Agua may contain relative components, for example
// compiler/../runtime/prelude.agua. The snapshot itself has one spelling per path.
function normalize(path, parents) {
  if (path.startsWith('/')) return null
  const parts = []
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.length) return null
      parents?.push(parts.join('/'))
      parts.pop()
    } else if (part && part !== '.') parts.push(part)
  }
  if (parts.length && (path.endsWith('/') || path.endsWith('/.'))) parents?.push(parts.join('/'))
  return parts.join('/')
}

function checkPath(path) {
  if (typeof path !== 'string' || !path || path.length > 4096 || /[\\\0]/.test(path) ||
      path.startsWith('-') || !path.isWellFormed()) {
    throw new Error(`Invalid snapshot path: ${path}`)
  }
  // Validate in place. Up to 85 UTF-16 units always fit in 255 UTF-8 bytes.
  for (let start = 0; start <= path.length;) {
    const slash = path.indexOf('/', start)
    const part = path.slice(start, slash < 0 ? path.length : slash)
    if (!part || part === '.' || part === '..' || (part.length > 85 && encoder.encode(part).length > 255) ||
        (start === 0 && ['.program', '.agua-output', '.agua-host'].includes(part))) {
      throw new Error(`Invalid snapshot path: ${path}`)
    }
    if (slash < 0) break
    start = slash + 1
  }
}

// Check the graph before asking the caller for any bytes.
function plan(nodes, files) {
  if (!Array.isArray(nodes) || !nodes.length) throw new Error('Expected nodes')
  const named = new Map()
  for (const node of nodes) {
    const { name, entry, target, inputs } = node
    if (typeof name !== 'string' || !name || named.has(name)) throw new Error(`Invalid or duplicate node: ${name}`)
    if (!targets.includes(target)) throw new Error(`Unknown target: ${target}`)
    if (entry !== '.') checkPath(entry)
    if (inputs !== undefined && !Array.isArray(inputs)) throw new Error(`Expected inputs for ${name}`)
    named.set(name, node)
  }
  const order = new Set()
  const visiting = new Set()
  for (const { inputs } of nodes) {
    const paths = new Set()
    for (const input of inputs ?? []) {
      if (input?.glob !== undefined) {
        if (input.from !== undefined || input.path !== undefined) throw new Error('Ambiguous glob input')
        checkPath(input.glob)
        continue
      }
      const path = typeof input === 'string' ? input : input?.path
      checkPath(path)
      if (paths.has(path)) throw new Error(`Duplicate input: ${path}`)
      paths.add(path)
      if (typeof input !== 'string') {
        if (!named.has(input.from)) throw new Error(`Unknown dependency: ${input.from}`)
      } else if (files && !files.has(path)) throw new Error(`Missing input: ${path}`)
    }
  }
  // Preserve dependency order without using the JS stack for long chains.
  for (const root of named.keys()) {
    const stack = [root]
    while (stack.length) {
      const name = stack.pop()
      if (order.has(name)) continue
      if (visiting.delete(name)) {
        order.add(name)
        continue
      }
      visiting.add(name)
      stack.push(name)
      const inputs = named.get(name).inputs ?? []
      for (let i = inputs.length - 1; i >= 0; i--) {
        const dep = inputs[i].from
        if (dep === undefined) continue
        if (visiting.has(dep)) throw new Error(`Build cycle at ${dep}`)
        stack.push(dep)
      }
    }
  }
  return [...order].map(name => named.get(name))
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

// Binary views arrive by transfer. Count UTF-8 in the interruptible worker.
function inputBytes(value, account, node) {
  if (typeof value === 'string') {
    let size = 0
    for (const c of value) {
      const n = c.codePointAt(0)
      if (n >= 0xd800 && n <= 0xdfff) throw new Error(`Malformed Unicode in ${node}: unpaired surrogate`)
      size += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4
    }
    account.reserve(node, size)
    return encoder.encode(value)
  }
  if (!(value instanceof Uint8Array) || !(value.buffer instanceof ArrayBuffer)) throw new Error('Expected unshared bytes')
  account.reserve(node, value.length)
  return value
}

// Match components without turning a caller's glob into a regular expression.
function matches(pattern, path, charge) {
  function accepts(parts, words, star, match) {
    charge(parts.length + words.length)
    let states = new Set([0])
    for (const part of parts) {
      if (!states.size) return false
      charge(states.size)
      if (part === star) {
        let first = words.length
        for (const i of states) first = Math.min(first, i)
        charge(words.length - first + 1)
        for (let i = first; i <= words.length; i++) states.add(i)
      } else {
        const next = new Set()
        for (const i of states) if (i < words.length && match(part, words[i])) next.add(i + 1)
        states = next
      }
    }
    return states.has(words.length)
  }
  return accepts(pattern.split('/'), path.split('/'), '**', (part, name) =>
    accepts([...part], [...name], '*', (a, b) => a === '?' || a === b))
}

async function listNames(path, host, revision, pin) {
  const names = await host.list(path, revision)
  if (names != null) {
    if (!Array.isArray(names) || new Set(names).size !== names.length) throw new Error(`Invalid listing: ${path}`)
    for (const name of names) {
      checkPath(path === '.' ? name : `${path}/${name}`)
      if (typeof name !== 'string' || name.includes('/')) throw new Error(`Invalid entry in ${path}`)
    }
  }
  const sorted = names == null ? null : names.sort()
  pin('list', path, sorted)
  return sorted
}

// Without a glob index, walk only matching prefixes. A non-directory returns
// null from list; no file contents need to cross the boundary during expansion.
async function expand(pattern, host, revision, pin, spend, charge) {
  const parts = pattern.split('/')
  const pending = [['.', 0]]
  const visited = new Set()
  const found = new Set()
  while (pending.length) {
    const [path, i] = pending.pop()
    const key = `${i}:${path}`
    if (visited.has(key)) continue
    visited.add(key)
    const names = await listNames(path, host, revision, pin)
    if (!names) {
      if (path !== '.' && matches(pattern, path, charge)) found.add(path)
      continue
    }
    if (i === parts.length) continue
    spend(names.length + 1)
    const recursive = parts[i] === '**'
    if (recursive && i + 1 < parts.length) pending.push([path, i + 1])
    for (const name of names) {
      if (recursive || matches(parts[i], name, charge)) pending.push([path === '.' ? name : `${path}/${name}`, recursive ? i : i + 1])
    }
  }
  return [...found].sort()
}

// Project only graph data across the worker boundary. Never clone a caller's
// backing store (a two-byte view can belong to a multi-megabyte allocation).
export function prepare({ graph, files, provider, revision }, memory, field) {
  if ((files === undefined) === (provider === undefined)) throw new Error('Supply either files or provider')
  if (files !== undefined && (!files || ![Object.prototype, null].includes(Object.getPrototypeOf(files)))) throw new Error('Expected inline files by path')
  if (provider !== undefined && (!provider?.revision || !provider.read || !provider.list)) throw new Error('Expected provider.revision, read and list')
  if (revision !== undefined && (typeof revision !== 'string' || !revision)) throw new Error('Invalid revision')
  const { nodes, outputs } = graph
  if (!Array.isArray(nodes) || !nodes.length) throw new Error('Expected nodes')
  if (outputs !== undefined && !Array.isArray(outputs)) throw new Error('Expected an array of outputs')
  const paths = files && Object.keys(files)
  let count = nodes.length + (paths?.length ?? 0) + (outputs?.length ?? 0)
  if (count > 100000) throw new Error('Graph metadata limit exceeded')
  paths?.forEach(field)
  const declarations = nodes.map(({ name, entry, target, inputs }) => {
    if (inputs !== undefined && !Array.isArray(inputs)) throw new Error('Expected inputs array')
    count += inputs?.length ?? 0
    if (count > 100000) throw new Error('Graph metadata limit exceeded')
    return { name: field(name), entry: field(entry), target: field(target),
      inputs: inputs?.map(input => typeof input === 'string' ? field(input) :
        { glob: field(input?.glob), from: field(input?.from), path: field(input?.path) }) }
  })
  return { nodes: declarations, outputs: outputs?.map(field), paths, revision: field(revision), memory }
}

export async function execute(compiler, request, host) {
  const { nodes, outputs, paths, memory } = request
  const supplied = paths && new Set(paths)
  const dynamic = !supplied
  const order = plan(nodes, supplied)
  const keep = new Set(outputs ?? nodes.map(n => n.name))
  const names = new Set(nodes.map(n => n.name))
  for (const name of keep) if (!names.has(name)) throw new Error(`Unknown output: ${name}`)
  const account = budget({ limits: { memory }, onUsage: host.onUsage })
  const seen = new Map()
  const observed = new Map()
  const listings = new Map()
  let prefixRoom = 8 * 1024 * 1024
  function pin(op, path, answer) {
    const key = `${op} ${path}`
    const value = Array.isArray(answer) ? JSON.stringify(answer) : answer
    if (seen.has(key) && seen.get(key) !== value) throw new Error(`Snapshot changed: ${key}`)
    seen.set(key, value)
    if (op === 'glob') return
    if (op === 'list') {
      const names = answer && new Set(answer)
      for (const child of observed.get(path) ?? []) if (!names?.has(child)) throw new Error(`Snapshot changed: ${key}`)
      listings.set(path, names)
    }
    if (answer === null) return
    // A successful lookup proves that every ancestor is a directory, even
    // if another node lists it later. Never infer facts from virtual mounts.
    let kind = op === 'list' ? 'directory' : 'file'
    while (true) {
      const fact = `kind ${path}`
      if (seen.has(fact)) {
        if (seen.get(fact) !== kind) throw new Error(`Snapshot changed: ${fact}`)
        break
      }
      if (kind === 'directory' && listings.get(path) === null) throw new Error(`Snapshot changed: ${fact}`)
      if (path === '.') break
      spend(1)
      prefixRoom -= path.length
      if (prefixRoom < 0 || observed.size >= 100000) throw new Error('Graph metadata limit exceeded')
      seen.set(fact, kind)
      const slash = path.lastIndexOf('/')
      const child = path.slice(slash + 1)
      path = slash < 0 ? '.' : path.slice(0, slash)
      if (listings.has(path) && !listings.get(path)?.has(child)) throw new Error(`Snapshot changed: list ${path}`)
      if (!observed.has(path)) observed.set(path, new Set())
      observed.get(path).add(child)
      kind = 'directory'
    }
  }
  let remaining = 1000000
  function spend(count) {
    remaining -= count
    if (remaining < 0) throw new Error('Graph expansion limit exceeded')
  }
  let work = 10000000
  function charge(count) {
    work -= count
    if (work < 0) throw new Error('Glob matching limit exceeded')
  }
  let revision
  if (dynamic) {
    revision = await host.revision()
    if (typeof revision !== 'string' || !revision) throw new Error('Invalid snapshot revision')
    if (request.revision !== undefined && request.revision !== revision) throw new Error('Snapshot revision mismatch')
  } else {
    for (const path of paths) checkPath(path)
    indexPaths(supplied)
  }

  // Validate every mount in every node before requesting any file contents.
  async function listing(path) {
    if (!listings.has(path)) {
      const entries = await listNames(path, host, revision, pin)
      spend(1 + (entries?.length ?? 0))
    }
    return listings.get(path)
  }
  async function requireFile(path) {
    const slash = path.lastIndexOf('/')
    const parent = slash < 0 ? '.' : path.slice(0, slash)
    if (!(await listing(parent))?.has(path.slice(slash + 1))) throw new Error(`Missing input: ${path}`)
    if (await listing(path)) throw new Error(`Expected file: ${path}`)
    pin('file', path, true)
  }
  for (const node of order) {
    if (dynamic && !node.inputs) continue
    const selected = []
    const mounted = new Set()
    function mount(input) {
      const path = typeof input === 'string' ? input : input.path
      if (mounted.has(path)) throw new Error(`Duplicate input: ${path}`)
      spend(1)
      mounted.add(path)
      selected.push(input)
    }
    node.globs = []
    for (const input of node.inputs ?? paths) {
      if (input.glob === undefined) {
        mount(input)
        if (dynamic && typeof input === 'string') await requireFile(input)
        continue
      }
      const pattern = input.glob
      if (supplied) spend(paths.length)
      const found = supplied ? paths.filter(path => matches(pattern, path, charge)) :
        host.glob ? await host.glob(pattern, revision) : await expand(pattern, host, revision, pin, spend, charge)
      if (!Array.isArray(found)) throw new Error(`Expected paths for ${pattern}`)
      for (const path of found) {
        if (dynamic && host.glob) {
          checkPath(path)
          if (!matches(pattern, path, charge)) throw new Error(`Outside glob ${pattern}: ${path}`)
          await requireFile(path)
        }
        mount(path)
      }
      found.sort()
      pin('glob', pattern, found)
      node.globs.push({ pattern, matches: found })
    }
    indexPaths(mounted)
    node.inputs = selected
  }
  const files = new Map()
  const last = new Map()
  const lastFile = new Map()
  for (const { name, inputs } of order) {
    for (const input of inputs ?? []) {
      if (typeof input === 'string') {
        lastFile.set(input, name)
        if (!dynamic && !files.has(input)) {
          const value = await host.inline(input, account.available(name))
          files.set(input, value?.sha256 !== undefined ? value : inputBytes(value, account, name))
        }
      }
      else if (input.from !== undefined) last.set(input.from, name)
    }
  }
  const identity = []
  for (const path of [...files.keys()].sort()) {
    const value = files.get(path)
    identity.push([path, value.sha256 ?? await sha256(value)])
  }
  const lastBlob = new Map()
  for (const { name, inputs } of order) {
    for (const input of inputs ?? []) {
      if (typeof input !== 'string') continue
      const hash = files.get(input)?.sha256
      if (hash) lastBlob.set(hash, name)
    }
  }
  if (!dynamic) revision = await sha256(encoder.encode(JSON.stringify(identity)))
  if (request.revision !== undefined && request.revision !== revision) throw new Error('Snapshot revision mismatch')
  host.observe?.({ op: 'snapshot', revision })
  const blobs = new Map()
  const results = new Map()
  for (const node of order) {
    const { name, inputs } = node
    for (const glob of node.globs ?? []) host.observe?.({ node: name, op: 'glob', ...glob })
    const tree = new Map()
    let temporary = 0
    for (const input of inputs ?? []) {
      if (typeof input !== 'string') {
        const output = results.get(input.from)
        account.reserve(name, output.size)
        temporary += output.size
        tree.set(input.path, new Uint8Array(await output.arrayBuffer()))
        continue
      }
      const value = files.get(input)
      if (dynamic) tree.set(input, null)
      else if (value instanceof Uint8Array) tree.set(input, value)
      else {
        const hash = value?.sha256
        if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || !host.blob) throw new Error(`Missing bytes for ${input}`)
        if (!blobs.has(hash)) {
          const copy = await host.blob(hash, account.available(name))
          if (!(copy instanceof Uint8Array)) throw new Error(`Missing blob for ${input}`)
          account.reserve(name, copy.length)
          if (await sha256(copy) !== hash) throw new Error(`SHA-256 mismatch for ${input}`)
          blobs.set(hash, copy)
        }
        tree.set(input, blobs.get(hash))
      }
    }
    try {
      const binary = await compile(compiler, tree, node, host, account, revision, pin)
      if (keep.has(name) || last.has(name)) results.set(name, binary)
      else account.release(binary.size)
    } catch (error) {
      if (error instanceof MemoryLimit) throw error
      throw new Error(`${name}: ${error.message}`, { cause: error })
    }
    account.release(temporary)
    for (const input of inputs ?? []) {
      if (!dynamic && lastFile.get(input) === name) {
        const value = files.get(input)
        if (value instanceof Uint8Array) account.release(value.length)
        else if (lastBlob.get(value.sha256) === name && blobs.has(value.sha256)) {
          account.release(blobs.get(value.sha256).length)
          blobs.delete(value.sha256)
        }
        files.delete(input)
      }
      if (last.get(input.from) === name && !keep.has(input.from) && results.has(input.from)) {
        account.release(results.get(input.from).size)
        results.delete(input.from)
      }
    }
    if (dynamic && await host.revision() !== revision) throw new Error('Snapshot changed during graph execution')
  }
  return results
}

// A trailing slash puts a file immediately before its descendants, even
// when another file such as `a.txt` sorts between `a` and `a/b`.
function indexPaths(tree) {
  const paths = Array.from(tree.keys(), path => path + '/').sort()
  for (let i = 1; i < paths.length; i++) {
    if (paths[i].startsWith(paths[i - 1])) throw new Error(`File used as directory: ${paths[i - 1].slice(0, -1)}`)
  }
  return paths
}

async function compile(compiler, tree, { entry, target, name: node, inputs }, host, account, revision, pin) {
  const discover = inputs === undefined
  const index = indexPaths(tree)
  function directory(path) {
    if (tree.has(path)) return null
    const prefix = path ? path + '/' : ''
    let lo = 0, hi = index.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (index[mid] < prefix) lo = mid + 1
      else hi = mid
    }
    if (path && !index[lo]?.startsWith(prefix)) return null
    const names = new Set()
    for (let i = lo; i < index.length && index[i].startsWith(prefix); i++) {
      names.add(index[i].slice(prefix.length, index[i].indexOf('/', prefix.length)))
    }
    return [...names]
  }
  const dynamic = discover || [...tree.values()].includes(null)
  if (dynamic && !WebAssembly.Suspending) throw new Error('Dynamic files require WebAssembly Promise Integration')
  if (discover && (!host.list || !host.read)) throw new Error('Provide host.list and host.read or declare inputs')
  const suspend = fn => dynamic ? new WebAssembly.Suspending(fn) : fn
  const reads = new Map()
  const listings = new Map()
  const decoder = new TextDecoder()
  const paths = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const args = ['.agua-host', 'build', entry, '--target', target, '-o', '.agua-output'].map(s => encoder.encode(s + '\0'))
  // Agua reads or lists one input at a time, closing it before opening the next.
  let opened, input, entries, position
  let borrowed = 0, written = 0, logged = 0
  async function listing(path) {
    if (listings.has(path)) return listings.get(path)
    const sorted = await listNames(path, host, revision, pin)
    listings.set(path, sorted)
    return sorted
  }
  const output = []
  const messages = []
  const exit = new Error('exit')
  const unsupported = () => 52 // WASI ENOSYS
  // memory.grow detaches previous views. Agua passes one iovec per call.
  const view = () => new DataView(memory.buffer)
  const put = (at, n) => view().setUint32(at, n, true)
  const buffer = at => new Uint8Array(memory.buffer, view().getUint32(at, true), view().getUint32(at + 4, true))
  const { memory, _start } = new WebAssembly.Instance(compiler, { wasi_snapshot_preview1: {
    args_sizes_get(count, size) {
      put(count, args.length)
      put(size, args.reduce((n, arg) => n + arg.length, 0))
      return 0
    },
    args_get(list, at) {
      for (const arg of args) {
        put(list, at)
        new Uint8Array(memory.buffer, at, arg.length).set(arg)
        list += 4
        at += arg.length
      }
      return 0
    },
    environ_sizes_get(count, size) { put(count, 0); put(size, 0); return 0 },
    environ_get() { return 0 },
    path_open: suspend(function open(dir, lookup, at, size, flags, rights, inherited, mode, result) {
      if (dir !== 3) return 8
      if (size >= 4096) return 37 // ENAMETOOLONG, before removing relative components
      const parents = []
      const path = normalize(paths.decode(new Uint8Array(memory.buffer, at, size)), parents)
      if (path === null) return 44
      for (const parent of parents) {
        checkPath(parent)
        if (discover && !listings.has(parent)) return listing(parent).then(() => open(dir, lookup, at, size, flags, rights, inherited, mode, result))
        if (discover ? !listings.get(parent) : !directory(parent)) return 44
      }
      if (size && flags === 0 && !['.agua-host', '.program', '.agua-output'].includes(path)) {
        if (path) checkPath(path)
        entries = discover ? null : directory(path)
        if (!discover && !tree.has(path) && !entries) return 44
        opened = path || '.'
        input = tree.get(path) ?? undefined
        position = 0
        put(result, 4)
      } else if (path === '.agua-output' && flags === 9) { // create and truncate
        account.release(written)
        written = output.length = 0
        put(result, 5)
      } else return 44 // ENOENT, including the compiler cache
      return 0
    }),
    // Both list and read start with path_open. The first seek distinguishes a
    // file from a directory without an extra host query for each open.
    fd_seek: suspend(function seek(fd, offset, from, result) {
      if (fd !== 4 || offset !== 0n || (from !== 0 && from !== 2)) return 28
      if (opened === '.') return 31 // EISDIR, even when the provider would return bytes
      if (dynamic && !entries && input === undefined) {
        return Promise.resolve(host.read(opened, revision, account.available(node))).then(async value => {
          input = value == null ? null : inputBytes(value, account, node)
          borrowed = input?.length ?? 0
          const hash = input ? await sha256(input) : null
          pin('read', opened, hash)
          reads.set(opened, hash)
          return seek(fd, offset, from, result)
        })
      }
      if (input && !reads.has(opened)) reads.set(opened, input)
      if (!input) return entries ? 31 : 44
      position = from === 0 ? 0 : input.length
      view().setBigUint64(result, BigInt(position), true)
      return 0
    }),
    fd_read(fd, at, count, done) {
      if (!input) return entries ? 31 : 44
      if (fd !== 4 || count !== 1) return 28
      const dest = buffer(at)
      const chunk = input.subarray(position, position + dest.length)
      dest.set(chunk)
      position += chunk.length
      put(done, chunk.length)
      return 0
    },
    // runtime/web.agua consumes the next cookie and name from each WASI dirent.
    fd_readdir: suspend(function list(fd, at, size, cookie, done) {
      if (discover && !listings.has(opened)) {
        return listing(opened).then(() => list(fd, at, size, cookie, done))
      }
      if (!listings.has(opened)) listings.set(opened, entries?.sort())
      entries = listings.get(opened)
      if (entries === null) return 44
      if (fd !== 4 || !entries) return 54
      let used = 0
      for (let i = Number(cookie); i < entries.length; i++) {
        const name = encoder.encode(entries[i])
        if (used + 24 + name.length > size) break
        view().setBigUint64(at + used, BigInt(i + 1), true)
        put(at + used + 16, name.length)
        new Uint8Array(memory.buffer, at + used + 24, name.length).set(name)
        used += 24 + name.length
      }
      put(done, used)
      return 0
    }),
    fd_write(fd, at, count, done) {
      if (count !== 1 || (fd !== 1 && fd !== 2 && fd !== 5)) return 28
      const chunk = buffer(at)
      account.reserve(node, chunk.length)
      if (fd === 5) {
        written += chunk.length
        output.push(chunk.slice())
      } else {
        logged += chunk.length
        messages.push(decoder.decode(chunk, { stream: true }))
      }
      put(done, chunk.length)
      return 0
    },
    fd_close(fd) {
      if (fd === 4) {
        input = undefined
        account.release(borrowed)
        borrowed = 0
      }
      return 0
    },
    path_unlink_file() { return 44 },
    path_create_directory: unsupported, path_remove_directory: unsupported,
    path_rename: unsupported, poll_oneoff: unsupported, random_get: unsupported,
    clock_time_get(id, precision, at) {
      view().setBigUint64(at, BigInt(Math.floor((id === 0 ? Date.now() : performance.now()) * 1e6)), true)
      return 0
    },
    proc_exit(code) {
      if (code === 102 && messages.join('').includes('out of memory')) throw new MemoryLimit(node, 'wasm', account.wasm)
      if (code !== 0) throw new Error((messages.join('') + decoder.decode()).trim() || `Agua exited with ${code}`)
      throw exit
    },
  } }).exports
  try {
    if (dynamic) await WebAssembly.promising(_start)()
    else _start()
  } catch (error) {
    if (error !== exit) throw error
  } finally {
    if (host.observe) {
      for (const [path, names] of listings) host.observe({ node, op: 'list', path, names })
      for (const [path, value] of reads) host.observe({ node, op: 'read', path, sha256: value instanceof Uint8Array ? await sha256(value) : value })
    }
  }
  if (!output.length) throw new Error('Agua produced no executable')
  account.reserve(node, written)
  const binary = new Blob(output, { type: target === 'wasm' ? 'application/wasm' : 'application/octet-stream' })
  account.release(written + logged)
  account.report(node, memory)
  return binary
}
