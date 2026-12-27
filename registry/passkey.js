// Uses or makes a passkey for the number in the form, then sends the form.
const form = document.getElementById('passkey')
const { host, known, user, name } = form.dataset
const bytes = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
const text = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const keys = known.split(' ').filter(Boolean).map(id => ({ type: 'public-key', id: bytes(id) }))

form.addEventListener('submit', async event => {
  event.preventDefault()
  const [button, problem, field] = [form.querySelector('button'), form.querySelector('[role=alert]'), form.elements]
  button.disabled = true
  problem.textContent = ''
  try {
    const challenge = bytes(field.intent.value)
    const found = user
      ? await navigator.credentials.create({ publicKey: {
          challenge, rp: { id: host, name: 'Gotas' }, user: { id: bytes(user), name, displayName: name }, excludeCredentials: keys,
          pubKeyCredParams: [-7, -257].map(alg => ({ type: 'public-key', alg })), authenticatorSelection: { userVerification: 'required' },
        } })
      : await navigator.credentials.get({ publicKey: { challenge, rpId: host, allowCredentials: keys, userVerification: 'required' } })
    field.client.value = text(found.response.clientDataJSON)
    field.device.value = text(user ? found.response.getAuthenticatorData() : found.response.authenticatorData)
    if (!user) {
      field.signature.value = text(found.response.signature)
      field.passkey.value = text(found.rawId)
    }
    form.submit()
  } catch (e) {
    problem.textContent = e.name === 'InvalidStateError' ? 'This device has a passkey for your account already.' : 'That did not work. You can try again.'
    button.disabled = false
  }
})
