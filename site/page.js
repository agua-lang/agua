// What people can press on the front page, and the button that copies a command. Without it, every page still says everything.
(() => {
const calm = matchMedia('(prefers-reduced-motion: reduce)')
for (const wall of document.querySelectorAll('.wall')) lay(wall)
for (const pair of document.querySelectorAll('[data-try]')) offer(pair)
for (const list of document.querySelectorAll('.live')) replay(list)

for (const button of navigator.clipboard ? document.querySelectorAll('.install button') : []) {
  button.hidden = false
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText(button.previousElementSibling.textContent)
    button.textContent = 'Copied'
    setTimeout(() => { button.textContent = 'Copy' }, 2000)
  })
}

const pause = ms => new Promise(done => setTimeout(done, ms))

// Calls `then` once, when a part of the element is well inside of the window.
function whenSeen(element, then) {
  new IntersectionObserver((entries, observer) => {
    if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); then() }
  }, { rootMargin: '0px 0px -22% 0px' }).observe(element)
}

// Plays the session again at the pace it had. It waits for lines below the window, and hurries when the reader is ahead.
function replay(list) {
  if (calm.matches) return
  const steps = [...list.querySelectorAll('pre, span')], button = document.createElement('button')
  let turn = 0
  const end = () => {
    turn++
    list.classList.remove('playing')
    button.textContent = 'Play it again'
  }
  const play = async () => {
    const mine = ++turn
    steps.forEach(step => step.classList.remove('seen'))
    list.classList.add('playing')
    button.textContent = 'Skip to the end'
    for (const step of steps) {
      const top = () => step.getBoundingClientRect().top
      const long = step.tagName === 'PRE' ? 700 : 400
      for (let waited = 0; waited < long && top() > innerHeight * .3 || top() > innerHeight - 24; waited += 50) {
        await pause(50)
        if (turn !== mine) return
      }
      step.classList.add('seen')
      if (step.tagName === 'SPAN') list.style.setProperty('--at', `${top() - list.getBoundingClientRect().top + 1.5}px`)
    }
    await pause(400)
    if (turn === mine) end()
  }
  button.textContent = 'Play it again'
  button.addEventListener('click', () => list.classList.contains('playing') ? end() : play())
  list.previousElementSibling.append(button)
  if (list.getBoundingClientRect().top > innerHeight * .78) {
    list.classList.add('playing')
    button.textContent = 'Skip to the end'
    whenSeen(list, () => { if (list.classList.contains('playing')) play() })
  }
}

// The code with the mistake, which anyone can take out and put back.
function offer(pair) {
  const mark = pair.querySelector('mark'), toggle = document.createElement('button'), hint = document.createElement('p')
  toggle.textContent = mark.textContent
  hint.className = 'hint'
  const show = fixed => {
    pair.classList.toggle('fixed', fixed)
    mark.parentElement.classList.toggle('taken', fixed)
    toggle.setAttribute('aria-pressed', !fixed)
    hint.textContent = fixed ? 'Press it again to put it back.' : 'Press the yellow part to take it out.'
  }
  toggle.addEventListener('click', () => show(!pair.classList.contains('fixed')))
  mark.replaceChildren(toggle)
  pair.querySelector('.panel').after(hint)
  pair.querySelector('.run').setAttribute('aria-live', 'polite')
  pair.classList.add('on')
  show(false)
}

// Every function of the compiler is a dot, file after file from the left. The slower its edit is to build, the redder it is.
async function lay(wall) {
  const canvas = wall.querySelector('canvas'), told = wall.nextElementSibling, pen = canvas.getContext('2d'), narrow = matchMedia('(max-width: 820px)')
  const files = (await (await fetch(wall.dataset.functions)).text()).trim().split('\n').filter(line => line[0] !== '#').map(line => line.split(' '))
  const all = files.flatMap(([file, ...rest]) => rest.map(one => { const [name, ms] = one.split(':'); return { file, name, ms: Number(ms) } }))
  const least = Math.min(...all.map(f => f.ms)), most = Math.max(...all.map(f => f.ms))
  let down = 12, chosen = all.findIndex(f => f.name === 'is_word')
  const choose = i => {
    chosen = Math.max(0, Math.min(all.length - 1, i))
    const { file, name, ms } = all[chosen], [code, where, time] = told.children
    wall.style.setProperty('--x', Math.floor(chosen / down))
    wall.style.setProperty('--y', chosen % down)
    code.textContent = name
    where.textContent = file + '.agua'
    time.textContent = ms + ' ms'
    wall.setAttribute('aria-valuenow', chosen + 1)
    wall.setAttribute('aria-valuetext', `${name} in ${file}, ${ms} milliseconds`)
  }
  const paint = () => {
    down = narrow.matches ? 36 : 12
    canvas.width = Math.ceil(all.length / down)
    canvas.height = down
    wall.style.setProperty('--across', canvas.width)
    wall.style.setProperty('--down', down)
    all.forEach(({ ms }, i) => {
      const much = ((ms - least) / (most - least)) ** .6
      pen.fillStyle = `rgb(255 ${Math.round(226 - much * 142)} ${Math.round(120 - much * 98)})`
      pen.fillRect(Math.floor(i / down), i % down, 1, 1)
    })
    choose(chosen)
  }
  let alone = true
  const at = event => {
    alone = false
    const box = wall.getBoundingClientRect()
    choose(Math.floor((event.clientX - box.left) / box.width * canvas.width) * down + Math.max(0, Math.min(down - 1, Math.floor((event.clientY - box.top) / box.height * down))))
  }
  for (const [name, value] of Object.entries({ role: 'slider', tabindex: 0, 'aria-label': 'Function of the compiler', 'aria-valuemin': 1, 'aria-valuemax': all.length })) wall.setAttribute(name, value)
  wall.addEventListener('pointermove', at)
  wall.addEventListener('pointerdown', at)
  wall.addEventListener('keydown', event => {
    const step = { ArrowRight: down, ArrowLeft: -down, ArrowDown: 1, ArrowUp: -1, Home: -all.length, End: all.length }[event.key]
    if (step) { event.preventDefault(); choose(chosen + step) }
  })
  wall.addEventListener('focus', () => { alone = false })
  narrow.addEventListener('change', paint)
  paint()
  // Until someone points at a function, a few edits happen on their own.
  if (!calm.matches) whenSeen(wall, async () => {
    for (const name of ['is_word', 'code_piece', 'names_at', 'refs_until', 'statement']) {
      if (!alone) return
      const next = all.findIndex(f => f.name === name)
      if (next >= 0) choose(next)
      await pause(1900)
    }
  })
}
})()
