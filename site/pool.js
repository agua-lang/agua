// The pool on the front page, seen from above: tiles on the floor, water over them, and a lane rope that floats on it.
// Without WebGL 2 the tiles are drawn dry, and without this file the style sheet shows the wordmark.
(() => {
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const pool = document.querySelector('.pool canvas')
if (pool) fill(pool, pool.dataset.mosaic.trim().split('\n'))
for (const wall of document.querySelectorAll('.wall')) lay(wall)
for (const pair of document.querySelectorAll('[data-try]')) offer(pair)
for (const band of document.querySelectorAll('.tiled, main.deck > h1, main.deck > .lead')) wet(band)
for (const list of document.querySelectorAll('.live')) replay(list)
for (const squares of document.querySelectorAll('.squares')) build(squares)

const button = document.querySelector('.install button')
if (button && navigator.clipboard) {
  button.hidden = false
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText(document.querySelector('.install code').textContent)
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

// Light on tiles: rings around drops, and a trail behind the pointer. `paint` gets a function that says how much light, from
// 0 to 1, is on the tile in a column and a row. It is only called while there is some.
function light(paint) {
  let touches = [], waiting = 0
  const draw = now => {
    touches = touches.filter(t => now - t.since < (t.ring ? 2600 : 700))
    const all = touches.map(t => ({ ...t, age: Math.max(0, now - t.since) / 1000 }))
    paint((x, y) => {
      let sum = 0
      for (const t of all) {
        const far = Math.hypot(x - t.x, y - t.y)
        if (t.ring) { const off = far - t.age * 20; sum += Math.exp(-off * off / 3 - t.age * 1.1) } else if (far < 3) sum += Math.exp(-far * far / 1.6) * (1 - t.age / .7)
      }
      return Math.min(1, sum)
    })
    waiting = touches.length ? requestAnimationFrame(draw) : 0
  }
  const add = (x, y, ring) => {
    if (calm.matches) return
    touches.push({ x, y, ring, since: performance.now() })
    if (touches.length > 24) touches.shift()
    if (!waiting) waiting = requestAnimationFrame(draw)
  }
  return { drop: (x, y) => add(x, y, true), trail: (x, y) => add(x, y, false) }
}

// The dry tiles behind a title or a slab. A drop falls on them when the page opens, and wherever someone presses.
function wet(band) {
  const canvas = document.createElement('canvas'), pen = canvas.getContext('2d'), SIDE = 20
  canvas.className = 'wet'
  canvas.setAttribute('aria-hidden', 'true')
  band.append(canvas)
  // Where the style sheet puts the tiles: from the middle to both sides, and as many whole rows as fit.
  const grid = () => {
    const width = canvas.clientWidth, height = canvas.clientHeight
    return { width, height, left: ((width - 720) / 2 % SIDE + SIDE) % SIDE - SIDE, tall: height / Math.max(1, Math.round(height / 60)) / 3 }
  }
  const { drop, trail } = light(at => {
    const { width, height, left, tall } = grid(), sharp = Math.min(devicePixelRatio, 2)
    canvas.width = width * sharp
    canvas.height = height * sharp
    pen.scale(sharp, sharp)
    pen.fillStyle = '#fff'
    for (let y = 0; y * tall < height - 1; y++) for (let x = 0; left + x * SIDE < width; x++) {
      const much = at(x, y)
      if (much < .02) continue
      pen.globalAlpha = much * .8
      pen.fillRect(left + x * SIDE + 1, y * tall + 1, SIDE - 2, tall - 2)
    }
  })
  let last = ''
  const touch = (event, act) => {
    const box = canvas.getBoundingClientRect(), { left, tall } = grid()
    const x = Math.floor((event.clientX - box.left - left) / SIDE), y = Math.floor((event.clientY - box.top) / tall)
    if (act === trail && last === `${x} ${y}`) return
    last = `${x} ${y}`
    act(x, y)
  }
  band.addEventListener('pointermove', event => touch(event, trail))
  band.addEventListener('pointerdown', event => touch(event, drop))
  whenSeen(band, async () => {
    await pause(250)
    const { width, height, tall } = grid()
    drop(Math.round(width * .46 / SIDE), Math.round(height / tall * .4))
  })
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

// Lays the tiles of both programs one after the other, equally fast.
function build(squares) {
  if (calm.matches || squares.getBoundingClientRect().top < innerHeight) return
  const all = [...squares.querySelectorAll('i')].map(square => ({ square, side: Number(square.style.getPropertyValue('--n')) }))
  const most = Math.max(...all.map(({ side }) => side * side))
  const show = laid => all.forEach(({ square, side }) => {
    const here = Math.min(laid, side * side)
    square.style.setProperty('--full', Math.floor(here / side))
    square.style.setProperty('--part', here % side)
  })
  show(0)
  squares.classList.add('laying')
  whenSeen(squares, () => {
    const start = performance.now()
    const draw = now => {
      const laid = Math.max(0, Math.floor((now - start) / 18))
      show(laid)
      if (laid < most) requestAnimationFrame(draw); else squares.classList.remove('laying')
    }
    requestAnimationFrame(draw)
  })
}

// The code with the mistake, which anyone can take out and put back.
function offer(pair) {
  const mark = pair.querySelector('mark'), toggle = document.createElement('button'), hint = document.createElement('p')
  toggle.textContent = mark.textContent
  toggle.setAttribute('aria-label', 'plus 1, the mistake')
  hint.className = 'hint'
  const show = fixed => {
    pair.classList.toggle('fixed', fixed)
    mark.parentElement.classList.toggle('taken', fixed)
    toggle.setAttribute('aria-pressed', !fixed)
    hint.textContent = fixed ? 'Press it again to put the mistake back.' : 'Press + 1 to take it out.'
  }
  toggle.addEventListener('click', () => show(!pair.classList.contains('fixed')))
  mark.replaceChildren(toggle)
  pair.querySelector('.panel').after(hint)
  pair.querySelector('.run').setAttribute('aria-live', 'polite')
  pair.classList.add('on')
  show(false)
}

// A wall in which each tile is a function, file after file from the left, and says how long the compiler takes after an edit.
async function lay(wall) {
  const canvas = wall.querySelector('canvas'), told = wall.nextElementSibling.querySelector('.told'), narrow = matchMedia('(max-width: 820px)')
  const files = (await (await fetch(wall.dataset.functions)).text()).trim().split('\n').filter(line => line[0] !== '#').map(line => line.split(' '))
  const all = files.flatMap(([file, ...rest], shade) => rest.map(one => { const [name, ms] = one.split(':'); return { file, name, ms, shade } }))
  const glazes = [['#8fdbe2', '#9be2e6'], ['#79cbd7', '#6cc2d0'], ['#b3eaec', '#a7e6e9']]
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
  const pen = canvas.getContext('2d')
  const color = at => all.forEach((f, i) => {
    const x = Math.floor(i / down), y = i % down, much = at(x, y)
    pen.fillStyle = glazes[f.shade % 3][Math.floor(chance(x, y) * 2)]
    pen.fillRect(x, y, 1, 1)
    if (much < .02) return
    pen.globalAlpha = much * .7
    pen.fillStyle = '#1437b8'
    pen.fillRect(x, y, 1, 1)
    pen.globalAlpha = 1
  })
  const { drop, trail } = light(color)
  const stir = act => act(Math.floor(chosen / down), chosen % down)
  const paint = () => {
    down = narrow.matches ? 24 : 12
    canvas.width = all.length / down
    canvas.height = down
    color(() => 0)
    choose(chosen)
  }
  let alone = true
  const at = event => {
    alone = false
    const before = chosen, box = wall.getBoundingClientRect()
    choose(Math.floor((event.clientX - box.left) / box.width * canvas.width) * down + Math.max(0, Math.min(down - 1, Math.floor((event.clientY - box.top) / box.height * down))))
    if (event.type === 'pointerdown') stir(drop); else if (chosen !== before) stir(trail)
  }
  for (const [name, value] of Object.entries({ role: 'slider', tabindex: 0, 'aria-label': 'Function of the compiler', 'aria-valuemin': 1, 'aria-valuemax': all.length })) wall.setAttribute(name, value)
  wall.addEventListener('pointermove', at)
  wall.addEventListener('pointerdown', at)
  wall.addEventListener('keydown', event => {
    const step = { ArrowRight: down, ArrowLeft: -down, ArrowDown: 1, ArrowUp: -1, Home: -all.length, End: all.length }[event.key]
    if (step) { event.preventDefault(); choose(chosen + step); stir(trail) }
  })
  wall.addEventListener('focus', () => { alone = false })
  narrow.addEventListener('change', paint)
  paint()
  // Until someone points at a tile, a few edits happen on their own.
  if (!calm.matches) whenSeen(wall, async () => {
    for (const name of ['is_word', 'code_piece', 'names_at', 'refs_until', 'statement']) {
      if (!alone) return
      choose(all.findIndex(f => f.name === name))
      stir(drop)
      await pause(1900)
    }
  })
}
function chance(x, y) { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n) }

function fill(canvas, mosaic) {
  const COLUMNS = mosaic[0].length, ROWS = mosaic.length, RINGS = 8
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'low-power' })
  if (!gl) return dry(canvas, mosaic)
  const vertex = `#version 300 es
void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0,1);}`
  // All lengths are in tiles, from the middle of the pool, and y goes down.
  const fragment = `#version 300 es
precision highp float;
uniform vec2 size;            // The canvas in pixels.
uniform float tile,time,laid; // The width of a tile in pixels, seconds, and how much of the word is there, from 0 to 1.
uniform vec4 rings[${RINGS}];         // Where something touched the water: x, y, seconds since, strength.
uniform highp sampler2D mosaic;
out vec4 frag;
float chance(vec2 p){p=fract(p*vec2(.1031,.1130));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x);}
float height(vec2 p){
 float t=time*.9,h=0.;
 vec2 q=p+1.6*vec2(sin(p.y*.11+t*.31),cos(p.x*.09-t*.27));
 h+=.30*sin(dot(q,vec2(.21,.12))+t*1.1);
 h+=.22*sin(dot(q,vec2(-.17,.29))-t*1.3);
 h+=.13*sin(dot(q,vec2(.47,-.33))+t*1.9);
 h+=.09*sin(dot(q,vec2(.38,.71))-t*2.3);
 h+=.045*sin(dot(q,vec2(-1.13,.52))+t*3.1);
 for(int i=0;i<${RINGS};i++){
  vec4 r=rings[i];
  if(r.w<=0.)continue;
  float d=length(p-r.xy)-r.z*9.;
  h+=r.w*exp(-r.z*1.3)*exp(-d*d*.07)*cos(d*1.15);
 }
 return h;
}
// Light that the waves gather into bright threads on the floor.
float threads(vec2 p,float t){
 vec2 q=mod(p,6.2832)-250.,i=q;float c=1.;
 for(int n=0;n<4;n++){
  float s=t*(1.-3.5/float(n+1));
  i=q+vec2(cos(s-i.x)+sin(s+i.y),sin(s-i.y)+cos(s+i.x));
  c+=1./length(vec2(q.x/(sin(i.x+s)/.005),q.y/(cos(i.y+s)/.005)));
 }
 return pow(abs(1.17-pow(c/4.,1.4)),8.);
}
vec3 glaze(vec2 cell){
 float n=chance(cell+7.);
 vec2 at=cell+vec2(${COLUMNS}.,${ROWS}.)*.5;
 bool dark=at.x>=0.&&at.y>=0.&&at.x<${COLUMNS}.&&at.y<${ROWS}.&&texelFetch(mosaic,ivec2(at),0).r>.5&&at.x/${COLUMNS}.*.75+chance(cell+3.)*.25<=laid;
 if(dark)return n<.3?vec3(.055,.17,.62):n<.6?vec3(.075,.215,.71):n<.85?vec3(.04,.135,.54):vec3(.11,.28,.78);
 return n<.3?vec3(.60,.88,.90):n<.6?vec3(.54,.845,.88):n<.85?vec3(.66,.91,.92):vec3(.48,.80,.855);
}
vec3 floorAt(vec2 p){
 vec2 cell=floor(p),f=p-cell;
 float soft=max(1.2/tile,.03);
 vec2 e=min(f,1.-f);
 float inside=smoothstep(.055-soft*.5,.055+soft*.5,min(e.x,e.y));
 vec3 joint=vec3(.80,.94,.94);
 // Small tiles would flicker, so their joints fade.
 return mix(mix(glaze(cell),joint,.16),mix(joint,glaze(cell),inside),clamp((tile-3.)/5.,0.,1.));
}
void main(){
 vec2 p=(vec2(gl_FragCoord.x,size.y-gl_FragCoord.y)-size*.5)/tile;
 vec2 half_=size*.5/tile;
 float h=height(p),e=.08;
 vec2 slope=vec2(height(p+vec2(e,0))-h,height(p+vec2(0,e))-h)/e;
 vec2 q=p-slope*2.5;
 vec3 c=floorAt(q);
 float light=threads(q*.17+slope*.35,time*.55);
 c*=.90+.62*light;
 c+=vec3(.10,.12,.10)*light;
 // More water, more blue.
 c=mix(c,vec3(.07,.60,.74),.13+.10*smoothstep(-half_.x,half_.x,p.x));
 // The wall throws a shadow on the floor.
 c*=mix(.62,1.,smoothstep(0.,2.6,q.y+half_.y+slope.y));
 // The rope, and its shadow on the floor.
 float line=half_.y-3.6;
 vec2 s=q-vec2(1.1,line+1.7);
 float gap=smoothstep(.05,.16,abs(fract(s.x/1.9)-.5)*-1.+.5);
 c*=1.-.34*smoothstep(.75,.4,abs(s.y))*gap;
 vec3 n=normalize(vec3(-slope*.55,1.));
 float glint=pow(max(dot(n,normalize(vec3(-.34,-.42,1.))),0.),420.);
 c+=glint*.75;
 float y=(p.y-line-h*.45)/.58,k=floor(p.x/1.9),x=fract(p.x/1.9);
 float a=1.5/(tile*.58);
 float round_=pow(abs(x-.5)*2.,6.)*.35;
 float on=smoothstep(1.+a,1.-a,abs(y)+round_)*smoothstep(.02,.02+1.5/tile,x)*smoothstep(.98,.98-1.5/tile,x);
 vec3 paint=mod(k,8.)<5.?vec3(.97,.98,.97):mod(k,8.)<7.?vec3(.86,.21,.12):vec3(1.,.77,.10);
 paint*=.66+.42*sqrt(max(0.,1.-y*y))-.16*y;
 float cord=smoothstep(.16+a,.16,abs(y));
 c=mix(c,vec3(.93,.95,.93),cord*(1.-on));
 c=mix(c,min(paint,1.),on);
 frag=vec4(c,1);
}`
  const program = gl.createProgram()
  for (const [kind, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind)
    gl.shaderSource(shader, text)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.error(gl.getProgramInfoLog(program)); return }
  gl.useProgram(program)
  const at = name => gl.getUniformLocation(program, name)
  const [size, tile, time, laid, rings] = ['size', 'tile', 'time', 'laid', 'rings'].map(at)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, COLUMNS, ROWS, 0, gl.RED, gl.UNSIGNED_BYTE, Uint8Array.from(mosaic.join(''), c => c === '#' ? 255 : 0))
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)

  const touched = [], opened = performance.now()
  let scale = 1, wide = 1, seen = true, waiting = 0, last = [0, 0]
  const resize = () => {
    const box = canvas.getBoundingClientRect()
    const sharp = Math.min(devicePixelRatio, 2)
    canvas.width = Math.round(box.width * sharp)
    canvas.height = Math.round(box.height * sharp)
    wide = tileWidth(box, COLUMNS, ROWS)
    scale = wide * sharp
    gl.viewport(0, 0, canvas.width, canvas.height)
    if (!waiting) draw(performance.now())
  }
  const touch = (x, y, strength) => {
    touched.push({ x, y, strength, since: performance.now() })
    if (touched.length > RINGS) touched.shift()
  }
  const place = event => {
    const box = canvas.getBoundingClientRect()
    return [(event.clientX - box.left - box.width / 2) / wide, (event.clientY - box.top - box.height / 2) / wide]
  }
  function draw(now) {
    waiting = 0
    gl.uniform2f(size, canvas.width, canvas.height)
    gl.uniform1f(tile, scale)
    gl.uniform1f(time, calm.matches ? 12 : now / 1000 % 3600 + 12)
    gl.uniform1f(laid, calm.matches ? 1 : Math.min(1, (now - opened) / 1300))
    const all = new Float32Array(RINGS * 4)
    touched.forEach((t, i) => all.set([t.x, t.y, (now - t.since) / 1000, t.strength], i * 4))
    gl.uniform4fv(rings, all)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (seen && !calm.matches && !document.hidden) waiting = requestAnimationFrame(draw)
  }
  const wake = () => { if (!waiting) waiting = requestAnimationFrame(draw) }
  canvas.addEventListener('pointermove', event => {
    const [x, y] = place(event)
    if (calm.matches || Math.hypot(x - last[0], y - last[1]) < 5) return
    last = [x, y]
    touch(x, y, .35)
  })
  canvas.addEventListener('pointerdown', event => { if (!calm.matches) touch(...place(event), 1.1) })
  // Now and then a drop falls, unless somebody plays with the water.
  setInterval(() => {
    const quiet = !touched.length || performance.now() - touched.at(-1).since > 3000
    if (seen && quiet && !calm.matches && !document.hidden) touch((Math.random() - .5) * COLUMNS, (Math.random() - .5) * ROWS, .7)
  }, 3500)
  new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; if (seen) wake() }).observe(canvas)
  new ResizeObserver(resize).observe(canvas)
  document.addEventListener('visibilitychange', wake)
  calm.addEventListener('change', wake)
}

// The letters and a few tiles around them always fit.
function tileWidth(box, columns, rows) { return Math.min(box.width / (columns + (box.width < 700 ? 6 : 16)), box.height / (rows + 11)) }

function dry(canvas, mosaic) {
  const box = canvas.getBoundingClientRect(), wide = tileWidth(box, mosaic[0].length, mosaic.length), pen = canvas.getContext('2d')
  const [w, h] = [canvas.width = box.width * 2, canvas.height = box.height * 2], t = wide * 2
  pen.fillStyle = '#d5f0f0'
  pen.fillRect(0, 0, w, h)
  for (let y = Math.floor(-h / 2 / t); y * t < h / 2; y++) for (let x = Math.floor(-w / 2 / t); x * t < w / 2; x++) {
    const dark = mosaic[y + mosaic.length / 2]?.[x + mosaic[0].length / 2] === '#'
    pen.fillStyle = (dark ? ['#0e2b9e', '#1337b5', '#0a228a'] : ['#8fdbe2', '#83d3dc', '#9be2e6'])[Math.floor(chance(x, y) * 3)]
    pen.fillRect(w / 2 + (x + .05) * t, h / 2 + (y + .05) * t, t * .9, t * .9)
  }
}
})()
