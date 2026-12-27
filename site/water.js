// The page is a glass of water: the rim is at its top, the base at its end, and scrolling goes down through it.
// Without WebGL 2 the style sheet draws a still version.
(() => {
const canvas = document.querySelector('canvas'), gl = canvas.getContext('webgl2', { antialias: false, alpha: false })
if (!gl) return

const COLUMNS = 160, BUBBLES = 22, RINGS = 6
const vertex = `#version 300 es
void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0,1);}`
const fragment = `#version 300 es
precision highp float;
uniform vec2 view;           // Window, in CSS pixels. All lengths are, and y goes down the page.
uniform float ratio,scroll,page,time;
uniform vec2 surface[${COLUMNS}];   // Height of the water at the front and at the back.
uniform float text;          // Where white text starts. There is always water behind it.
uniform highp sampler2D letters;
uniform vec4 mark;           // Where the wordmark is: x, y, width, height.
uniform vec3 bubbles[${BUBBLES}];
uniform vec4 rings[${RINGS}];
uniform vec4 glass;          // Margin, wall, base, foot.
out vec4 frag;
float S(float a,float b,float x){return smoothstep(0.,1.,(x-a)/(b-a));}
float G(float x,float r){x/=r;return exp(-x*x);}
float box(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(0.,max(q.x,q.y))-r;}
float ink(vec2 p,float blur){
 if(mark.z<1.)return 0.;
 vec2 uv=(p-mark.xy)/mark.zw;
 if(uv.x<-.1||uv.x>1.1||uv.y<-.2||uv.y>1.2)return 0.;
 return textureLod(letters,(uv+vec2(.1,.2))/vec2(1.2,1.4),blur).r;
}
// Light that a moving surface focuses into bright threads.
float threads(vec2 p,float t){
 vec2 q=mod(p,6.2832)-250.,i=q;float c=1.;
 for(int n=0;n<4;n++){
  float s=t*(1.-3.5/float(n+1));
  i=q+vec2(cos(s-i.x)+sin(s+i.y),sin(s-i.y)+cos(s+i.x));
  c+=1./length(vec2(q.x/(sin(i.x+s)/.005),q.y/(cos(i.y+s)/.005)));
 }
 return pow(abs(1.17-pow(c/4.,1.4)),8.);
}
vec3 air(vec2 p){
 float y=p.y/view.y;
 vec3 c=mix(vec3(.80,.87,.965),vec3(.965,.985,1.),S(0.,.3,y));
 return c+vec3(.05)*G(p.x-view.x*.62,view.x*.2);
}
vec3 water(vec2 p,float top){
 float d=max(0.,p.y-top)/max(560.,view.y),end=page-glass.w-glass.z;
 vec3 c=mix(vec3(.06,.62,1.),vec3(.025,.19,.86),S(0.,mark.z>1.?clamp(view.x*.22,85.,215.):80.,p.y-top));
 c=mix(c,vec3(.02,.12,.78),S(.25,1.5,d));
 c=mix(c,vec3(.012,.045,.46),S(1.3,3.6,d));
 vec2 q=p/420.;
 float glow=sin(q.x*1.7+sin(q.y*1.3+time*.21)*1.4+time*.13)*sin(q.y*1.9-time*.17+sin(q.x*1.1)*1.2);
 c+=vec3(.0,.06,.12)*glow*(1.-.4*S(0.,2.,d));
 // Shafts of light, spreading from a lamp above the glass.
 float a=(p.x-view.x*.6)/(d*.55+.9)/150.;
 float shaft=(.5+.5*sin(a*2.1+time*.23))*(.5+.5*sin(a*3.7-time*.31+1.))+.35*pow(.5+.5*sin(a*7.3+time*.4),3.);
 c+=vec3(.03,.22,.34)*shaft*exp(-d*.8)*S(0.,.12,d)*.72;
 c+=vec3(.10,.55,.6)*threads(p/vec2(190.,140.),time*.45)*(.26*exp(-d*2.6)+.12*exp(-d*.45));
 // The base throws light back up.
 float up=(end-p.y)/230.;
 c+=vec3(.0,.15,.34)*exp(-max(0.,up)*1.7)*(.7+.6*threads(p/vec2(210.,90.),time*.5));
 return c;
}
void main(){
 vec2 p=vec2(gl_FragCoord.x,view.y*ratio-gl_FragCoord.y)/ratio;
 vec2 at=p;                  // On the window, for light on the front of the glass.
 p.y+=scroll;
 vec2 s=p;
 float aa=.75/ratio,m=glass.x,w=glass.y,foot=page-glass.w;
 float column=clamp(p.x/view.x*${COLUMNS}.-.5,0.,${COLUMNS - 1}.);
 int left=int(column);
 vec2 h=min(mix(surface[left],surface[min(left+1,${COLUMNS - 1})],fract(column)),vec2(text));
 float front=h.x,back=min(h.y,front-5.);
 float wet=S(-aa,aa,p.y-front);

 vec3 c=air(p);
 float shine=0.;
 if(p.y>back-3.){
  if(p.y>front-2.){
   for(int i=0;i<${RINGS};i++){
    vec4 r=rings[i];if(r.w<=0.)continue;
    vec2 v=p-r.xy;float l=length(v)+.01,e=l-r.z*240.;
    float k=sin(e*.085)*exp(-e*e*.0011)*exp(-r.z*2.1)*r.w;
    s+=v/l*k*13.;shine+=k*.16;
   }
   for(int i=0;i<${BUBBLES};i++){
    vec3 b=bubbles[i];if(b.z<=0.)continue;
    vec2 v=(p-b.xy)/b.z;float l=length(v);if(l>1.2)continue;
    float in_=S(1.+aa/b.z,1.-aa/b.z,l);
    s=mix(s,b.xy-v*b.z*(1.+4.*l*l),in_);
    shine+=in_*(.42*S(.62,1.,l)*(.6-.5*v.y)+.9*G(length(v-vec2(-.36,-.42)),.2)-.05);
   }
  }
  vec3 deep=water(s,front)+shine*vec3(.6,.9,1.);
  // The top of the water, seen from slightly above.
  float k=clamp((p.y-back)/max(1.,front-back),0.,1.);
  vec3 top=mix(vec3(.42,.95,1.),vec3(.03,.55,1.),k*k*.9);
  top+=vec3(.35,.4,.3)*G(k-.35-.2*sin(p.x*.012+time*.6),.16)*(.5+.5*sin(p.x*.007-time*.35));
  c=mix(c,top,S(-aa,aa,p.y-back));
  c=mix(c,vec3(.52,.66,.8),.7*G(p.y-back,1.1));
  c=mix(c,deep,wet);
  c=mix(c,vec3(.02,.08,.42),.75*G(p.y-front-1.2,1.3));
  c+=vec3(.5,.7,.6)*.55*G(p.y-front+1.6,1.2);
  c+=vec3(.05,.35,.3)*exp(-max(0.,p.y-front)/16.)*wet;
 }

 // The wordmark stands in the middle of the glass, so the water cuts it and bends what is below.
 if(mark.z>1.){
  float cut=mix(back,front,.45);
  float dry=ink(p,0.)*S(aa,-aa,p.y-cut);
  float sheen=ink(vec2(p.x,2.*cut-p.y)+vec2(sin(p.y*.4+time*3.)*3.,0.),2.)*S(-aa,aa,p.y-cut)*(1.-wet);
  c=mix(c,vec3(.02,.094,.73),dry);
  c=mix(c,vec3(.02,.2,.85),sheen*.55);
  if(wet>0.){
   vec2 mid=mark.xy+mark.zw*vec2(.5,.36),q=mid+(s-mid)/vec2(1.035,1.02);
   // Blended between columns, because a slope that jumps at each one cuts steps into the letters.
   int next=min(left+1,${COLUMNS - 1});
   float slope=mix(surface[min(left+2,${COLUMNS - 1})].x-surface[max(left-2,0)].x,surface[min(next+2,${COLUMNS - 1})].x-surface[max(next-2,0)].x,fract(column))/(4.*view.x/${COLUMNS}.);
   q.x+=mark.z*.013+slope*26.+sin(s.y*48./mark.z+time*1.7)*mark.z*.0035+sin(s.y*118./mark.z-time*2.3)*mark.z*.0014;
   q.y+=sin(s.x*21./mark.z+time*1.3)*mark.z*.002;
   vec2 off=q-vec2(mark.z*.012,mark.z*.02);float shade=0.,o=mark.z*.008;
   for(int i=0;i<8;i++){float a=float(i)*.785;shade+=ink(off+vec2(cos(a),sin(a))*o*(i%2==0?1.:.45),2.5);}
   c*=1.-.06*wet*shade;
   float lit=threads(s/vec2(120.,90.),time*.55);
   c=mix(c,mix(vec3(.80,.95,1.),vec3(1.),clamp(lit*1.5,0.,1.)),wet*ink(q,0.));
  }
 }

 // Glass. 'across' goes from the inside of a wall (0) to its outside (1).
 vec2 reach=vec2(view.x*.5-m,4000.);
 float outer=box(vec2(p.x-view.x*.5,p.y-foot+4000.),reach,w*2.+8.);
 float inner=box(vec2(p.x-view.x*.5,p.y-(foot-glass.z)+4000.),reach-vec2(w,0.),w+10.);
 float lip=10.,near=max(0.,-inner);
 c*=1.-vec3(.42,.30,.12)*exp(-near/w)*wet;             // The water darkens where it meets the wall.
 c-=vec3(.10,.07,.03)*exp(-near/(w*.7))*(1.-wet);
 float wall=S(-aa,aa,inner)*S(aa,-aa,outer)*S(lip-aa,lip+aa,p.y);
 if(wall>0.){
  float across=clamp(inner/max(.01,inner-outer),0.,1.),base=S(foot-glass.z-w,foot-glass.z+w,p.y);
  // Clear glass shows what is behind it, bent: the water, brighter and shifted.
  vec3 blue=water(vec2(view.x-p.x*.6,p.y-90.*across),front)*vec3(1.,1.12,1.06)+vec3(.02,.13,.12);
  vec3 g=mix(vec3(.86,.91,.97),blue,S(-aa,14.,p.y-front));
  float lit=threads(vec2(p.x/150.,across*1.6+1.),time*.5);
  g=mix(g,mix(vec3(.05,.36,.98),vec3(.60,.88,1.),across*across),base*.8);
  g+=vec3(.25,.6,.6)*lit*base*(1.-across);
  g=mix(g,vec3(.90,.96,1.),.75*S(.55,1.,across));      // The edge turns away and mirrors the room.
  g=mix(g,vec3(.02,.10,.42),.55*G(inner,1.1)+.35*G(outer,1.));
  g+=.5*G(across-.3,.07)*(.6+.4*sin(p.y*.004+p.x*.004));
  c=mix(c,g,wall);
 }
 // The tabletop, with the shadow of the glass and the light it focuses.
 float out_=S(-aa,aa,outer);
 if(out_>0.){
  float y=(p.y-foot)/max(1.,glass.w),ground=S(foot-60.,foot,p.y);
  vec3 t=mix(vec3(.87,.925,.985),vec3(.95,.975,1.),ground*S(0.,1.,y));
  t-=vec3(.34,.22,.06)*exp(-max(0.,outer)/(glass.w*.3))*ground;
  float f=y-.45-.10*sin(p.x*.006+time*.3)-.04*sin(p.x*.017-time*.5);
  t+=vec3(.0,.30,.45)*G(f,.13)*ground*.6+vec3(.3)*G(f-.03,.035)*ground;
  c=mix(c,t,out_);
 }
 // The rim: its far edge, then its near one.
 if(p.y<40.){
  float inside=S(m,m+w,p.x)*S(view.x-m,view.x-m-w,p.x);
  c=mix(c,vec3(.86,.92,.985),S(lip+aa,lip-aa,p.y));
  c=mix(c,vec3(.24,.36,.62),.5*G(p.y-lip,.9)*S(m,m+w,p.x)*S(view.x-m,view.x-m-w,p.x));
  c=mix(c,vec3(1.),.8*G(p.y-lip-3.5,2.)*inside);
 }
 float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
 frag=vec4(clamp(c+(grain-.5)*.01,0.,1.),1.);
}`

const program = gl.createProgram()
for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
  const shader = gl.createShader(type)
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  gl.attachShader(program, shader)
}
gl.linkProgram(program)
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
  for (const shader of gl.getAttachedShaders(program)) console.error(gl.getShaderInfoLog(shader))
  return
}
gl.useProgram(program)
const places = {}
const at = name => places[name] ??= gl.getUniformLocation(program, name)
gl.uniform1i(at('letters'), 1)

function texture(unit, filter) {
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
}
texture(1, gl.LINEAR_MIPMAP_LINEAR)

const level = document.querySelector('.level'), word = document.querySelector('.mark')
const text = document.querySelector('.lead') ?? document.querySelector('h1')
const calm = matchMedia('(prefers-reduced-motion: reduce)')
let width, height, page, line, room, glass, inked = 0
let quality = 1.5, slow = 0, last = 0, time = 2, raf = 0, scrolled = scrollY
let fill = calm.matches ? 0 : 1

function measure() {
  width = canvas.clientWidth
  height = canvas.clientHeight
  page = Math.max(document.documentElement.scrollHeight, innerHeight)
  line = level.offsetTop
  room = text.offsetTop - line
  gl.uniform1f(at('text'), text.offsetTop - 12)
  const style = getComputedStyle(document.documentElement), px = name => parseFloat(style.getPropertyValue(name))
  glass = [px('--edge'), px('--wall'), px('--base'), px('--foot')]
  const ratio = Math.min(quality, devicePixelRatio)
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  gl.viewport(0, 0, canvas.width, canvas.height)
  gl.uniform2f(at('view'), width, height)
  gl.uniform1f(at('ratio'), canvas.height / height)
  gl.uniform1f(at('page'), page)
  gl.uniform4f(at('glass'), ...glass)
  if (!word) return
  const box = word.getBoundingClientRect()
  gl.uniform4f(at('mark'), box.left, box.top + scrollY, box.width, box.height)
  const wide = Math.min(2048, Math.round(box.width * Math.min(2, devicePixelRatio) * 1.2))
  if (wide !== inked) drawLetters(inked = wide)
}

// The letters with room around them, so that bent and blurred copies stay inside the texture.
function drawLetters(wide) {
  const sheet = document.createElement('canvas'), pen = sheet.getContext('2d'), scale = wide / 1.2 / 440
  sheet.width = wide
  sheet.height = Math.round(141 * 1.4 * scale)
  pen.fillRect(0, 0, sheet.width, sheet.height)
  pen.fillStyle = '#fff'
  for (const path of document.querySelectorAll('#agua path')) {
    pen.setTransform(scale, 0, 0, scale, (44 + Number(path.dataset.x || 0)) * scale, 28.2 * scale)
    pen.fill(new Path2D(path.getAttribute('d')), 'evenodd')
  }
  gl.activeTexture(gl.TEXTURE1)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet)
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.activeTexture(gl.TEXTURE0)
}

// The surface is a row of columns that pull on their neighbors, so waves travel and bounce off the walls.
const lift = new Float32Array(COLUMNS), speed = new Float32Array(COLUMNS), heights = new Float32Array(COLUMNS * 2)
function push(x, force, reach) {
  if (!width) return   // A page that loads hidden is not measured yet, and one NaN here would stay in the water for good.
  const center = x / width * COLUMNS
  for (let i = 0; i < COLUMNS; i++) speed[i] += force * Math.exp(-(((i - center) / reach) ** 2))
}
// Moving the whole glass makes all of it slosh.
function slosh(force) {
  for (let i = 0; i < COLUMNS; i++) speed[i] += force * Math.cos(Math.PI * (i + .5) / COLUMNS)
}
let owed = 0
function flow(elapsed) {
  owed = Math.min(owed + elapsed, .05)
  for (; owed > 0; owed -= 1 / 240) {
    for (let i = 0; i < COLUMNS; i++) {
      const left = lift[Math.max(0, i - 1)], right = lift[Math.min(COLUMNS - 1, i + 1)]
      speed[i] += ((left + right - 2 * lift[i]) * 9000 - lift[i] * 6 - speed[i] * 1.1) / 240
    }
    // Ripples as narrow as a column would show as a ragged edge.
    for (let i = 0; i < COLUMNS; i++) speed[i] += (speed[Math.max(0, i - 1)] + speed[Math.min(COLUMNS - 1, i + 1)] - 2 * speed[i]) * .02
    for (let i = 0; i < COLUMNS; i++) lift[i] = Math.max(-120, Math.min(120, lift[i] + speed[i] / 240))
  }
}
function shape() {
  const tall = Math.min(34, width * .035), rise = fill ** 3 * room * .6   // The text is white, so it is under water from the start.
  for (let i = 0; i < COLUMNS; i++) {
    const x = i / (COLUMNS - 1), big = 5.6 * x + .5 * Math.sin(time * .8)
    const wave = tall * Math.cos(time * .9) * Math.sin(big) + tall * .28 * Math.sin(11 * x + time * 1.7)
    const behind = tall * Math.cos(time * .9 - .5) * Math.sin(big + .35) + tall * .28 * Math.sin(11 * x + time * 1.7 + 1)
    heights[i * 2] = line + rise + wave + lift[i]
    heights[i * 2 + 1] = line + rise + behind + lift[COLUMNS - 1 - i] * .15 + lift[i] * .7 - tall * .95 - 5
  }
  gl.uniform2fv(at('surface'), heights)
}
const surfaceAt = x => heights[2 * Math.max(0, Math.min(COLUMNS - 1, Math.round(x / width * COLUMNS)))]

const bubbles = Array.from({ length: BUBBLES }, () => ({ x: 0, y: 0, r: 0, seed: 0, wait: Math.random() * 7 }))
const spots = new Float32Array(BUBBLES * 3)
function release(bubble, x, y, r) { Object.assign(bubble, { x, y, r, seed: Math.random() * 9 }) }
function rise(elapsed) {
  bubbles.forEach((b, i) => {
    if (b.r > 0) {
      b.y -= (38 + b.r * 11) * elapsed
      b.x += Math.sin(time * 3 + b.seed) * b.r * 2.2 * elapsed
      if (b.y - b.r < surfaceAt(b.x)) {
        push(b.x, -b.r * 9, 2)
        b.r = 0
      }
      if (b.y < scrollY - 60) b.r = 0
      if (!b.r) b.wait = Math.random() * 6
    } else if ((b.wait -= elapsed) < 0) {
      const inside = glass[0] + glass[1] * 2, from = Math.min(scrollY + height + 20, page - glass[2] - glass[3] - 12)
      release(b, inside + Math.random() * (width - 2 * inside), from, 1.5 + Math.random() ** 3 * 9)
    }
    spots.set([b.x, b.y, b.r], i * 3)
  })
}

const rings = new Float32Array(RINGS * 4)
let nextRing = 0
function ring(x, y, strength) {
  rings.set([x, y, 0, strength], nextRing * 4)
  nextRing = (nextRing + 1) % RINGS
}

function draw() {
  shape()
  gl.uniform1f(at('scroll'), scrollY)
  gl.uniform1f(at('time'), time)
  gl.uniform3fv(at('bubbles'), spots)
  gl.uniform4fv(at('rings'), rings)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
}

function frame(now) {
  const passed = last ? (now - last) / 1000 : 0, elapsed = Math.min(passed, .1)
  last = now
  // Give up sharpness, not smoothness. A steady 30 frames per second is how some devices save power. The text is not part of the picture and stays sharp.
  slow = passed > .04 && passed < .5 ? slow + 1 : Math.max(0, slow - .25)
  if (slow > 12 && quality > .5) {
    quality = Math.max(.5, Math.min(quality, devicePixelRatio) * .75)
    slow = 0
    measure()
  }
  time += elapsed
  fill = Math.max(0, fill - elapsed / 1.6)
  const moved = scrollY - scrolled
  scrolled = scrollY
  if (moved) slosh(Math.max(-60, Math.min(60, moved)) * 1.3)
  for (let i = 0; i < RINGS; i++) if ((rings[i * 4 + 2] += elapsed) > 2) rings[i * 4 + 3] = 0
  flow(elapsed)
  rise(elapsed)
  draw()
  raf = requestAnimationFrame(frame)
}

function start() {
  cancelAnimationFrame(raf)
  last = 0
  if (document.hidden || gl.isContextLost()) return
  measure()
  if (calm.matches) {
    fill = 0
    spots.fill(0)
    rings.fill(0)
    draw()
  } else {
    raf = requestAnimationFrame(frame)
  }
}

let trail = 0, before = null
addEventListener('pointermove', e => {
  if (calm.matches) return
  const x = e.clientX, y = e.clientY + scrollY, was = before ?? { x, y }
  before = { x, y }
  const dx = x - was.x, dy = y - was.y, near = Math.exp(-(((y - surfaceAt(x)) / 90) ** 2))
  push(x, near * Math.max(-90, Math.min(90, dy * 5 - Math.abs(dx) * 1.5)), 5)
  trail += Math.hypot(dx, dy)
  if (trail > 150 && y > surfaceAt(x)) {
    trail = 0
    ring(x, y, .35)
  }
}, { passive: true })
addEventListener('pointerdown', e => {
  if (calm.matches) return
  const x = e.clientX, y = e.clientY + scrollY, top = surfaceAt(x)
  push(x, 420 * Math.exp(-Math.abs(y - top) / 200), 6)
  if (y < top) return
  ring(x, y, 1)
  const spare = bubbles.filter(b => !b.r).slice(0, 5)
  for (const b of spare) release(b, x + (Math.random() - .5) * 50, y + Math.random() * 40, 2 + Math.random() * 7)
}, { passive: true })
addEventListener('scroll', () => calm.matches && draw(), { passive: true })
document.addEventListener('visibilitychange', start)
calm.addEventListener('change', start)
new ResizeObserver(start).observe(document.body)
addEventListener('resize', start)
document.fonts.ready.then(start)
canvas.addEventListener('webglcontextlost', () => {
  cancelAnimationFrame(raf)
  document.documentElement.classList.remove('water')
})
document.documentElement.classList.add('water')
start()
})()
