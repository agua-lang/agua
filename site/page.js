// What moves in the page besides the water itself. Without it, or with reduced motion, everything stands still and can be read.
(() => {
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const touch = (x, y, strength) => dispatchEvent(new CustomEvent('ring', { detail: { x, y: y + scrollY, strength } }))

// The session of `agua dev` flows past as the page scrolls.
const stream = document.querySelector('.stream'), track = stream?.querySelector('.current')
const items = track ? [...track.children] : []
// The code and the answer of each edit, with half their widths.
const labels = items.map(e => [...e.querySelectorAll('pre, samp')])
let spots = [], halves = [], long = 0
function measure() {
  document.documentElement.classList.toggle('flows', !!stream && !calm.matches)
  if (!stream) return
  spots = items.map(e => e.offsetLeft + e.offsetWidth / 2)
  halves = labels.map(l => l.map(e => e.offsetWidth / 2))
  long = track.scrollWidth
}
function flow(now) {
  const box = stream.getBoundingClientRect()
  if (box.top > innerHeight || box.bottom < 0) return
  const gone = Math.max(0, Math.min(1, -box.top / (box.height - innerHeight)))
  const start = innerWidth * .3 - gone * (long - innerWidth * .62), tall = Math.min(26, innerWidth * .03), meets = innerWidth * .56
  const top = track.getBoundingClientRect().top
  items.forEach((e, i) => {
    const x = start + spots[i]
    if (x < -500 || x > innerWidth + 500) { e.style.visibility = 'hidden'; return }
    const at = x * .0052 - now * .0007, y = tall * Math.sin(at), turn = tall * .0052 * Math.cos(at) * 57
    e.style.visibility = ''
    e.style.transform = `translate(${start}px,${y}px) rotate(${e.classList.contains('edit') ? 0 : turn}deg)`
    if (!e.classList.contains('edit')) return
    // A label stays on the screen for as long as its drop is under it.
    labels[i].forEach((label, k) => {
      const half = halves[i][k], reach = Math.max(0, half - 8)
      const shift = Math.max(16 + half - x, 0) || Math.min(innerWidth - 16 - half - x, 0)
      label.style.translate = `${Math.max(-reach, Math.min(reach, shift))}px 0`
    })
    const landed = x < meets
    if (landed !== e.classList.contains('landed')) {
      e.classList.toggle('landed', landed)
      if (landed) touch(x, top + e.offsetTop + e.offsetHeight / 2 + y, .9)
    }
  })
}

// A drop lands on the function that changed.
const changed = document.querySelector('.field i')
let next = 0
function drop(now) {
  if (now < next) return
  const box = changed.getBoundingClientRect()
  if (box.top < 0 || box.top > innerHeight) return
  next = now + 3200
  touch(box.left + box.width / 2, box.top + box.height / 2, .8)
}

function frame(now) {
  if (calm.matches || document.hidden) return
  if (stream) flow(now)
  if (changed) drop(now)
  requestAnimationFrame(frame)
}
let running = 0
function begin() { cancelAnimationFrame(running); measure(); items.forEach(e => { e.style.transform = e.style.visibility = '' }); running = requestAnimationFrame(frame) }
addEventListener('resize', begin)
document.addEventListener('visibilitychange', begin)
calm.addEventListener('change', begin)
document.fonts.ready.then(begin)
})()
