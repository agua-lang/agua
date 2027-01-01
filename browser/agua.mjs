import { prepare } from './graph.mjs'
import { budget, cappedCompiler, MemoryLimit } from './memory.mjs'
export { targets } from './graph.mjs'

const node = globalThis.process?.versions?.node
const WorkerClass = node ? (await import('node:worker_threads')).Worker : Worker
const source = new URL('./agua.wasm', import.meta.url)

async function load(limit, signal) {
  if (node) return cappedCompiler(await (await import('node:fs/promises')).readFile(source, { signal }), limit)
  const response = await fetch(source, { signal })
  if (!response.ok) throw new Error(`Cannot load Agua: ${response.status}`)
  return cappedCompiler(new Uint8Array(await response.arrayBuffer()), limit)
}

export class Agua {
  #memory
  #concurrency
  #timeout
  #queue = []
  #active = 0
  #used = 0
  #module
  #loading = new Map()

  constructor({ limits: { memory = 128 * 1024 * 1024, concurrency = 1, timeout } = {} } = {}) {
    budget({ limits: { memory } })
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('Invalid concurrency')
    if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647)) throw new RangeError('Invalid timeout')
    this.#memory = memory
    this.#concurrency = concurrency
    this.#timeout = timeout
  }

  // Reserve before copying inputs. FIFO keeps a large graph from starving.
  run(workspace, { memory = this.#memory, signal, observe, onUsage, blob } = {}) {
    return new Promise((resolve, reject) => {
      const { wasm } = budget({ limits: { memory } })
      if (memory > this.#memory) throw new MemoryLimit('workspace', 'reservation', this.#memory)
      signal?.throwIfAborted()
      const deadline = this.#timeout ? performance.now() + this.#timeout : Infinity
      const timeout = () => Object.assign(new Error('Build timed out'), { code: 'timeout' })
      let worker, timer, request, loading, finished = false
      const cancel = () => finish(signal.reason)
      const finish = async (error, result) => {
        if (finished) return
        if (performance.now() >= deadline) {
          error = timeout()
          result = undefined
        }
        finished = true
        request = null
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        if (loading && --loading.users === 0 && this.#loading.get(wasm) === loading) {
          this.#loading.delete(wasm)
          loading.controller.abort()
        }
        const index = this.#queue.indexOf(job)
        if (index >= 0) this.#queue.splice(index, 1)
        else {
          if (worker) await worker.terminate()
          this.#used -= memory
          this.#active--
        }
        if (result) resolve(result)
        else reject(error)
        this.#drain()
      }
      const job = { memory, start: async () => {
        const { graph, provider, files, revision } = workspace
        let remaining = 8 * 1024 * 1024
        function field(value) {
          if (value === undefined) return value
          if (typeof value !== 'string') throw new Error('Expected graph metadata string')
          remaining -= value.length
          if (value.length > 4096 || remaining < 0) throw new Error('Graph metadata limit exceeded')
          return value
        }
        request = prepare({ graph, provider, files, revision }, memory, field)
        if (finished) return
        if (performance.now() >= deadline) return finish(timeout())
        let compiler = this.#module?.wasm === wasm ? this.#module.compiler : null
        if (!compiler) {
          loading = this.#loading.get(wasm)
          if (!loading) {
            const controller = new AbortController()
            loading = { controller, users: 0, promise: load(wasm, controller.signal) }
            this.#loading.set(wasm, loading)
          }
          loading.users++
          try {
            compiler = await loading.promise
            if (!finished) this.#module = { wasm, compiler }
          } finally {
            if (this.#loading.get(wasm) === loading) this.#loading.delete(wasm)
          }
        }
        if (finished) return
        worker = new WorkerClass(new URL('./worker.mjs', import.meta.url), { type: 'module' })
        const receive = async ({ op, args, data, error }) => {
          if (finished) return
          if (performance.now() >= deadline) return finish(timeout())
          try {
            if (error) return finish(Object.assign(new Error(error.message), error))
            if (op === 'done') return finish(null, data)
            if (op === 'observe') return observe(data)
            if (op === 'usage') return onUsage(data)
            const room = op === 'read' || op === 'blob' || op === 'inline' ? args.pop() : null
            let value
            if (op === 'inline') {
              if (!Object.hasOwn(files, args[0])) throw new Error(`Missing input: ${args[0]}`)
              value = files[args[0]]
              if (typeof value?.sha256 === 'string') return worker.postMessage({ sha256: field(value.sha256) })
            } else value = op === 'blob' ? await blob(...args) : await provider[op](...args)
            if (finished) return
            if (performance.now() >= deadline) return finish(timeout())
            if (room && value != null) {
              // UTF-8 needs at least one byte per UTF-16 code unit. Count the
              // exact size in the worker, never by scanning text on the page.
              if (value.length > room.remaining) throw new MemoryLimit(room.node, 'buffers', room.limit)
              if (typeof value === 'string' && op !== 'blob') return worker.postMessage(value)
              if (!(value instanceof Uint8Array) || !(value.buffer instanceof ArrayBuffer)) throw new Error('Expected unshared bytes')
              value = new Uint8Array(value)
              worker.postMessage(value, [value.buffer])
            } else if (value == null) worker.postMessage(null)
            else if (op === 'revision') worker.postMessage(field(value))
            else {
              if (!Array.isArray(value)) throw new Error(`Expected array from ${op}`)
              if (value.length > 100000) throw new Error('Graph metadata limit exceeded')
              worker.postMessage(value.map(field))
            }
          } catch (error) { finish(error) }
        }
        if (node) {
          worker.on('message', receive)
          worker.on('error', finish)
          worker.on('exit', code => finish(new Error(`Worker exited with ${code}`)))
        } else {
          worker.onmessage = event => receive(event.data)
          worker.onerror = event => finish(new Error(event.message || 'Compiler worker failed'))
        }
        worker.postMessage({ compiler, request, glob: !!provider?.glob, blob: !!blob, observe: !!observe, usage: !!onUsage })
        request = null
      }, finish }
      this.#queue.push(job)
      signal?.addEventListener('abort', cancel, { once: true })
      if (this.#timeout) timer = setTimeout(() => finish(timeout()), this.#timeout)
      this.#drain()
    })
  }

  #drain() {
    while (this.#queue.length && this.#active < this.#concurrency) {
      const job = this.#queue[0]
      if (job.memory > this.#memory - this.#used) return
      this.#queue.shift()
      this.#used += job.memory
      this.#active++
      job.start().catch(job.finish)
    }
  }
}
