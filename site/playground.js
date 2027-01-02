// Builds the program in the editor with the compiler in /browser, and runs it. The same file also runs as a worker, which holds
// the program, so that one that never ends can be stopped.
if (typeof document === 'undefined') {
  onmessage = async ({ data }) => {
    const decoders = []
    let memory
    const view = () => new DataView(memory.buffer)
    const none = (count, size) => { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return 0 }
    // What a program may ask of the system, which is WASI. 8 is its error for a wrong file, and 52 for what does not exist.
    const wasi = {
      fd_read(fd, at, count, done) { view().setUint32(done, 0, true); return fd === 0 ? 0 : 8 },
      fd_write(fd, at, count, done) {
        if (fd !== 1 && fd !== 2) return 8
        let size = 0
        for (let i = 0; i < count; i++) {
          const from = view().getUint32(at + i * 8, true), long = view().getUint32(at + i * 8 + 4, true)
          const text = (decoders[fd] ??= new TextDecoder()).decode(new Uint8Array(memory.buffer, from, long), { stream: true })
          if (text) postMessage({ text })
          size += long
        }
        view().setUint32(done, size, true)
        return 0
      },
      random_get(at, size) {
        for (let i = 0; i < size; i += 65536) crypto.getRandomValues(new Uint8Array(memory.buffer, at + i, Math.min(65536, size - i)))
        return 0
      },
      clock_time_get(id, precision, at) {
        view().setBigInt64(at, BigInt(Math.round((id === 0 ? Date.now() : performance.now()) * 1e6)), true)
        return 0
      },
      args_sizes_get: none,
      environ_sizes_get: none,
      args_get: () => 0,
      environ_get: () => 0,
      proc_exit(code) { throw { code } },
    }
    try {
      const program = await WebAssembly.compile(data), imports = {}
      for (const { module, name } of WebAssembly.Module.imports(program)) (imports[module] ??= {})[name] = wasi[name] ?? (() => 52)
      const { exports } = await WebAssembly.instantiate(program, imports)
      memory = exports.memory
      exports._start()
      postMessage({ code: 0 })
    } catch (error) {
      postMessage(error.code === undefined ? { text: `${error.message}\n`, code: 1 } : { code: error.code })
    }
  }
} else {
  const { Agua, targets } = await import('/browser/agua.mjs')
  const agua = new Agua()
  const [source, target, button, output] = ['#source', '#target', '#go', 'output'].map(name => document.querySelector(name))
  for (const name of targets) target.add(new Option(`Build for ${name}`, name))
  const asked = new URLSearchParams(location.search).get('target')
  if (targets.includes(asked)) target.value = asked
  let stop = null, url
  const ready = () => { button.textContent = target.value ? 'Build' : 'Run' }

  // Shows a command, and returns how to add what the compiler or the program says.
  function screen(command) {
    const term = document.createElement('pre'), line = document.createElement('i')
    term.className = 'term'
    term.tabIndex = 0
    line.textContent = `$ ${command}\n`
    term.append(line)
    output.replaceChildren(term)
    let room = 20000
    return (text, look) => {
      if (room <= 0) return
      const part = document.createElement('b')
      if (look) part.className = look
      part.textContent = text.slice(0, room)
      room -= text.length
      if (room <= 0) part.textContent += '\n… and more'
      term.append(look ? part : part.textContent)
    }
  }
  function add(...parts) {
    const line = document.createElement('p')
    line.append(...parts)
    output.append(line)
  }

  function run(binary, say, signal) {
    return new Promise((done, failed) => {
      const worker = new Worker(import.meta.url, { type: 'module' })
      const end = (act, value) => { clearTimeout(timer); worker.terminate(); act(value) }
      const timer = setTimeout(() => end(failed, new Error('Stopped after 10 seconds.')), 10000)
      signal.addEventListener('abort', () => end(failed, signal.reason))
      worker.onmessage = ({ data }) => { if (data.text) say(data.text); if (data.code !== undefined) end(done, data.code) }
      worker.onerror = event => end(failed, new Error(event.message || 'The program could not start.'))
      binary.arrayBuffer().then(bytes => worker.postMessage(bytes, [bytes]), error => end(failed, error))
    })
  }

  async function go() {
    if (stop) return stop.abort(new Error('Stopped.'))
    stop = new AbortController()
    const { signal } = stop, name = target.value
    const say = screen(name ? `agua build main.agua --target ${name}` : 'agua run main.agua')
    button.textContent = 'Stop'
    if (url) URL.revokeObjectURL(url)
    url = null
    try {
      const made = await agua.run({ graph: { nodes: [{ name: 'main', entry: 'main.agua', target: name || 'wasm' }] }, files: { 'main.agua': source.value } }, { signal })
      const binary = made.get('main'), size = `${binary.size.toLocaleString('en')} bytes`
      if (name) {
        const link = document.createElement('a')
        link.href = url = URL.createObjectURL(binary)
        link.download = `main-${name}` + (name.startsWith('windows') ? '.exe' : name === 'wasm' ? '.wasm' : '')
        link.textContent = `Download ${link.download}`
        add(link, `, ${size}`)
      } else {
        const code = await run(binary, say, signal)
        add(code ? `It stopped with status ${code}. ` : '', `The whole program is ${size} of WebAssembly.`)
      }
    } catch (error) {
      say(error.message, 'bad')
    }
    stop = null
    ready()
  }
  target.onchange = () => { if (!stop) ready() }
  source.onkeydown = event => {
    if (event.key !== 'Enter' || !event.metaKey && !event.ctrlKey) return
    event.preventDefault()
    if (!stop) go()
  }
  button.onclick = go
  button.disabled = false
  ready()
}
