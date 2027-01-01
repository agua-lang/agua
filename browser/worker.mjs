import { execute } from './graph.mjs'

const port = globalThis.process?.versions?.node ? (await import('node:worker_threads')).parentPort : self

// Each graph executes sequentially, with at most one outstanding host request.
port.onmessage = async ({ data: { compiler, request, glob, blob, observe, usage } }) => {
  const ask = op => (...args) => new Promise(resolve => {
    port.onmessage = event => resolve(event.data)
    port.postMessage({ op, args })
  })
  try {
    const data = await execute(compiler, request, {
      inline: ask('inline'), read: ask('read'), list: ask('list'), revision: ask('revision'),
      glob: glob && ask('glob'), blob: blob && ask('blob'),
      observe: observe ? data => port.postMessage({ op: 'observe', data }) : undefined,
      onUsage: usage ? data => port.postMessage({ op: 'usage', data }) : undefined,
    })
    port.postMessage({ op: 'done', data })
  } catch (error) {
    port.postMessage({ error: { message: error.message, ...error } })
  }
}
