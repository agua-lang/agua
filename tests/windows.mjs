// The test shell on Windows. Pass arguments unchanged, and send both streams to the same file in write order.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, openSync, readFileSync } from 'node:fs'

const [mode, file, cache, command, ...args] = process.argv.slice(2)
const env = { ...process.env, AGUA_CACHE: cache }
const out = openSync(file, 'w')
if (mode === 'dev') {
  // Keep stdin open between edits. Each new line in the script goes down the pipe once.
  const child = spawn(command, args, { env, stdio: ['pipe', out, out] })
  let sent = 0
  const timer = setInterval(() => {
    const input = readFileSync(`${file}.in`)
    if (input.length > sent) child.stdin.write(input.subarray(sent))
    sent = input.length
    if (existsSync(`${file}.end`)) {
      clearInterval(timer)
      child.stdin.end()
    }
  }, 10)
  child.on('exit', code => {
    clearInterval(timer)
    appendFileSync(file, `status ${code}\n`)
  })
} else {
  const options = { env, stdio: ['ignore', out, mode === 'stdout' ? openSync(`${file}.errors`, 'w') : out] }
  if (mode === 'input') {
    options.stdio[0] = 'pipe'
    options.input = 'one\n\n1234567\n12345678\nlast'
  }
  const result = spawnSync(command, args, options)
  if (result.error && result.error.code !== 'ENOENT') throw result.error
  process.exitCode = result.status ?? 127
}
