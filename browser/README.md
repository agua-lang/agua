# Build Agua in a browser

Run `sh tools/browser.sh` from the repository root with `build/agua` available. Serve
`build/browser` over HTTPS or localhost, for example with `python3 -m http.server --directory build/browser`.
Open `http://localhost:8000`, edit `main.agua`, choose a target and click **Build**. The editor
never uploads your source or runs the download. Cancel stops the compiler worker.

On Unix, give the download execute permission before running it. Phone targets produce
executables, not installable app bundles. Wasm programs need a WASI host.

## Pass the workspace directly

Import the generated module from your page or Node application. Keep the generated `.mjs`
files and `agua.wasm` together. `Agua` loads its own compiler and reuses the compiled module
for successive runs with the same Wasm ceiling.

```js
import { Agua } from './agua.mjs'

const agua = new Agua({ limits: { memory: 64 * 1024 * 1024, concurrency: 2, timeout: 30000 } })
const graph = { nodes: [{ name: 'app', entry: 'src', target: 'linux-arm64' }] }
const files = {
  'src/main.agua': 'fn main() needs Console { Console.print(embed "message.txt") }',
  'src/message.txt': 'Hello from Agua!',
}
const binaries = await agua.run({ graph, files })
const executable = binaries.get('app') // Blob
```

Use a plain object with paths as keys. Values may be text, unshared `Uint8Array` views or
`{ sha256 }` references. For references pass `agua.run({ graph, files }, { blob })` with an
authorized `async blob(hash)` returning bytes. Agua verifies the lowercase hex SHA-256 before
mounting them. Inline workspaces need no filesystem callbacks or Promise Integration.
Agua rejects unpaired UTF-16 surrogates in inline and provider text instead of replacing
them during UTF-8 encoding. Use `Uint8Array` to pass exact bytes.

## Let Agua ask for files instead

Supply exactly one of `files` and `provider`. With WebAssembly JavaScript Promise Integration,
the compiler pauses while the host reads files. This example serves the same project as above:

```js
const provider = {
  async revision() { return 'demo-v1' },
  async list(path, revision) {
    if (path === '.') return ['src']
    if (path === 'src') return ['main.agua', 'message.txt']
    return null
  },
  async read(path, revision) { return Object.hasOwn(files, path) ? files[path] : null },
}
const result = await agua.run({ graph, provider })
```

`revision()` identifies an immutable snapshot with a nonempty string. Serve the supplied revision
on every request. `list` returns immediate child names, `[]` for an empty directory and `null`
for files or missing paths. `read` returns text, unshared bytes or `null` for a missing file.
For explicit files and indexed glob matches, Agua checks that the parent lists each file and `list` on the
file returns `null`. This catches missing files and directories even if the compiler never
opens them. Agua checks all nodes for mount conflicts before requesting any file contents.
Throw for service failures. Authorize every operation, including direct `embed` reads and
directory listings. A graph can request the entire workspace. Never expose an unrestricted disk.

The runner checks the revision after every node. Across all nodes, a successful lookup must
agree with observed directory listings, and no file can also be a directory or an ancestor
of another file. These checks require no extra provider calls.
It cannot detect a provider that lies about a file served only once. It releases bytes at
close and checks the digest on reread.

## Use the same graph with either source

`run` invokes `agua build` once per node in dependency order. Import `targets` from `agua.mjs`
for the CLI target names. Use a file, directory or `.` as the entry. Include `gotas.txt`,
`gotas.lock` and dependency trees for projects with packages.

```js
const project = {
  nodes: [
    { name: 'guest', entry: 'guest', target: 'wasm', inputs: [{ glob: 'guest/**/*' }] },
    { name: 'app', entry: 'app', target: 'linux-x64', inputs: [
      'app/main.agua', { from: 'guest', path: 'app/guest.wasm' },
    ] },
  ],
  outputs: ['app'],
}
```

Omit `inputs` to discover files across the authorized workspace. `[]` exposes nothing. An
explicit list exposes only named files, glob matches and mounted results. Overlapping paths
or cycles reject the build. `outputs` defaults to all nodes. Selecting names lets the runner
release intermediates after their last consumer. It still builds every node.

Paths are relative to `.` and use `/`. Supply canonical paths without `.` or `..` components,
leading dashes or backslashes. Each component fits in 255 UTF-8 bytes. `.agua-host`, `.agua-output`
and `.program` are reserved at the root. The Wasm-hosted compiler requires relative `embed`
paths. Sources may use `..` within the workspace. The root `.` is always a directory.
Each path the compiler opens may use at most 4,095 UTF-8 bytes, including the source folder
and any `.` or `..` components before normalization.

`*` matches zero or more characters within a name, `?` one character, and a whole `**` component
zero or more path components. Agua expands globs from inline names or `list`. A provider may
accelerate this with `glob(pattern, revision)` returning all matching file paths. Agua checks
each match but relies on the provider to return the complete set.

## Share a budget across builds

```js
const options = { memory: 32 * 1024 * 1024, onUsage: console.log }
await Promise.all([
  agua.run({ graph, files }, options),
  agua.run({ graph, provider }, options),
])
```

Each `Agua` defaults to 128 MiB, one concurrent run and no timeout. A run reserves the full
budget unless you specify a smaller `memory` in bytes. Runs wait in submission order until
both memory and a worker slot are available. Keep workspaces unchanged until completion:
the runner snapshots selected inline files after validating the graph and expanding globs. It copies only
the supplied views and transfers those copies to the worker. Nodes within a graph run serially.

Three quarters of each reservation, rounded down to 64 KiB pages, go to Wasm. The rest covers
managed inputs, UTF-8 diagnostics, outputs and temporary copies for creating and mounting blobs.
`onUsage` reports `node`, `wasm`, `buffers` before cleanup, `peakBuffers` and the reservation
`limit` in bytes. A `memory_limit` error identifies `node`, `resource` (`reservation`, `wasm`
or `buffers`) and `limit`. No partial binaries are returned.

`timeout` is in milliseconds from submission, including queue time. Expiry rejects with
`code: 'timeout'`. Pass an `AbortSignal` as `options.signal` to cancel. Both stop the worker.
Runs with the same Wasm ceiling share a pending compiler download. Cancelling or timing out
the last waiting run aborts the download so the next run can retry.
They cannot interrupt synchronous caller code or undo I/O already started by a provider.
Allow separately for caller data, callbacks, graph and directory metadata, compiler loading,
engine overhead, garbage collection and returned blobs. The host still needs its own limits.

Agua accepts up to 100,000 nodes, input declarations, inline paths and output names combined,
and up to 100,000 entries per provider listing or glob response. Metadata strings sent to the
worker may contain up to 4,096 UTF-16 code units each and 8,388,608 in total per run. The worker
indexes inline paths without building a tree of all their prefixes. For provider lookups it
tracks up to 100,000 parent directories and 8,388,608 UTF-16 units of distinct observed paths
and ancestors. It caps expansion at 1,000,000 steps, counting mounts, inline glob candidates and directory
traversal. A separate 10,000,000-unit budget counts pattern and candidate elements and
matcher states visited or added across all globs in a run. Exceeding it rejects the graph
rather than returning partial matches. The worker plans dependencies and measures UTF-8
file sizes off the page thread.

## Replay a graph without sending callbacks

Send JSON containing `{ graph, revision }`. The receiver supplies its own authorized provider
and calls `agua.run({ graph, revision, provider })`. Agua rejects a different revision before
reading files. For inline replay, use strings or digest references in JSON, not typed arrays.
The optional synchronous `options.observe` receives a `snapshot` event with the provider revision
or a digest of the selected inline paths and content hashes. `glob`, `list` and `read` events
report node names, matches, listings and file hashes. These alone are not a cache key.

This API does not upload files or schedule remote work. An executor must authenticate requests,
authorize the snapshot and bind results to the compiler, graph and inputs. Each node has a
fresh WASI instance, an empty environment, a clock, read-only inputs and one output. The guest
cannot access disk, registry, network, persistent cache or subprocesses such as `wasm-opt`.
Process layers still require a native output target.
