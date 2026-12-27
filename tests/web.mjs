// The host for programs that the test suite builds for WebAssembly: `node tests/web.mjs run FILE` runs one, and
// `node tests/web.mjs serve FOLDER` asks a Worker for a few pages.
import { WASI } from 'node:wasi'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [verb, path] = process.argv.slice(2)
if (verb === 'run') {
  const wasi = new WASI({ version: 'preview1', args: [path], preopens: { '/': '/' }, returnOnExit: true })
  process.exitCode = wasi.start(new WebAssembly.Instance(new WebAssembly.Module(readFileSync(path)), wasi.getImportObject()))
} else {
  // Workers import a program as a module of its own, which Node does not do.
  const own = "import { readFileSync } from 'node:fs'\nconst program = new WebAssembly.Module(readFileSync(new URL('./program.wasm', import.meta.url)))"
  const file = resolve(path, 'worker.mjs')
  writeFileSync(file, readFileSync(resolve(path, 'worker.js'), 'utf8').replace("import program from './program.wasm'", own))
  const worker = (await import(pathToFileURL(file))).default
  const ask = async (method, at, body) => {
    const answer = await worker.fetch(new Request('http://agua' + at, { method, body }))
    console.log(method, at, answer.status, answer.headers.get('x-query'), await answer.text())
  }
  await ask('GET', '/a?b=1')
  await ask('POST', '/a', 'one\ntwo\n\n')
  await ask('GET', '/trap')
}
