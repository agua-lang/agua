const page = 65536

export class MemoryLimit extends Error {
  constructor(node, resource, limit) {
    super(`${node}: ${resource} memory limit (${limit} bytes) exceeded`)
    this.code = 'memory_limit'
    this.node = node
    this.resource = resource
    this.limit = limit
  }
}

// The engine enforces the maximum even between host calls. Give it a fixed
// partition so growth can never consume the graph's outstanding I/O reservations.
export function budget(host) {
  const total = host.limits.memory
  if (!Number.isSafeInteger(total) || total <= 0) throw new RangeError('Expected a positive memory budget in bytes')
  const wasm = Math.min(65536, Math.floor(total * 0.75 / page)) * page
  const buffers = total - wasm
  let held = 0
  let peak = 0
  return {
    wasm,
    available(node) { return { node, remaining: buffers - held, limit: buffers } },
    reserve(node, size) {
      if (size > buffers - held) throw new MemoryLimit(node, 'buffers', buffers)
      held += size
      peak = Math.max(peak, held)
    },
    release(size) { held -= size },
    report(node, memory) {
      host.onUsage?.({ node, wasm: memory.buffer.byteLength, buffers: held, peakBuffers: peak, limit: total })
    },
  }
}

// Agua emits one private memory with just a minimum (compiler/wasm.agua).
// Cap that section before compilation. A compiled Module cannot be capped
// retroactively. No change to the guest's imports or the programs it produces.
export async function cappedCompiler(bytes, limit) {
  if (!(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer)) throw new TypeError('Expected Agua compiler bytes')
  let at = 8
  function u32() {
    let value = 0
    for (let shift = 0; shift < 32 && at < bytes.length; shift += 7) {
      const byte = bytes[at++]
      value += (byte & 127) * 2 ** shift
      if (byte < 128) return value
    }
    throw new Error('Invalid Wasm section')
  }
  while (at < bytes.length) {
    const id = bytes[at++]
    const size = u32()
    const end = at + size
    if (id === 5) {
      const start = at
      if (u32() !== 1 || u32() !== 0) break
      const minimum = u32()
      if (at !== end || size >= 124) break
      if (minimum * page > limit) throw new MemoryLimit('compiler', 'wasm', limit)
      const max = []
      for (let n = limit / page; ; n >>>= 7) {
        max.push((n & 127) | (n >= 128 ? 128 : 0))
        if (n < 128) break
      }
      const capped = new Uint8Array(bytes.length + max.length)
      capped.set(bytes.subarray(0, end))
      capped[start - 1] = size + max.length
      capped[start + 1] = 1
      capped.set(max, end)
      capped.set(bytes.subarray(end), end + max.length)
      return WebAssembly.compile(capped)
    }
    at = end
  }
  throw new Error('Expected one private Agua Wasm memory')
}
