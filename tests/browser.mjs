import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [agua, folder] = process.argv.slice(2)
const cwd = resolve(folder, 'browser')
mkdirSync(cwd)
const out = join(cwd, 'reference')
const wasm = join(cwd, 'agua.wasm')
execFileSync(agua, ['build', 'compiler', '--target', 'wasm', '-o', wasm])
for (const file of readdirSync('browser').filter(f => f.endsWith('.mjs'))) copyFileSync(join('browser', file), join(cwd, file))
const { Agua, targets } = await import(pathToFileURL(join(cwd, 'agua.mjs')))
const runner = new Agua()
const compiler = readFileSync(wasm)
const revision = () => 'snapshot'
const sources = new Map()
for (const dir of ['compiler', 'runtime']) {
  for (const file of readdirSync(dir, { recursive: true })) {
    const path = `${dir}/${file.replaceAll('\\', '/')}`
    if (/\.(agua|txt|js|c)$/.test(path)) sources.set(path, readFileSync(path))
  }
}
const self = { name: 'agua', entry: 'compiler', target: 'wasm' }
const rebuilt = await runner.run({ graph: { nodes: [self] }, files: Object.fromEntries(sources) })
assert.ok(compiler.equals(Buffer.from(await rebuilt.get('agua').arrayBuffer())), 'compiler reproduces itself')
if (WebAssembly.Suspending) {
  const dynamic = await runner.run({ graph: { nodes: [self] }, provider: {
    revision,
    async list(path) { return [...new Set([...sources.keys()].filter(p => p.startsWith(path + '/')).map(p => p.slice(path.length + 1).split('/')[0]))].reverse() },
    async read(path) { return sources.get(path) },
  } })
  assert.ok(compiler.equals(Buffer.from(await dynamic.get('agua').arrayBuffer())), 'dynamic compiler reproduces itself')
}

const main = { name: 'main', entry: 'main.agua', target: 'wasm', inputs: ['main.agua'] }
async function single(source, target = 'wasm') {
  const result = await runner.run({ graph: { nodes: [{ ...main, target }] }, files: { 'main.agua': source } })
  return result.get('main')
}
await assert.rejects(single('fn main() { missing() }'), /unknown_name.*\n.*main.agua:1:13/)
await assert.rejects(single('fn main() { let x = embed "../README.md" }'), /cannot_embed/)
const processes = readFileSync('tests/processes.agua', 'utf8')
await assert.rejects(single(processes), /process layers need a native build/)
for (const target of targets) {
  const source = target === 'linux-x64' ? processes : readFileSync('examples/hello.agua', 'utf8')
  // Trap locations include the source name. Both compilers must see main.agua.
  writeFileSync(join(cwd, 'main.agua'), source)
  execFileSync(resolve(agua), ['build', 'main.agua', '--target', target, '-o', out], { cwd })
  const binary = await single(source, target)
  assert.deepEqual(Buffer.from(await binary.arrayBuffer()), readFileSync(out), target)
}

// Supply a locked sibling package, an embedded asset and the output of a later node.
const files = new Map([
  ['main.agua', 'fn main() needs Console { Console.print(embed "title.txt") }'],
  ['title.txt', 'café'],
  ['app/main.agua', 'fn main() needs Console { Console.print(label::show(title()) ++ embed "child.wasm") }'],
  ['app/title.agua', 'fn title() -> Str { embed "../title.txt" }'],
  ['app/gotas.txt', 'label ../label\n'],
  ['label/show.agua', 'pub fn show(s: Str) -> Str { "[" ++ s ++ "]" }'],
])
for (const dir of ['app', 'label']) mkdirSync(join(cwd, dir))
for (const [path, text] of files) writeFileSync(join(cwd, path), text)
execFileSync(resolve(agua), ['lock', 'app'], { cwd })
files.set('app/gotas.lock', readFileSync(join(cwd, 'app/gotas.lock')))
execFileSync(resolve(agua), ['build', 'main.agua', '--target', 'wasm', '-o', 'app/child.wasm'], { cwd })
execFileSync(resolve(agua), ['build', 'app', '--target', 'linux-x64', '-o', out], { cwd })
const child = { ...main, inputs: ['main.agua', 'title.txt'] }
const parent = { name: 'app', entry: 'app', target: 'linux-x64', inputs: [
  ...[...files.keys()].filter(path => path !== 'main.agua'), { path: 'app/child.wasm', from: 'main' },
] }
const nodes = [parent, child]
const title = Buffer.from(files.get('title.txt'))
const sha256 = createHash('sha256').update(title).digest('hex')
files.set('title.txt', { sha256 })
let reads = 0
const workspace = (nodes, outputs) => ({ graph: { nodes, outputs }, files: Object.fromEntries(files) })
const result = await runner.run(workspace(nodes), { async blob(hash) {
  assert.equal(hash, sha256)
  reads++
  return title
} })
assert.equal(reads, 1)
assert.deepEqual(Buffer.from(await result.get('app').arrayBuffer()), readFileSync(out))
await assert.rejects(runner.run(workspace(nodes), { blob: () => Buffer.from('wrong') }), /SHA-256 mismatch/)
await assert.rejects(runner.run(workspace([main])), /cannot_embed/)
for (const [input, failure] of [
  ['../outside', /Invalid snapshot path/], ['.program', /Invalid snapshot path/],
  ['main.agua', /Duplicate input/], ['missing', /Missing input/],
  [{ path: 'title.txt', from: 'app' }, /Build cycle/],
]) {
  await assert.rejects(runner.run(workspace([parent, { ...main, inputs: ['main.agua', input] }])), failure)
}
const MiB = 1024 * 1024
files.set('unused', new Uint8Array(5 * MiB))
const project = workspace(nodes, ['app'])
for (const memory of [32, 16, 8, 6, 1]) {
  const usage = []
  const pending = runner.run(project, { memory: memory * MiB, blob: () => title, onUsage: u => usage.push(u) })
  try {
    const binaries = await pending
    assert.ok(memory > 1)
    assert.deepEqual([...binaries.keys()], ['app'])
    assert.deepEqual(Buffer.from(await binaries.get('app').arrayBuffer()), readFileSync(out))
    assert.deepEqual(usage.map(u => u.node), ['main', 'app'])
    for (const u of usage) assert.ok(u.wasm + u.peakBuffers <= memory * MiB)
  } catch (error) {
    if (memory >= 16) throw error
    assert.equal(error.code, 'memory_limit')
    assert.equal(error.resource, 'wasm')
    assert.equal(error.limit, memory * MiB * 0.75)
    if (memory === 6) assert.equal(error.node, 'main')
  }
}
const retained = []
await runner.run(workspace([...nodes, { ...child, name: 'again' }], []), {
  blob: () => title, onUsage: u => retained.push(u.buffers),
})
assert.equal(retained.at(-1), result.get('main').size + title.length + Buffer.byteLength(files.get('main.agua')))
const tooBig = workspace([{ ...child, inputs: [...child.inputs, 'unused'] }])
await assert.rejects(runner.run(tooBig, { memory: 16 * MiB }), { code: 'memory_limit', resource: 'buffers' })
const badPath = 'fn main() needs Console { Console.print(embed "unknown/../title.txt") }'
await assert.rejects(runner.run({ graph: { nodes: [child] }, files: { 'main.agua': badPath, 'title.txt': title } }), /cannot_embed/)
files.set('title.txt', 'changed')
const edited = await runner.run(workspace([child, parent]))
assert.ok(!readFileSync(out).equals(Buffer.from(await edited.get('app').arrayBuffer())))
files.set('label/show.agua', 'pub fn show(s: Str) -> Str { s }')
await assert.rejects(runner.run(workspace(nodes)), /changed since `agua lock`/)

const open = { name: 'one', entry: 'main.agua', target: 'wasm' }
const inline = { 'main.agua': files.get('main.agua'), 'title.txt': 'café' }
const patterns = { ...main, inputs: [{ glob: '**/*' }] }
const graph = { nodes: [open, patterns, { ...child, name: 'explicit' }] }
const expected = readFileSync(join(cwd, 'app/child.wasm'))
const cold = new Agua({ limits: { concurrency: 2 } })
for (const shared of [false, true]) {
  const controller = new AbortController()
  const run = signal => cold.run({ graph: { nodes: [open] }, files: inline }, { signal, memory: (shared ? 32 : 16) * MiB })
  const cancelled = assert.rejects(run(controller.signal), { name: 'AbortError' })
  const other = shared && run()
  controller.abort()
  const binaries = await (other || run())
  await cancelled
  assert.deepEqual(Buffer.from(await binaries.get('one').arrayBuffer()), expected)
}
for (const bad of ['\ud800', '\udfff']) {
  await assert.rejects(single(`fn main() {} // ${bad}`), /unpaired surrogate/)
}
await single('fn main() {} // 🌊 �')
const longNames = { 'main.agua': 'fn main() {}' }
for (let i = 0; i < 400; i++) longNames['a'.repeat(240) + i] = ''
const match = glob => runner.run({ graph: { nodes: [{ ...open, inputs: ['main.agua', { glob }] }] }, files: longNames })
await match('*z')
await assert.rejects(match('*a'.repeat(125) + 'z'), /Glob matching limit/)
const snapshots = []
for (const entries of [inline, { 'title.txt': title, 'main.agua': inline['main.agua'] }]) {
  const bins = await runner.run({ graph, files: entries }, { observe(e) { if (e.op === 'snapshot') snapshots.push(e.revision) } })
  for (const binary of bins.values()) assert.deepEqual(Buffer.from(await binary.arrayBuffer()), expected)
}
assert.match(snapshots[0], /^[a-f0-9]{64}$/)
assert.equal(snapshots[0], snapshots[1])
await assert.rejects(runner.run({ graph, files: inline, provider: {} }), /either files or provider/)
await assert.rejects(runner.run({ graph, files: inline, revision: 'wrong' }), /revision mismatch/)
await assert.rejects(runner.run({ graph: { nodes: [{ ...open, inputs: [] }] }, files: inline }), /cannot read/)

// A later invalid mount must not cause any earlier file or blob fetch.
const overlap = { ...patterns, inputs: [{ glob: '*.agua' }, 'main.agua'] }
let fetched = false
await assert.rejects(runner.run({ graph: { nodes: [open, overlap] }, files: {
  get 'main.agua'() { fetched = true; return { sha256 } },
} }, { blob: assert.fail }), /Duplicate input: main.agua/)
assert.equal(fetched, false)
const conflict = { ...main, inputs: ['main.agua', { path: 'main.agua/child', from: 'one' }] }
await assert.rejects(runner.run({ graph: { nodes: [open, conflict] }, files: { 'main.agua': { sha256 } } },
  { blob: assert.fail }), /File used as directory/)

// The leaf reports its own compiler error regardless of the graph depth.
const chain = Array.from({ length: 5000 }, (_, i) => ({ ...open, name: `n${i}`,
  inputs: i === 4999 ? [] : [{ path: 'child', from: `n${i + 1}` }],
}))
await assert.rejects(runner.run({ graph: { nodes: chain }, files: {} }), /n4999: cannot read/)
chain.at(-1).inputs.push({ path: 'child', from: 'n0' })
await assert.rejects(runner.run({ graph: { nodes: chain }, files: {} }), /Build cycle/)
await assert.rejects(runner.run({ graph: { nodes: Array(100001).fill(open) }, files: {} }), /metadata limit/)
await assert.rejects(runner.run({ graph: { nodes: [open], outputs: ['x'.repeat(4097)] }, files: {} }), /metadata limit/)
await assert.rejects(runner.run({ graph: { nodes: [open], outputs: [new Uint8Array(1)] }, files: {} }), /metadata string/)

const padded = './'.repeat(2043)
const atLimit = { ...inline, 'main.agua': inline['main.agua'].replace('title.txt', padded + 'title.txt') }
const accepted = await runner.run({ graph: { nodes: [open] }, files: atLimit })
assert.deepEqual(Buffer.from(await accepted.get('one').arrayBuffer()), expected)
// The two padded paths have the same character count but occupy 4095 and 4096 bytes.
for (const path of ['title.txt/', 'title.txt/.', '/title.txt', '//title.txt', 'title.txt\0ignored', padded + 'titlé.txt']) {
  const entries = { ...inline, 'titlé.txt': title, 'main.agua': `fn main() needs Console { Console.print(embed "${path}") }` }
  const graph = { nodes: [open] }
  const error = path.includes('\0') ? /cannot_embed.*NUL byte/ : /cannot_embed/
  if (path.includes('\0')) {
    writeFileSync(join(cwd, 'nul.agua'), entries['main.agua'])
    assert.throws(() => execFileSync(resolve(agua), ['build', 'nul.agua', '-o', out], { cwd, stdio: 'pipe' }),
      e => e.status === 2 && error.test(String(e.stdout) + e.stderr))
  }
  await assert.rejects(runner.run({ graph, files: entries }), error)
  if (WebAssembly.Suspending) await assert.rejects(runner.run({ graph, provider: {
    revision, list: path => path === '.' ? Object.keys(entries) : null,
    read(path) { assert.equal(path, 'main.agua'); return entries[path] },
  } }), error)
}
await assert.rejects(runner.run({ graph: { nodes: [child] }, files: {
  ...inline, a: '', 'a.txt': '', 'a/b': '',
} }), /File used as directory: a/)
const deep = 'a/'.repeat(500) + 'title.txt'
const deepFiles = { 'main.agua': inline['main.agua'].replace('title.txt', deep), [deep]: title }
const deepBuild = await runner.run({ graph: { nodes: [open] }, files: deepFiles })
assert.deepEqual(Buffer.from(await deepBuild.get('one').arrayBuffer()), expected)

// Hold two workers at their first blob read. Neither a third slot nor spare
// bytes alone may admit another build. Cancelling must return both resources.
const blocked = { graph: { nodes: [child] }, files: { ...inline, 'title.txt': { sha256 } } }
for (const [memory, concurrency] of [[32, 3], [48, 2]]) {
  const pool = new Agua({ limits: { memory: memory * MiB, concurrency, timeout: 10000 } })
  const started = Promise.withResolvers()
  const controller = new AbortController()
  let waiting = 0
  const options = { memory: 16 * MiB, signal: controller.signal, blob() {
    if (++waiting === 2) started.resolve()
    return new Promise(() => {})
  } }
  const first = pool.run(blocked, options)
  const second = pool.run(blocked, options)
  const stopped = Promise.all([first, second].map(p => assert.rejects(p, { name: 'AbortError' })))
  await Promise.race([started.promise, stopped])
  let copied = false
  const queued = pool.run({ graph: blocked.graph, get files() { copied = true; return inline } }, { memory: 16 * MiB })
  assert.equal(copied, false)
  controller.abort()
  await stopped
  assert.deepEqual(Buffer.from(await (await queued).get('main').arrayBuffer()), expected)
  await assert.rejects(pool.run(blocked, { memory: memory * MiB + 1 }), { code: 'memory_limit', resource: 'reservation' })
}
const timed = new Agua({ limits: { timeout: 1000 } })
const oversized = { graph: { nodes: [open] }, files: { 'main.agua': ' '.repeat(8 * MiB) } }
await assert.rejects(runner.run(oversized, { memory: 16 * MiB }), { code: 'memory_limit', resource: 'buffers' })
const short = new Agua({ limits: { timeout: 1 } })
await assert.rejects(short.run(oversized), { code: 'timeout' })
await assert.rejects(timed.run(blocked, { blob: () => new Promise(() => {}) }), { code: 'timeout' })
assert.deepEqual(Buffer.from(await (await timed.run({ graph: blocked.graph, files: inline })).get('main').arrayBuffer()), expected)

if (!WebAssembly.Suspending) process.exit(0)
const events = []
const provider = {
  revision, list: path => path === '.' ? Object.keys(inline) : null,
  read: (path, rev) => { assert.equal(rev, revision()); return inline[path] },
}
const missing = { nodes: [{ ...main, inputs: ['main.agua', 'absent'] }] }
await assert.rejects(runner.run({ graph: missing, provider: { ...provider, read: assert.fail } }), /Missing input: absent/)
await assert.rejects(runner.run({ graph: missing, provider: {
  revision, read: assert.fail, list: path => path === '.' ? ['main.agua', 'absent'] : path === 'absent' ? [] : null,
} }), /Expected file: absent/)
await assert.rejects(runner.run({ graph: { nodes: [open, overlap] }, provider: { ...provider, read: assert.fail } }), /Duplicate input/)
const descriptor = JSON.parse(JSON.stringify({ graph, revision: revision() }))
const replay = await runner.run({ ...descriptor, provider })
for (const binary of replay.values()) assert.deepEqual(Buffer.from(await binary.arrayBuffer()), expected)
const dynamic = await runner.run({ graph: { nodes: [patterns] }, provider: {
  ...provider,
  list: path => path === '.' ? [...Object.keys(inline), 'unused.txt'] : null,
  async glob(pattern) {
    assert.equal(pattern, '**/*')
    return ['unused.txt', 'title.txt', 'main.agua']
  },
  async read(path) {
    assert.notEqual(path, 'unused.txt')
    return path === 'title.txt' ? title : files.get(path)
  },
} }, { observe(event) { events.push(event) } })
assert.deepEqual(Buffer.from(await dynamic.get('main').arrayBuffer()), readFileSync(join(cwd, 'app/child.wasm')))
assert.deepEqual(events.find(e => e.op === 'glob').matches, ['main.agua', 'title.txt', 'unused.txt'])
assert.equal(events.find(e => e.path === 'title.txt').sha256, sha256)
const discovered = { nodes: [{ name: 'app', entry: 'app', target: 'wasm' }] }
await assert.rejects(runner.run({ graph: discovered, provider: {
  revision,
  async list() { return ['main.agua'] },
  async read(path) { if (path === 'app/main.agua') return 'fn main() { let text = embed "absent" }' },
} }, { observe(event) { events.push(event) } }), /cannot_embed/)
assert.deepEqual(events.find(e => e.op === 'list').names, ['main.agua'])
assert.equal(events.find(e => e.path === 'app/absent').sha256, null)
await assert.rejects(runner.run({ graph: discovered, provider: { revision, list: async () => ['../private'], read: assert.fail } }), /Invalid snapshot path/)
let generation = 0
const host = {
  revision, list: path => path === '.' ? ['main.agua'] : null,
  async read(path, rev) {
    assert.equal(rev, 'snapshot')
    assert.notEqual(path, 'notes.txt')
    if (path === 'main.agua') return `// embed "notes.txt"\nfn main() {} // ${generation++}`
  },
}
const discover = (provider, nodes = [open]) => ({ graph: { nodes }, provider })
const tree = { revision, list: path => path === '.' ? ['main.agua'] : null,
  read: path => path.endsWith('.agua') ? 'fn main() {}' : null }
for (const [entry, other] of [['.', 'other.agua'], ['main.agua', 'main.agua/sub/child.agua']]) {
  const pair = [{ ...open, entry }, { ...open, name: 'two', entry: other }]
  await assert.rejects(runner.run(discover(tree, pair)), /Snapshot changed/)
  await assert.rejects(runner.run(discover(tree, pair.reverse())), /Snapshot changed/)
}
await runner.run(discover(tree, [open, { ...open, name: 'two', entry: '.' }]))
for (const path of ['.', './', 'sub/..']) {
  await assert.rejects(runner.run(discover({ revision,
    list: p => p === '.' ? ['main.agua', 'sub'] : p === 'sub' ? [] : null,
    read(p) {
      assert.equal(p, 'main.agua')
      return `fn main() needs Console { Console.print(embed "${path}") }`
    },
  }, [{ ...open, entry: '.' }])), /cannot_embed/)
}
await assert.rejects(runner.run(discover({ ...provider, read: () => '\ud800' })), /unpaired surrogate/)
await assert.rejects(runner.run(discover({ ...provider,
  list: path => path === 'main.agua' ? [] : null,
  read: () => 'fn main() needs Console { Console.print(embed "main.agua/") }',
})), /Snapshot changed: kind main.agua/)
await assert.rejects(runner.run(discover({ ...provider, read: assert.fail,
  glob: () => ['main.agua', 'ghost'],
}, [patterns])), /Missing input: ghost/)
await assert.rejects(runner.run(discover({ ...provider, read: assert.fail,
  glob: () => ['main.agua', 'dir'], list: path => path === '.' ? ['main.agua', 'dir'] : path === 'dir' ? [] : null,
}, [patterns])), /Expected file: dir/)
await runner.run(discover(host))
await assert.rejects(runner.run(discover(host, [open, { ...main, name: 'two' }])), /Snapshot changed: read main.agua/)
let version = 0
await assert.rejects(runner.run(discover({ ...host, revision: () => version++ ? 'new' : 'snapshot' })), /Snapshot changed during/)
await assert.rejects(runner.run(discover({
  ...host, read: path => path === 'main.agua' ? badPath : path === 'title.txt' ? title : null,
})), /cannot_embed/)
await assert.rejects(runner.run(discover({
  ...host, glob: () => ['src/sub/main.agua'],
}, [{ ...open, inputs: [{ glob: 'src/*.agua' }] }])), /Outside glob/)
await assert.rejects(runner.run(discover({ ...host, read: () => files.get('unused') }), { memory: 8 * MiB }),
  { code: 'memory_limit', resource: 'buffers', node: 'one' })
