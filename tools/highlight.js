// Agua's Console uses a single WASI buffer per read or write. The lexer sees
// UTF-8 bytes, so slice those same bytes rather than indexing a JS string.
function ranges(program, input) {
  let position = 0
  let output = ''
  const decoder = new TextDecoder()
  const view = () => new DataView(memory.buffer)
  function buffer(at) {
    return new Uint8Array(memory.buffer, view().getUint32(at, true), view().getUint32(at + 4, true))
  }
  const exit = new Error('exit')
  const { memory, _start } = new WebAssembly.Instance(program, { wasi_snapshot_preview1: {
    fd_read(fd, at, count, done) {
      if (fd !== 0 || count !== 1) return 28
      const dest = buffer(at)
      const chunk = input.subarray(position, position + dest.length)
      dest.set(chunk)
      position += chunk.length
      view().setUint32(done, chunk.length, true)
      return 0
    },
    fd_write(fd, at, count, done) {
      if (fd !== 1 || count !== 1) return 28
      const chunk = buffer(at)
      output += decoder.decode(chunk)
      view().setUint32(done, chunk.length, true)
      return 0
    },
    proc_exit(code) { throw code === 0 ? exit : new Error(`Agua exited with ${code}`) },
  } }).exports
  try { _start() } catch (error) { if (error !== exit) throw error }
  return output.trim().split('\n').filter(Boolean)
}

function highlight(program, code) {
  const input = new TextEncoder().encode(code.textContent)
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const text = (start, end) => decoder.decode(input.subarray(start, end))
  const fragment = document.createDocumentFragment()
  let offset = 0
  for (const range of ranges(program, input)) {
    const [start, end, kind] = range.split(' ')
    const span = document.createElement('span')
    span.className = kind
    span.textContent = text(start, end)
    fragment.append(text(offset, start), span)
    offset = Number(end)
  }
  fragment.append(text(offset))
  code.replaceChildren(fragment)
}

const snippets = document.querySelectorAll('code.language-agua')
if (snippets.length && window.WebAssembly) {
  WebAssembly.compileStreaming(fetch(new URL('./highlight.wasm', import.meta.url))).then(program => {
    for (const code of snippets) {
      try { highlight(program, code) } catch (error) { console.warn(error) }
    }
  }).catch(error => console.warn(error))
}
