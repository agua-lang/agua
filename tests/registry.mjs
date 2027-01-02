// Plays the registry's visitors: people with passkeys, pipelines with tokens, and those who try to get around both.
// `node tests/registry.mjs FOLDER [AGUA]` runs the Worker in FOLDER with SQLite as its database, and AGUA against it.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, createSign, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { crc32, inflateSync } from 'node:zlib'

export const origin = 'https://agua.test'
const registry = `${origin}/gotas`
// Where a path of the registry is: the pages of gotas are next to it, and everything else is in it.
const place = path => path.startsWith('/@') ? origin + path : registry + path.replace(/^\/(?=\?|$)/, '')
export const settings = { ORIGIN: origin, GITHUB_CLIENT_ID: 'id&1', GITHUB_CLIENT_SECRET: 'secret', KEEPERS: 'agua-lang' }

const sha256 = data => createHash('sha256').update(data).digest()
const b64 = data => Buffer.from(data).toString('base64url')
const commit = '714a629c0b401fdce83e847fc9589983fc6f46bc'

// ---- The world outside ----

const issuers = { github: 'https://token.actions.githubusercontent.com', gitlab: 'https://gitlab.com' }
const keys = Object.fromEntries(Object.keys(issuers).map(name => [name, generateKeyPairSync('rsa', { modulusLength: 2048 })]))
const people = { ada: { id: 1, login: 'Ada' }, eve: { id: 2, login: 'eve' }, ada2: { id: 3, login: 'ada' }, unsure: { id: 4, login: 'unsure', verified: false } }
const challenges = new Map()

export async function outside(request) {
  const url = new URL(request.url)
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
  const jwks = name => json({ keys: [{ kid: 'other', kty: 'EC' }, { ...keys[name].publicKey.export({ format: 'jwk' }), kid: name, use: 'sig', alg: 'RS256' }] })
  if (request.url === `${issuers.github}/.well-known/jwks`) return jwks('github')
  if (request.url === `${issuers.gitlab}/oauth/discovery/keys`) return jwks('gitlab')
  if (request.url === 'https://github.com/login/oauth/access_token') {
    const form = new URLSearchParams(await request.text())
    const right = form.get('client_id') === settings.GITHUB_CLIENT_ID && form.get('client_secret') === settings.GITHUB_CLIENT_SECRET
      && challenges.get(form.get('code')) === b64(sha256(form.get('code_verifier')))
    return json(right ? { access_token: form.get('code') } : { error: 'bad_verification_code' })
  }
  const person = people[request.headers.get('authorization')?.slice(7)]
  if (request.url === 'https://api.github.com/user' && person) return json(person)
  if (request.url === 'https://api.github.com/user/emails' && person) {
    return json([{ email: `${person.login}@example.com`, primary: true, verified: person.verified ?? true }])
  }
  return json({ message: `nothing at ${url}` }, 404)
}

// ---- Visitors ----

class Browser {
  constructor(serve) { this.serve = serve; this.cookies = new Map() }
  async ask(path, form, headers = {}) {
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const body = form && new URLSearchParams(form).toString()
    const answer = await this.serve(new Request(place(path), { method: form ? 'POST' : 'GET', body, redirect: 'manual', headers: { cookie, ...(form && { origin }), ...headers } }))
    for (const line of answer.headers.getSetCookie()) {
      assert.match(line, /^__Host-[a-z]+=[^;]*; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=\d+$/)
      const [name, value] = line.split(';')[0].split(/=(.*)/)
      this.cookies.set(name, value)
    }
    return { status: answer.status, to: answer.headers.get('location'), policy: answer.headers.get('content-security-policy'), text: await answer.text() }
  }
  async signIn(name) {
    const start = await this.ask('/sign-in')
    const github = new URL(start.to)
    assert.equal(github.origin + github.pathname, 'https://github.com/login/oauth/authorize')
    assert.equal(github.searchParams.get('client_id'), settings.GITHUB_CLIENT_ID)
    assert.equal(github.searchParams.get('redirect_uri'), `${registry}/signed-in`)
    challenges.set(name, github.searchParams.get('code_challenge'))
    return this.ask(`/signed-in?code=${name}&state=${github.searchParams.get('state')}`)
  }
}

// A device that holds one passkey. Whatever is in `lie` it does wrong.
class Device {
  constructor(kind = 'p256') {
    this.kind = kind
    this.id = randomBytes(20)
    this.keys = kind === 'p256' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('rsa', { modulusLength: 2048 })
  }
  cose() {
    const jwk = this.keys.publicKey.export({ format: 'jwk' })
    const part = name => Buffer.from(jwk[name], 'base64url')
    const hex = text => Buffer.from(text, 'hex')
    return this.kind === 'p256'
      ? Buffer.concat([hex('a5010203262001215820'), part('x'), hex('225820'), part('y')])
      : Buffer.concat([hex('a401030339010020590100'), part('n'), hex('2143'), part('e')])
  }
  answer(page, making, lie = {}) {
    const intent = lie.intent ?? /name="intent" value="([^"]+)"/.exec(page.text)[1]
    const client = Buffer.from(JSON.stringify({ type: making ? 'webauthn.create' : 'webauthn.get', challenge: intent, origin, crossOrigin: false, ...lie.client }))
    const flags = lie.flags ?? (making ? 0x45 : 0x05)
    const size = Buffer.from([0, this.id.length])
    const device = Buffer.concat([sha256(lie.host ?? 'agua.test'), Buffer.from([flags, 0, 0, 0, 0]), ...(making ? [Buffer.alloc(16), size, this.id, this.cose()] : [])])
    const signature = sign('sha256', Buffer.concat([device, sha256(lie.signed ?? client)]), this.keys.privateKey)
    return { intent: lie.sent ?? intent, client: b64(client), device: b64(device), signature: making ? '' : b64(signature), passkey: making ? '' : b64(this.id) }
  }
}

const now = () => Math.floor(Date.now() / 1000)

export function token(provider, change = {}, how = {}) {
  const claims = {
    iss: issuers[provider], aud: registry, iat: now() - 5, nbf: now() - 10, exp: now() + 300, sha: commit,
    ...(provider === 'github'
      ? { event_name: 'push', repository: 'Ada/web', repository_id: '74', run_id: '5', workflow_ref: 'Ada/web/.github/workflows/release.yml@refs/heads/main' }
      : { pipeline_source: 'push', project_path: 'ada/sub/text', project_id: '20', pipeline_id: '6', ci_config_ref_uri: 'gitlab.com/ada/sub/text//.gitlab-ci.yml@refs/heads/main' }),
    ...change,
  }
  const text = `${b64(JSON.stringify({ alg: 'RS256', kid: provider, ...how.head }))}.${b64(JSON.stringify(claims))}`
  const signature = createSign('sha256').update(text).sign((how.keys ?? keys[provider]).privateKey)
  return `${how.text?.(text) ?? text}.${b64(how.signature ?? signature)}`
}

export function pack(files) {
  const size = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b }
  const part = text => [size(Buffer.byteLength(text)), Buffer.from(text)]
  return Buffer.concat(Object.keys(files).sort().flatMap(name => [...part(name), ...part(files[name])]))
}

// `serve` answers a request, `mails` are the emails so far if anyone can see them, and `sql` changes the database.
export async function play(serve, mails, sql, agua) {
  const [ada, eve, nobody] = [new Browser(serve), new Browser(serve), new Browser(serve)]
  const [phone, laptop, stolen, third] = [new Device(), new Device('rsa'), new Device(), new Device()]
  const offer = async (path, data, bearer) => {
    const answer = await serve(new Request(`${registry}/offer/${path}`, { method: 'POST', body: data, headers: bearer ? { authorization: `Bearer ${bearer}` } : {} }))
    return { status: answer.status, text: await answer.text() }
  }
  const act = async (who, device, form, lie) => {
    const page = await who.ask('/confirm', form)
    return page.status === 200 ? who.ask('/done', device.answer(page, page.text.includes('Your browser makes a passkey'), lie)) : page
  }
  const log = async () => (await nobody.ask('/log')).text.trim().split('\n').filter(Boolean)
  const is = (answer, status, part = '') => {
    assert.equal(answer.status, status, answer.text)
    assert.ok((answer.to ?? answer.text).includes(part), `expected ${part} in ${answer.to ?? answer.text}`)
    return answer
  }

  const sent = expected => { if (mails) assert.deepEqual(mails.splice(0).map(m => [m.to, m.subject]), expected) }

  // Signing in, only where it began.
  is(await nobody.ask('/'), 200, 'Nobody has published')
  is(await nobody.ask('/you'), 401)
  is(await nobody.ask('/signed-in?code=ada&state=x'), 400)
  is(await new Browser(serve).signIn('unsure'), 403, 'no verified email')
  is(await ada.signIn('ada'), 303, '/you')
  is(await ada.ask('/you'), 200, '<input name="org"')
  is(await eve.signIn('eve'), 303, '/you')

  // A passkey counts for one action, on one page, by someone who was there.
  is(await ada.ask('/confirm', { action: 'trust', gota: 'web', provider: 'github', repository: 'ada/web', workflow: 'release.yml' }), 403, 'add a passkey')
  is(await ada.ask('/confirm', { action: 'join' }, { origin: 'https://evil.test' }), 403, 'another page')
  is(await ada.ask('/confirm', { action: 'save-passkey' }), 400)
  for (const lie of [{ client: { origin: 'https://evil.test' } }, { client: { type: 'webauthn.get' } }, { client: { crossOrigin: true } }, { client: { crossOrigin: 'false' } }, { client: { challenge: 'AAAA' } }, { host: 'evil.test' }, { flags: 0x41 }]) {
    is(await act(ada, phone, { action: 'join' }, lie), 403, 'not accepted')
  }
  const page = await ada.ask('/confirm', { action: 'join' })
  is(await eve.ask('/done', phone.answer(page, true)), 409, 'confirmed already')
  is(await ada.ask('/done', phone.answer(page, true)), 303, '/you')
  is(await ada.ask('/done', phone.answer(page, true)), 409)
  is(await act(ada, laptop, { action: 'join' }), 409)
  // Someone new needs no step of its own: the first organization comes with a passkey, which then confirms everything else.
  is(await act(eve, stolen, { action: 'found', org: 'eve' }, { flags: 0x41 }), 403, 'not accepted')
  is(await nobody.ask('/@eve'), 404)
  is(await act(eve, stolen, { action: 'found', org: 'eve' }), 303, '/you')
  is(await eve.ask('/@eve'), 200, 'Trust a pipeline')
  is(await eve.ask('/confirm', { action: 'found', org: 'other' }), 200, 'Confirm with a passkey')
  // Someone else has the login that belonged to an account here.
  const later = new Browser(serve)
  await later.signIn('ada2')
  is(await act(later, third, { action: 'join' }), 303)
  is(await later.ask('/you'), 200, '<h1>ada-3</h1>')

  // Another passkey needs one that is there.
  is(await act(ada, laptop, { action: 'add-passkey' }), 403, 'not one of yours')
  const second = is(await act(ada, phone, { action: 'add-passkey' }), 200, 'Make a passkey')
  is(await ada.ask('/done', laptop.answer(second, true)), 303, '/you')

  // Trusting pipelines, with the passkey that is an RSA key.
  const trust = { action: 'trust', org: 'ada', gota: 'web', provider: 'github', repository: 'ada/web', workflow: 'release.yml' }
  for (const wrong of [{ gota: 'Web' }, { gota: 'worker' }, { repository: 'ada' }, { repository: 'ada/../x' }, { workflow: 'a/b.yml' }, { provider: 'x' }]) is(await ada.ask('/confirm', { ...trust, ...wrong }), 422)
  is(await act(ada, stolen, trust), 403, 'not one of yours')
  is(await act(ada, phone, trust, { signed: 'something else' }), 403, 'signature is wrong')
  is(await act(ada, laptop, trust), 404, 'not in an organization')
  for (const org of ['', '-ada', 'a--da', 'a_da', 'ada/web', 'аda', 'a'.repeat(40)]) is(await ada.ask('/confirm', { action: 'found', org }), 422, 'single hyphens')
  for (const org of ['eve', ' EVE ']) is(await ada.ask('/confirm', { action: 'found', org }), 409, 'eve is taken')
  // Two people want the same free name at once.
  const wanted = [[ada, phone.answer(await ada.ask('/confirm', { action: 'found', org: 'Ada' }), false)], [later, third.answer(await later.ask('/confirm', { action: 'found', org: 'ada' }), false)]]
  is(await wanted[0][0].ask('/done', wanted[0][1]), 303, '/you')
  is(await wanted[1][0].ask('/done', wanted[1][1]), 409, 'ada is taken')
  is(await act(ada, phone, { action: 'found', org: 'Agua-Lang' }), 303, '/you')
  is(await later.ask('/confirm', { action: 'found', org: 'agualang' }), 409, 'looks too much like agua-lang')
  is(await act(later, third, { action: 'found', org: 'ada-3' }), 303)
  is(await later.ask('/@ada-3'), 200, 'Trust a pipeline')
  is(await act(ada, laptop, trust), 303, '/@ada')
  is(await act(ada, phone, { ...trust, gota: 'text', provider: 'gitlab', repository: 'ada/sub/text', workflow: '.gitlab-ci.yml' }), 303)

  // Pipelines that are not the one, and tokens that are not quite right.
  const files = { 'web.agua': 'pub fn hi() -> Str { "<script>alert(1)</script>" }\n', 'gotas.txt': '' }
  const data = pack(files)
  is(await offer('ada/web/1.0.0', data), 401)
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const wrong = [
    token('github', { aud: 'https://github.com/Ada' }), token('github', { aud: origin }), token('github', { aud: [registry] }), token('github', { exp: now() - 1 }), token('github', { nbf: now() + 900 }),
    token('github', { iat: now() - 7200 }), token('github', { iss: 'https://evil.test' }), token('github', { event_name: 'pull_request_target' }), token('github', { event_name: 'workflow_run' }),
    token('github', {}, { keys: other }), token('github', {}, { head: { kid: 'unknown' } }), token('github', {}, { head: { alg: 'none' }, signature: '' }), token('github', {}, { head: { alg: 'HS256' } }),
    token('github', {}, { text: t => `${t.split('.')[0]}.${b64(JSON.stringify({ ...JSON.parse(Buffer.from(t.split('.')[1], 'base64url')), repository_id: '75' }))}` }),
    token('github', {}, { signature: '' }), token('gitlab', { iss: issuers.github }), 'a.b.c', 'x',
  ]
  for (const one of wrong) is(await offer('ada/web/1.0.0', data, one), 401, 'not a token')
  const strange = [
    { repository: 'eve/web', workflow_ref: 'eve/web/.github/workflows/release.yml@refs/heads/main' },
    { workflow_ref: 'Ada/web/.github/workflows/test.yml@refs/heads/main' },
  ]
  for (const change of strange) is(await offer('ada/web/1.0.0', data, token('github', change)), 403, 'does not trust')
  is(await offer('ada/none/1.0.0', data, token('github')), 403, 'does not trust')
  is(await offer('ada/web/1.0', data, token('github')), 422)
  is(await offer('ada/web/1.0.0', pack({ 'web.agua': 'let a = "‮"', 'gotas.txt': '' }), token('github')), 422, 'nobody can see')

  // An offer is seen by its owner alone, and stays what it is.
  if (mails) mails.length = 0
  is(await offer('ada/web/1.0.0', data, token('github')), 201, `${registry}/offer/ada/web/1.0.0`)
  is(await offer('ada/web/1.0.0', data, token('github')), 200, 'offered already')
  is(await offer('ada/web/1.0.0', pack({ ...files, 'b.agua': '' }), token('github')), 409, 'other files')
  is(await offer('ada/web/1.0.1', data, token('github', { repository_id: '99' })), 403, 'does not trust')
  sent([['Ada@example.com', 'ada/web 1.0.0 waits for you']])
  const hash = sha256(data).toString('hex')
  is(await nobody.ask('/files/ada/web/1.0.0'), 404)
  is(await nobody.ask('/image/ada/web/1.0.0.png'), 404)
  is(await nobody.ask('/@ada/web'), 404)
  assert.equal((await nobody.ask('/versions/ada/web')).text, '')
  is(await nobody.ask('/offer/ada/web/1.0.0'), 401)
  is(await eve.ask('/offer/ada/web/1.0.0'), 404)
  const shown = is(await ada.ask('/offer/ada/web/1.0.0'), 200, '&lt;script&gt;alert(1)')
  assert.ok(!shown.text.includes('<script>') && shown.policy.includes("script-src 'self'"))

  // Only its owner can publish it, with a passkey, once.
  const publish = { action: 'publish', org: 'ada', gota: 'web', version: '1.0.0', hash }
  is(await act(eve, stolen, publish), 404)
  is(await act(ada, stolen, publish), 403)
  is(await act(ada, phone, { ...publish, hash: hash.replace(/^./, c => c === '0' ? '1' : '0') }), 409, 'nothing was done')
  // A passkey that confirmed one thing does not confirm another.
  const discard = await ada.ask('/confirm', { ...publish, action: 'discard' })
  const agreed = phone.answer(discard, false)
  const target = await ada.ask('/confirm', publish)
  is(await ada.ask('/done', { ...agreed, intent: /name="intent" value="([^"]+)"/.exec(target.text)[1] }), 403, 'another question')
  const before = await log()
  const both = [phone.answer(await ada.ask('/confirm', publish), false), laptop.answer(await ada.ask('/confirm', publish), false)]
  const ended = await Promise.all(both.map(form => ada.ask('/done', form)))
  assert.deepEqual(ended.map(a => a.status).sort(), [303, 409])
  assert.equal((await log()).length, before.length + 1)

  // What everyone gets.
  assert.match((await nobody.ask('/versions/ada/web')).text, new RegExp(`^1\\.0\\.0 sha256-${hash} public \\d+\\n$`))
  const file = await serve(new Request(`${registry}/files/ada/web/1.0.0`))
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), data)
  assert.ok(!is(await nobody.ask('/@ada/web'), 200, 'since 20').text.includes('<script>'))
  is(await nobody.ask('/?q=WEB'), 200, 'href="/@ada/web"')
  is(await nobody.ask('/?q=%3Cb%3E'), 200, '&lt;b&gt;')
  is(await offer('ada/web/1.0.0', data, token('github')), 200, 'public already')

  // Counted once for each download, and not for a question.
  is(await serve(new Request(`${registry}/files/ada/web/1.0.0`, { method: 'HEAD' })).then(async a => ({ status: a.status, text: await a.text() })), 200)
  const card = is(await nobody.ask('/@ada/web'), 200, '<b>1 download</b>').text
  assert.ok(card.includes(`<meta property="og:image" content="${registry}/image/ada/web/1.0.0.png">`))
  const picture = async address => {
    const answer = await serve(new Request(address))
    assert.equal(answer.headers.get('content-type'), 'image/png', address)
    const image = Buffer.from(await answer.arrayBuffer())
    const chunks = {}
    for (let at = 8; at < image.length;) {
      const [size, body] = [image.readUInt32BE(at), at + 8]
      assert.equal(crc32(image.subarray(at + 4, body + size)), image.readUInt32BE(body + size))
      chunks[image.toString('latin1', at + 4, body)] = image.subarray(body, body + size)
      at = body + size + 4
    }
    assert.deepEqual([chunks.IHDR.readUInt32BE(0), chunks.IHDR.readUInt32BE(4), inflateSync(chunks.IDAT).length], [1200, 630, 630 * 3601])
  }
  await picture(`${registry}/image/ada/web/1.0.0.png`)

  // Whoever is let in can publish, and no longer when out. The last one stays.
  const change = (action, person) => ({ action, org: 'ada', person })
  is(await act(eve, stolen, change('add-member', 'eve')), 404)
  is(await act(ada, phone, change('add-member', 'nobody')), 404, 'sign in and make a passkey first')
  is(await act(ada, phone, change('remove-member', 'ada')), 409, 'the last one')
  is(await act(ada, phone, change('add-member', 'Eve')), 303, '/@ada')
  is(await act(ada, phone, change('add-member', 'eve')), 409, 'already')
  is(await offer('ada/web/1.0.5', data, token('github')), 201)
  is(await eve.ask('/you'), 200, '/offer/ada/web/1.0.5')
  is(await act(ada, phone, change('remove-member', 'eve')), 303)
  is(await act(eve, stolen, { ...publish, version: '1.0.5' }), 404)
  is(await act(ada, phone, change('add-member', 'eve')), 303)
  is(await act(eve, stolen, { ...publish, action: 'discard', version: '1.0.5' }), 303, '/@ada')
  assert.ok(!(await nobody.ask('/@ada')).text.includes('Members'))

  // The next version shows what changed. A discarded one can come again.
  const next = pack({ ...files, 'web.agua': files['web.agua'] + '// more\n' })
  is(await offer('ada/web/1.1.0', next, token('github', { event_name: 'workflow_dispatch' })), 201)
  is(await ada.ask('/offer/ada/web/1.1.0'), 200, '<ins>// more</ins>')
  is(await act(ada, phone, { ...publish, action: 'discard', version: '1.1.0', hash: sha256(next).toString('hex') }), 303)
  is(await offer('ada/web/1.1.0', data, token('github')), 201)
  is(await act(ada, phone, { ...publish, version: '1.1.0' }), 303, '/@ada/web')
  is(await offer('ada/text/0.1.0', data, token('gitlab')), 201)
  is(await offer('ada/text/0.1.0', data, token('gitlab', { pipeline_source: 'merge_request_event' })), 401)

  // A withdrawn version says why, and those who have it can still build.
  is(await act(ada, phone, { action: 'withdraw', org: 'ada', gota: 'web', version: '1.0.0', why: 'it <b>leaks</b>' }), 303)
  is(await act(ada, phone, { action: 'withdraw', org: 'ada', gota: 'web', version: '1.0.0', why: 'again' }), 409)
  assert.match((await nobody.ask('/versions/ada/web')).text, /^1\.1\.0 .* public \d+\n1\.0\.0 .* withdrawn \d+ it <b>leaks<\/b>\n$/)
  is(await nobody.ask('/@ada/web'), 200, 'withdrawn: it &lt;b&gt;leaks')
  is(await nobody.ask('/files/ada/web/1.0.0'), 200)
  is(await nobody.ask('/@ada/web'), 200, '<b>2 downloads</b>')

  // Whoever looks after the registry can stop a harmful version for everyone. Its own organization cannot, nor take it back.
  const harmful = { action: 'block', org: 'ada', gota: 'web', version: '1.0.0', why: 'it steals <keys>' }
  assert.ok(!(await eve.ask('/@ada/web')).text.includes('Block a version') && (await ada.ask('/@ada/web')).text.includes('Block a version'))
  is(await act(eve, stolen, harmful), 403, 'look after the registry')
  is(await act(later, third, harmful), 403, 'look after the registry')
  is(await act(ada, phone, { ...harmful, gota: 'text', version: '0.1.0' }), 409, 'nothing was done')
  is(await act(ada, phone, harmful), 303, '/@ada/web')
  is(await act(ada, phone, harmful), 409)
  is(await nobody.ask('/files/ada/web/1.0.0'), 403, 'ada/web 1.0.0 is blocked for everyone: it steals <keys>')
  assert.match((await nobody.ask('/versions/ada/web')).text, /^1\.1\.0 .* public \d+\n1\.0\.0 .* blocked \d+ it steals <keys>\n$/)
  is(await nobody.ask('/@ada/web'), 200, 'blocked: it steals &lt;keys&gt;')
  is(await offer('ada/web/1.0.0', data, token('github')), 200, 'blocked already')

  // Nobody can bury the members in offers.
  for (let i = 1; i <= 4; i++) is(await offer(`ada/text/0.1.${i}`, data, token('gitlab')), 201)
  is(await offer('ada/text/0.1.5', data, token('gitlab')), 429, 'Publish or discard one first')
  is(await offer('ada/text/0.1.4', data, token('gitlab')), 200, 'offered already')
  await sql("UPDATE uses SET count = 50 WHERE what = 'offer ada'")
  is(await offer('ada/web/2.0.0', data, token('github')), 429, 'tomorrow')
  await sql("UPDATE uses SET count = 5 WHERE what = 'organization 3'")
  is(await act(later, third, { action: 'found', org: 'one-more' }), 429, 'tomorrow')
  await sql("UPDATE uses SET count = 0")

  // Who lost every passkey gets in again, but slowly, and everyone hears of it.
  const [fresh, thief, old] = [new Device(), new Device(), stolen]
  const week = "UPDATE recoveries SET ready = ready - 604800"
  const around = subject => [['Ada@example.com', subject], ['eve@example.com', subject]]
  if (mails) mails.length = 0
  is(await eve.ask('/confirm', { action: 'finish-recovery' }), 409, 'ready')
  is(await act(eve, fresh, { action: 'recover' }), 403, 'not accepted')
  const start = async device => eve.ask('/done', device.answer(await eve.ask('/confirm', { action: 'recover' }), true))
  is(await start(thief), 303, '/you')
  sent(around('Is this eve?'))
  is(await start(fresh), 409, 'waits already')
  is(await eve.ask('/you'), 200, 'it can replace all others')
  is(await eve.ask('/confirm', { action: 'finish-recovery' }), 409, 'ready')
  is(await act(eve, thief, { action: 'add-passkey' }), 403, 'not one of yours')
  // Stopped by hand, which needs no passkey, or by using an old one.
  is(await eve.ask('/stop-recovery', {}, { origin: 'https://evil.test' }), 403)
  is(await nobody.ask('/stop-recovery', {}), 401)
  is(await eve.ask('/stop-recovery', {}), 303, '/you')
  sent(around('eve keeps the old passkeys'))
  is(await start(thief), 303)
  await sql(week)
  const ending = await eve.ask('/confirm', { action: 'finish-recovery' })
  is(await act(eve, old, { action: 'discard', org: 'ada', gota: 'text', version: '0.1.4', hash }), 303)
  is(await eve.ask('/done', thief.answer(ending, false)), 409, 'ready')
  if (mails) mails.length = 0
  // One that nobody finished in time is over.
  is(await start(thief), 303)
  await sql("UPDATE recoveries SET ready = ready - 604800 - 31 * 86400")
  is(await eve.ask('/confirm', { action: 'finish-recovery' }), 409)
  is(await start(fresh), 303)
  await sql(week)
  is(await eve.ask('/you'), 200, 'Your new passkey is ready')
  const elsewhere = new Browser(serve)
  await elsewhere.signIn('eve')
  is(await act(eve, thief, { action: 'finish-recovery' }), 403, 'not the new one')
  is(await act(eve, old, { action: 'finish-recovery' }), 403, 'not the new one')
  if (mails) mails.length = 0
  is(await act(eve, fresh, { action: 'finish-recovery' }), 303, '/you')
  sent(around('eve has a new passkey'))
  is(await elsewhere.ask('/you'), 401)
  is(await act(eve, old, { action: 'add-passkey' }), 403, 'not one of yours')
  is(await act(eve, fresh, { action: 'discard', org: 'ada', gota: 'text', version: '0.1.3', hash }), 303)

  // The site is at the same address, and every link leads somewhere.
  const load = async path => serve(new Request(origin + path, { headers: { cookie: [...ada.cookies].map(c => c.join('=')).join('; ') } }))
  const [seen, links] = [new Set(), ['/']]
  const pictures = new Set()
  while (links.length) {
    const path = links.pop()
    if (seen.has(path)) continue
    seen.add(path)
    // Cloudflare serves these before it runs the Worker.
    if (path.startsWith('/guide')) continue
    const answer = await load(path)
    assert.ok(answer.status === 200 || path === '/gotas/sign-in', `${path} answers ${answer.status}`)
    if (!answer.headers.get('content-type')?.startsWith('text/html')) continue
    const html = await answer.text()
    for (const [, link] of html.matchAll(/(?:href|src)="(\/[^"]*)"/g)) links.push(link)
    if (path === '/' || path === '/gotas' || path === '/playground' || path.startsWith('/changelog') || path.startsWith('/@')) {
      const tags = Object.fromEntries([...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]+)"/g)].map(m => m.slice(1)))
      assert.equal(tags['twitter:card'], 'summary_large_image', path)
      for (const field of ['image', 'title', 'description']) {
        assert.ok(tags[`og:${field}`], path)
        assert.equal(tags[`twitter:${field}`], tags[`og:${field}`], path)
      }
      const image = new URL(tags['og:image'])
      assert.ok(!pictures.has(image.pathname), path)
      pictures.add(image.pathname)
      await picture(origin + image.pathname)
    }
  }
  assert.ok([...seen].some(link => link.startsWith('/changelog/')))
  is(await nobody.ask('/image/changelog/nothing.png'), 404)
  for (const path of ['/', '/guide', '/playground', '/playground.js', '/llms.txt', '/descent.js', '/page.js', '/style.css', '/gotas', '/gotas/you', '/gotas/log', '/gotas/style.css', '/font.css', '/icon.svg', '/@ada', '/@ada/web']) assert.ok([...seen].some(link => link.split('?')[0] === path), `no link to ${path}`)
  for (const path of ['/you', '/log', '/files/ada/web/1.1.0', '/gotas/@ada/web', '/nothing']) assert.equal((await load(path)).status, 404, path)

  // Every entry of the log vouches for the one before.
  let last = '-'
  const entries = await log()
  for (const [i, line] of entries.entries()) {
    const [, id, hash, entry] = /^(\d+) ([0-9a-f]{64}) (.*)$/.exec(line)
    assert.equal(Number(id), i + 1)
    assert.equal(hash, sha256(`${id} ${last} ${entry}`).toString('hex'))
    last = hash
  }
  assert.deepEqual(entries.map(e => e.split(' ').slice(3, 6).join(' ')), [
    'organization eve github:2', 'organization ada github:1', 'organization agua-lang github:1', 'organization ada-3 github:3', 'trust ada/web github', 'trust ada/text gitlab', 'release ada/web 1.0.0', 'release ada/web 1.1.0', 'withdraw ada/web 1.0.0', 'block ada/web 1.0.0', 'recovery eve github:2',
  ])
  is(await nobody.ask('/log?after=7'), 200, '8 ')

  // Not even a mistake in the program can change what is public.
  for (const bad of ["UPDATE log SET entry = 'x'", 'DELETE FROM log', "INSERT INTO log VALUES (99, 'x', 'x')", "UPDATE releases SET hash = 'x'", "UPDATE releases SET state = 'offered'", "UPDATE releases SET state = 'withdrawn' WHERE state = 'blocked'", "DELETE FROM releases WHERE state <> 'offered'"]) {
    await assert.rejects(async () => sql(bad), /constraint failed/i, bad)
  }

  if (agua) {
    is(await act(ada, phone, { ...trust, gota: 'greet' }), 303)
    await commands(agua, serve, async (version, hash) => is(await act(ada, phone, { ...publish, gota: 'greet', version, hash }), 303),
      async (action, version, why) => is(await act(ada, phone, { action, org: 'ada', gota: 'greet', version, why }), 303))
  }

  is(await ada.ask('/sign-out', {}), 303, '/')
  is(await ada.ask('/you'), 401)
  is(await nobody.ask('/nothing'), 404)
}

// The compiler on the machines of whoever offers a gota and whoever uses it, with a network that can lie.
async function commands(agua, serve, publish, end) {
  const folder = mkdtempSync(join(tmpdir(), 'agua-gotas-'))
  const at = name => join(folder, name)
  const write = (name, text) => { mkdirSync(resolve(at(name), '..'), { recursive: true }); writeFileSync(at(name), text) }
  const day = 86400
  let [age, lie, asked] = [4 * day, x => x, []]
  const server = createServer(async (q, a) => {
    const body = []
    for await (const part of q) body.push(part)
    asked.push(q.url)
    // GitHub gives a job its token this way.
    if (q.url === `/gotas/token?job=1&audience=http://${q.headers.host}/gotas`) return a.writeHead(q.headers.authorization === 'Bearer job' ? 200 : 401).end(JSON.stringify({ count: 1, value: token('github') }))
    const answer = await serve(new Request(origin + q.url, { method: q.method, headers: q.headers, body: body.length ? Buffer.concat(body) : undefined }))
    let data = Buffer.from(await answer.arrayBuffer())
    if (q.url.startsWith('/gotas/versions/')) data = Buffer.from(data.toString().replace(/(public|withdrawn) (\d+)/g, (_, state, time) => `${state} ${time - age}`))
    a.writeHead(answer.status).end(lie(data, q.url))
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const env = { ...process.env, AGUA_CACHE: at('cache'), AGUA_TOKEN: '', ACTIONS_ID_TOKEN_REQUEST_URL: '', AGUA_REGISTRY: `http://localhost:${server.address().port}/gotas` }
  const run = (args, more) => new Promise(done => execFile(agua, args, { cwd: folder, env: { ...env, ...more } }, (e, out, err) => done({ status: e ? e.code : 0, text: out + err })))
  const says = async (args, status, part, more) => {
    const ran = await run(args, more)
    assert.equal(ran.status, status, `agua ${args.join(' ')}: ${ran.text}`)
    assert.ok(ran.text.includes(part), `agua ${args.join(' ')} should say ${part}, not ${ran.text}`)
  }
  const gota = (text, page = 'hi') => { write('greet/greet.agua', text); write('greet/pages/hi.txt', page); write('greet/notes.md', 'not part of it') }
  const one = 'pub fn hi(name: Str) -> Str { embed "pages/hi.txt" ++ " ${name}" }\n'
  const hash = page => sha256(pack({ 'gotas.txt': '', 'greet.agua': one, 'pages/hi.txt': page })).toString('hex')
  const pipeline = { AGUA_TOKEN: token('github') }
  const offer = version => ['offer', 'greet', 'ada/greet', version]
  try {
    // What does not compile, or uses another gota, never leaves the machine.
    gota('pub fn hi(name: Str) -> Str { nam }\n')
    await says(offer('1.0.0'), 2, 'error[unknown_name]', pipeline)
    gota(one)
    write('greet/gotas.txt', 'greet ada/greet 1.0.0\n')
    await says(offer('1.0.0'), 2, 'gotas', pipeline)
    rmSync(at('greet/gotas.txt'))
    await says(offer('1.0'), 2, 'name the gota and its version', pipeline)
    await says(offer('1.0.0'), 2, 'only a pipeline')
    assert.deepEqual(asked, [])
    await says(offer('1.0.0'), 2, 'not a token', { AGUA_TOKEN: 'a.b.c' })
    await says(offer('1.0.0'), 0, '/offer/ada/greet/1.0.0', pipeline)
    await publish('1.0.0', hash('hi'))

    write('app/main.agua', 'fn main() needs Console { Console.print(greet::hi("you")) }\n')
    age = 2 * day
    await says(['add', 'ada/greet', 'app'], 2, 'three days old')
    assert.ok(!existsSync(at('app/gotas.txt')))
    age = 4 * day
    await says(['add', 'ada/nothing', 'app'], 2, 'ada/nothing')
    await says(['add', 'ada/greet', 'app'], 0, 'new      greet ada/greet 1.0.0')
    await says(['add', 'ada/greet', 'app'], 2, 'already')
    assert.equal(readFileSync(at('app/gotas.txt'), 'utf8'), 'greet ada/greet 1.0.0\n')
    assert.equal(readFileSync(at('app/gotas.lock'), 'utf8'), `greet ada/greet 1.0.0 sha256-${hash('hi')}\n`)
    assert.ok(!existsSync(at('app/gotas/greet/notes.md')))

    // What is there needs no network, and what is not comes back.
    asked = []
    await says(['run', 'app'], 0, 'hi you\n')
    assert.deepEqual(asked, [])
    const again = () => rmSync(at('app/gotas'), { recursive: true })
    again()
    await says(['run', 'app'], 0, 'hi you\n')
    assert.deepEqual(asked, ['/gotas/files/ada/greet/1.0.0'])
    again()
    lie = data => Buffer.concat([data.subarray(0, -1), Buffer.from('!')])
    await says(['run', 'app'], 2, 'something else')
    assert.ok(!existsSync(at('app/gotas')))
    lie = x => x
    await says(['run', 'app'], 2, 'cannot reach', { AGUA_REGISTRY: 'http://localhost:1' })
    await says(['check', 'app'], 0, '')

    // No command takes files that somebody changed, and none overwrites them.
    for (const [file, text] of [['greet.agua', one.replace('Str {', 'Str  {')], ['pages/hi.txt', 'bye'], ['more.agua', 'fn f() -> Int { 1 }']]) {
      write(`app/gotas/greet/${file}`, text)
      for (const verb of ['run', 'check', 'test', 'prove', 'build', 'dev', 'lock']) await says([verb, 'app', ...(verb === 'build' ? ['-o', 'program'] : [])], 2, 'somebody changed it')
      again()
      await says(['run', 'app'], 0, 'hi you\n')
    }

    // Another version is a decision, and so is a lock file.
    await says(offer('1.1.0'), 0, '/offer/', pipeline)
    await publish('1.1.0', hash('hi'))
    gota(one, 'hello')
    const job = { ACTIONS_ID_TOKEN_REQUEST_URL: `${env.AGUA_REGISTRY}/token?job=1`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'job' }
    await says(offer('1.2.0'), 2, 'localhost', { ...job, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'other' })
    await says(offer('1.2.0'), 0, '/offer/', job)
    await says(['lock', 'app'], 0, 'ada/greet 1.1.0 is newer than 1.0.0')
    write('app/gotas.txt', 'greet ada/greet 1.2.0\n')
    await says(['run', 'app'], 2, 'run `agua lock app`')
    await says(['lock', 'app'], 2, 'there is no ada/greet 1.2.0; there are 1.1.0, 1.0.0')
    await publish('1.2.0', hash('hello'))
    await says(['lock', 'app'], 0, 'changed  greet ada/greet 1.2.0')
    await says(['run', 'app'], 0, 'hello you\n')

    // The registry cannot change its mind, and a withdrawn version still builds where it is locked.
    lie = (data, url) => url.startsWith('/gotas/versions/') ? data.toString().replace(hash('hello'), hash('hi')) : data
    await says(['lock', 'app'], 2, 'must never happen')
    lie = x => x
    await end('withdraw', '1.2.0', 'it \u009b2J leaks')
    await says(['lock', 'app'], 0, 'ada/greet 1.2.0 is withdrawn: it   2J leaks')
    again()
    await says(['build', 'app', '-o', 'program'], 0, '')
    // A blocked one does not, and `agua lock` says so where it is still there.
    await end('block', '1.2.0', 'it steals keys')
    await says(['lock', 'app'], 2, 'ada/greet 1.2.0 is blocked: it steals keys')
    again()
    await says(['run', 'app'], 2, 'ada/greet 1.2.0 is blocked for everyone: it steals keys')
    rmSync(at('app/gotas.lock'))
    await says(['lock', 'app'], 2, 'blocked')
    await says(['run', 'app'], 2, 'agua lock app')
  } finally {
    server.close()
    server.closeAllConnections()
    rmSync(folder, { recursive: true })
  }
}

if (process.argv[2]) {
  const { DatabaseSync } = await import('node:sqlite')
  const folder = process.argv[2]
  const own = "import { readFileSync } from 'node:fs'\nconst program = new WebAssembly.Module(readFileSync(new URL('./program.wasm', import.meta.url)))"
  const file = resolve(folder, 'worker.mjs')
  writeFileSync(file, readFileSync(resolve(folder, 'worker.js'), 'utf8').replace("import program from './program.wasm'", own))
  const worker = (await import(pathToFileURL(file))).default
  const db = new DatabaseSync(':memory:')
  const migrations = new URL('../registry/migrations/', import.meta.url)
  for (const name of readdirSync(migrations).sort()) db.exec(readFileSync(new URL(name, migrations), 'utf8'))
  const [mails, kept, share] = [[], new Map(), new Map()]
  const wait = () => new Promise(done => setImmediate(done))
  const env = {
    ...settings,
    DATABASE: {
      prepare: sql => ({ bind: (...values) => ({
        raw: async () => { await wait(); const s = db.prepare(sql); s.setReturnArrays(true); return s.all(...values) },
        run: () => db.prepare(sql).run(...values),
      }) }),
      async batch(all) {
        await wait()
        db.exec('BEGIN')
        try { all.forEach(s => s.run()); db.exec('COMMIT') } catch (e) { db.exec('ROLLBACK'); throw e }
      },
    },
    BUCKET: {
      get: async key => { await wait(); const data = kept.get(key); return data ? { arrayBuffer: async () => data.slice().buffer } : null },
      // The bucket is locked, and a locked file refuses before R2 looks at any condition.
      put: async (key, data) => {
        await wait()
        if (kept.has(key)) throw new Error('put: The object is locked by the bucket policy. (10069)')
        kept.set(key, data.slice())
        return {}
      },
    },
    // Nothing here has an address, except where the limits are tried out.
    LIMITER: { limit: async ({ key, delta }) => {
      const used = share.get(key) ?? 0
      if (key !== '' && used >= 600) return { success: false }
      share.set(key, used + delta)
      return { success: true }
    } },
    EMAIL: { send: async mail => { mails.push(mail) } },
  }
  globalThis.fetch = (url, options) => outside(new Request(url, options))
  await play(request => worker.fetch(request, env), mails, sql => db.exec(sql), process.argv[3] && resolve(process.argv[3]))
  // Pictures cost more than pages, and the addresses of one customer count together.
  const from = async (path, address) => (await worker.fetch(new Request(place(path), { headers: { 'cf-connecting-ip': address } }), env)).status
  const pictures = []
  for (let i = 0; i <= 60; i++) pictures.push(await from('/image/ada/web/1.1.0.png', `2001:db8:1:2::${i}`))
  assert.deepEqual([pictures.indexOf(429), await from('/versions/ada/web', '2001:db8:1:2:3::'), await from('/versions/ada/web', '2001:db8:1:3::')], [60, 429, 200])
  console.log('the registry keeps its promises')
}
