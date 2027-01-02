// The sea behind the pages, and the diving bell that goes down in it. On the front page the window follows the bell past
// figures that are as deep as they say, and every other page has its title at a depth of its own. Without WebGL 2, or without
// this file, the style sheet paints the water and shows the figures as text.
(() => {
// The same file also runs as a worker, which shapes the letters while the page goes on.
if (typeof document === 'undefined') {
  onmessage = ({ data }) => { const shaped = swell(data); postMessage(shaped, [shaped.buffer]) }
  return
}

const calm = matchMedia('(prefers-reduced-motion: reduce)')
const own = document.currentScript.src
const stops = [...document.querySelectorAll('.stop')]
const title = document.querySelector('.title, main.deck > h1, main.deck > .lead')
const place = stops.length ? document.body : title
if (!place) return

const GAP = 3.75   // How far apart two figures are: one is out of sight before people read about the next.
const CELL = [1.76, 1.1]
const SHEET = [4.1, 4.6]
const LAST = 4       // The stop at the bottom of the sea.
const LENS = 3.2

const vertex = `#version 300 es
layout(location=0) in vec2 at;
void main(){gl_Position=vec4(at,0,1);}`

const scene = `#version 300 es
precision highp float;
out vec4 frag;
uniform vec2 size, aim, sheet;  // The picture in pixels, where the lamp looks, and the size of the sheet of letters.
uniform float time, depth, small, figures, side, radius;
uniform vec4 cells[${LAST + 1}];          // Where each figure is on the sheet: its middle, and half of its width and height.
uniform vec3 eye, target;
uniform sampler2D letters;
const float GAP=${GAP}, LAST=${LAST}., TAU=6.2831853;
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float chance(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(chance(i),chance(i+vec2(1,0)),f.x),mix(chance(i+vec2(0,1)),chance(i+vec2(1,1)),f.x),f.y);}
float rough(vec2 p){return noise(p)*.55+noise(p*2.1+7.)*.3+noise(p*4.3+3.)*.15;}
vec3 rgb(float r,float g,float b){return pow(vec3(r,g,b)/255.,vec3(2.2));}

vec3 bell(){return vec3(side+(small>.5?0.:.12*sin(time*.4)),-depth*GAP+.04*sin(time*.9)-.25,0.);}

// Blue that gets darker with depth.
vec3 water(float y){
 float d=clamp(-y/(GAP*LAST),0.,1.);
 vec3 c=mix(rgb(40.,214.,204.),rgb(0.,150.,190.),smoothstep(0.,.2,d));
 c=mix(c,rgb(0.,84.,160.),smoothstep(.15,.42,d));
 c=mix(c,rgb(4.,30.,92.),smoothstep(.38,.65,d));
 return mix(c,rgb(1.,4.,20.),smoothstep(.6,.95,d));
}

// Distances, never longer than the real one.
float figure(vec3 p,int i){
 float way=small>.5?0.:(i%2==0?-1.:1.),grow=small>.5?.86:.90;
 p-=vec3(way*1.34,-float(i)*GAP+(small>.5?.95:.1),small>.5?-.2:0.);
 if(abs(p.y)>.95)return abs(p.y)-.72;
 p.xz=rot(way*.16)*p.xz;
 p/=grow;
 vec2 on=clamp(p.xy,-cells[i].zw-.09,cells[i].zw+.09);
 float away=length(vec2(length(p.xy-on),max(abs(p.z)-.3,0.)));
 if(away>.3)return (away-.1)*grow;
 // Red is the square of half the thickness, and green its slope, so this is exact for a round stroke.
 vec2 s=textureLod(letters,(cells[i].xy+on)/sheet+.5,0.).rg;
 return max((p.z*p.z-s.r)/(2.*sqrt(p.z*p.z+s.g*s.g)+.002),length(p.xy-on)*.9)*grow;
}
float fish(vec3 p){
 float shoal=smoothstep(1.1,.5,abs(-p.y/GAP-1.9));
 if(shoal<=0.)return 9.;
 p.x-=time*.35;
 vec3 room=vec3(1.15,.62,1.3),id=floor(p/room);
 if(id.z>=0.)return p.z+.12;
 p=mod(p,room)-room*.5;
 float h=chance(id.xy+id.z*7.);
 if(h<.66)return .35;
 p-=(vec3(h,fract(h*7.3),fract(h*3.1))-.5)*room*.45;
 p.z+=.03*sin(p.x*14.-time*9.+h*20.);
 float body=(length(p/vec3(.15,.062,.035))-1.)*.035;
 vec3 q=p+vec3(.17,0,0);
 float tail=max(max(abs(q.y)-.07*clamp((-q.x+.04)/.07,0.,1.),abs(q.z)-.008),abs(q.x+.01)-.05);
 return min(min(body,tail),.35);
}
float seabed(vec3 p){return (p.y+GAP*LAST+1.15-.35*rough(p.xz*1.3)-.10*rough(p.xz*5.))*.7;}

const float SAND=1.,FIGURE=2.,FISH=3.,HULL=4.,IRON=5.,GLASS=6.,RIVET=7.;
vec2 near(vec2 a,float d,float what){return d<a.x?vec2(d,what):a;}
vec2 map(vec3 p){
 vec2 r=vec2(seabed(p),SAND);
 if(figures>.5){int i=int(floor(depth+.0001));for(int k=max(i-1,0);k<=min(i+1,${LAST});k++)r=near(r,figure(p,k),FIGURE);}
 r=near(r,fish(p),FISH);
 vec3 q=p-bell();
 r=near(r,length(vec2(length(q.xz+vec2(.02*sin(q.y+time),0.)),max(-q.y,0.)))-.014,IRON);
 if(length(q)>radius*2.2)return near(r,length(q)-radius*1.9,HULL);
 q/=radius;
 q.xy=rot(sin(time*.6)*.05)*q.xy;
 r=near(r,(length(q)-1.)*radius,HULL);
 // The window turns to where the lamp looks.
 vec3 v=q;
 v.xz=rot(-atan(aim.x*1.2,1.)*.7)*v.xz;
 v.yz=rot(aim.y*.45)*v.yz;
 float rim=length(v.xy);
 r=near(r,(length(vec2(rim-.56,v.z-.80))-.13)*radius,IRON);
 r=near(r,max(length(v-vec3(0,0,.42))-.68,rim-.55)*radius,GLASS);
 float part=TAU/10.,turn=mod(atan(v.y,v.x)+part*.5,part)-part*.5;
 r=near(r,(length(vec3(cos(turn)*rim-.56,sin(turn)*rim,v.z-.92))-.045)*radius,RIVET);
 vec3 cap=q-vec3(0,1.05,0);
 r=near(r,(length(max(vec2(length(cap.xz)-.26,abs(cap.y)-.13),0.))-.05)*radius,IRON);
 r=near(r,(length(vec2(length(q.xz)-.72,q.y+1.02))-.075)*radius,IRON);
 float leg=mod(atan(q.z,q.x)+.785,1.5708)-.785,out_=length(q.xz);
 r=near(r,(length(max(abs(vec3(cos(leg)*out_-.70,q.y+.86,sin(leg)*out_))-vec3(.035,.17,.035),0.))-.03)*radius,IRON);
 return near(r,(length(vec3(abs(q.x)-.98,q.y-.15,q.z))-.14)*radius,IRON);
}
vec3 normal(vec3 p){vec2 e=vec2(.004,-.004);return normalize(e.xyy*map(p+e.xyy).x+e.yyx*map(p+e.yyx).x+e.yxy*map(p+e.yxy).x+e.xxx*map(p+e.xxx).x);}

// What shiny things reflect: a wide soft light above, and a tall one on each side.
float lights(vec3 d){
 float above=smoothstep(.45,.75,d.y)*smoothstep(.95,.6,abs(d.x));
 float left=smoothstep(.1,.2,d.x+.75)*smoothstep(.1,.0,d.x+.52)*smoothstep(.75,.5,abs(d.y));
 float right=smoothstep(.55,.62,d.x)*smoothstep(.86,.78,d.x)*smoothstep(.6,.4,abs(d.y-.1));
 return above*1.1+left*.9+right*.7;
}
// Light that the waves gather into threads.
float threads(vec2 p){
 float c=0.;
 for(int i=0;i<3;i++){float n=float(i);p+=vec2(sin(p.y*1.7+time*.7+n*2.),cos(p.x*1.9-time*.6+n))*.32;c+=abs(sin(p.x*2.1+n)+cos(p.y*2.3-n));p*=1.32;}
 return pow(clamp(1.-c*.26,0.,1.),3.);
}
vec3 glaze(float what){
 if(what==FIGURE)return mix(rgb(255.,86.,26.),rgb(255.,238.,196.),smoothstep(.3,1.2,depth));
 if(what==HULL)return rgb(255.,84.,22.);
 if(what==IRON)return vec3(.012,.012,.016);
 if(what==GLASS)return vec3(.25,.62,.68);
 if(what==SAND)return rgb(214.,190.,150.);
 if(what==FISH)return rgb(255.,196.,40.)*1.5;
 return rgb(255.,190.,140.);
}

vec3 seen(vec3 way){
 vec3 sun=normalize(vec3(-.45,.8,.55)),b=bell();
 vec3 beam=normalize(vec3(aim.x*1.9,aim.y*1.1+(small>.5?.25:.02),small>.5?.10:.20)),lamp=b+beam*.36;
 float dark=smoothstep(.8,2.4,depth),t=eye.z-1.4,end=eye.z+4.2;
 vec2 h=vec2(1,0);
 for(int i=0;i<90;i++){h=map(eye+way*t);if(h.x<.0025||t>end)break;t+=h.x*.88;}
 bool hit=t<end;
 vec3 p=eye+way*min(t,end);
 float surface=.02+.05*sin(p.x*2.+time*1.2)+.03*sin(p.x*5.-time*1.7);
 vec3 blue=water(p.y-.3),c=blue;
 if(hit){
  vec3 n=normal(p),a=glaze(h.y);
  float s=1.,u=.05;
  for(int i=0;i<14;i++){float d=map(p+n*.01+sun*u).x;s=min(s,8.*d/u);u+=clamp(d,.04,.25);if(s<.02)break;}
  s=clamp(s,0.,1.);
  float day=exp(-max(-p.y,0.)*.16);
  vec3 to=p-lamp;
  float far=length(to);
  to/=far;
  float lit=smoothstep(.86,.95,dot(to,beam))*(.45+.55*max(dot(n,-to),0.))*(.35+.65*max(n.z,0.))/(1.+far*far*.22);
  c=a*(vec3(1.25,1.16,1.)*max(dot(n,sun),0.)*s*day+(blue*1.5+.10*day)*(.35+.65*(.5+.5*n.y))+.035);
  c+=a*vec3(1.,.86,.55)*lit*5.*dark+a*vec3(1.,.8,.5)*dark*.35*exp(-length(p-b)*1.6);
  if(h.y==FIGURE)c+=a*.22*dark;
  vec3 r=reflect(way,n);
  float shine=h.y==HULL||h.y==GLASS?1.:h.y==FIGURE?.45:h.y==IRON?.35:.05;
  c+=shine*(.04+.5*pow(1.-max(dot(-way,n),0.),4.))*(blue*1.4+lights(r)*(.25+day*1.2));
  c+=shine*pow(max(dot(r,sun),0.),70.)*1.1*(day+.25);
  if(p.y<0.)c+=a*threads(p.xz*1.6+p.y)*.9*max(n.y,0.)*day;
  if(h.y==GLASS){
   // The pupil of daylight, which the lamp takes over.
   float pupil=length((p-b).xy-beam.xy*vec2(.5,.4)*radius)/radius;
   c=mix(c,vec3(.005,.01,.02),smoothstep(.20,.17,pupil)*(1.-dark*.85));
   c+=vec3(1.,.9,.6)*dark*1.1+smoothstep(.55,.9,lights(r))*.6;
  }
  if(p.y<surface)c=mix(c,blue,clamp(1.-exp(-max(t-eye.z+1.,0.)*.17),0.,.94));
 }else if(p.y>surface){
  c=mix(rgb(255.,206.,40.),rgb(255.,232.,130.),smoothstep(0.,2.5,p.y));
  float off=length(p.xy-vec2(small>.5?1.0:2.15,1.05));
  c=mix(rgb(255.,90.,31.),c,smoothstep(.55,.565,off));
  c+=vec3(.5,.18,.0)*exp(-max(off-.75,0.)*2.);
 }else{
  c+=vec3(.55,.75,.6)*pow(noise(vec2(p.x*.9+p.y*.35+time*.05,time*.08)),2.)*exp(p.y*.22)*.55;
 }
 // The beam, gathered along the way.
 if(dark>0.){
  float g=0.,j=chance(gl_FragCoord.xy);
  for(int i=0;i<18;i++){
   float q=eye.z-1.6+(float(i)+j)*.22;
   if(q>t)break;
   vec3 x=eye+way*q-lamp;
   float l=length(x);
   g+=smoothstep(.87,.965,dot(x/l,beam))*exp(-l*.55)/(1.+l*.5);
  }
  c+=vec3(1.,.74,.32)*g*.095*dark;
 }
 if((!hit||p.z<0.)&&p.y<=surface)c+=vec3(.9,1.,.9)*smoothstep(.045,.0,abs(p.y-surface))*.5;
 if(depth>.12){
  vec3 x=eye+way*(eye.z/-way.z);
  for(int i=0;i<12;i++){
   float n=float(i),y=fract(n*.37+time*(.10+.05*fract(n*.71))),z=.015+.03*fract(n*.91);
   vec2 q=vec2(b.x+.10*sin(n*9.+time*2.+y*6.)+(fract(n*.53)-.5)*.35,b.y+.45+y*2.6);
   if(q.y>surface-.05)continue;
   float l=length(x.xy-q);
   c+=vec3(.7,.95,1.)*(smoothstep(z,z-.008,l)*smoothstep(z*.45,z,l)*.5+smoothstep(z*.3,0.,length(x.xy-q-vec2(-z*.35,z*.35)))*.8);
  }
 }
 return c;
}
void main(){
 vec2 at=(2.*gl_FragCoord.xy-size)/size.y;
 vec3 ahead=normalize(target-eye),right=normalize(cross(ahead,vec3(0,1,0))),up=cross(right,ahead);
 vec3 c=max(seen(normalize(at.x*right+at.y*up+${LENS.toFixed(1)}*ahead)),0.);
 frag=vec4(pow(c/(1.+max(c-.8,0.)*.5),vec3(1./2.2)),1);
}`

// Smooths edges and, where there are none, sharpens a little. The picture may have fewer pixels than the screen.
const smooth = `#version 300 es
precision highp float;
out vec4 frag;
uniform sampler2D picture;
uniform vec2 pixel, size;
float bright(vec3 c){return dot(c,vec3(.299,.587,.114));}
vec3 at(vec2 u){return texture(picture,u).rgb;}
void main(){
 vec2 u=gl_FragCoord.xy/size;
 vec3 m=at(u);
 float a=bright(at(u+pixel*vec2(-.5,-.5))),b=bright(at(u+pixel*vec2(.5,-.5))),c=bright(at(u+pixel*vec2(-.5,.5))),d=bright(at(u+pixel*vec2(.5,.5))),e=bright(m);
 float low=min(e,min(min(a,b),min(c,d))),high=max(e,max(max(a,b),max(c,d)));
 if(high-low<.045){
  vec3 around=(at(u+pixel*vec2(1,0))+at(u-pixel*vec2(1,0))+at(u+pixel*vec2(0,1))+at(u-pixel*vec2(0,1)))*.25;
  frag=vec4(m+(m-around)*.25,1);
  return;
 }
 vec2 along=vec2(c+d-a-b,a+c-b-d);
 along=clamp(along/(min(abs(along.x),abs(along.y))+max((a+b+c+d)*.03125,.0078)),-6.,6.)*pixel;
 vec3 two=.5*(at(u-along*.1667)+at(u+along*.1667)),four=two*.5+.25*(at(u-along*.5)+at(u+along*.5));
 float l=bright(four);
 frag=vec4(l<low||l>high?two:four,1);
}`

const canvas = document.createElement('canvas')
canvas.className = 'sea'
canvas.setAttribute('aria-hidden', 'true')
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' })
if (!gl) return

const made = (kind, text) => { const shader = gl.createShader(kind); gl.shaderSource(shader, text); gl.compileShader(shader); return shader }
function program(text) {
  const all = gl.createProgram(), places = {}
  const parts = [made(gl.VERTEX_SHADER, vertex), made(gl.FRAGMENT_SHADER, text)]
  for (const part of parts) gl.attachShader(all, part)
  gl.linkProgram(all)
  return { all, parts, at: name => places[name] ??= gl.getUniformLocation(all, name) }
}
const programs = [program(scene), program(smooth)]
for (const { all, parts } of programs) {
  if (gl.getProgramParameter(all, gl.LINK_STATUS)) continue
  if (!gl.isContextLost()) console.error(gl.getProgramInfoLog(all), ...parts.map(part => gl.getShaderInfoLog(part)))
  return
}
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
gl.enableVertexAttribArray(0)
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
const [sheet, picture] = [0, 1].map(unit => {
  const texture = gl.createTexture()
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  for (const [name, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, name, value)
  return texture
})
const frame = gl.createFramebuffer()

const front = stops.length > 0
const own_depth = Number(title?.dataset.depth ?? 2.4)
let width = 0, height = 0, small = false, cells = null, depth = front ? 0 : own_depth, seen = true
let aim = [0, 0], pointer = null, pointed = -9
let waiting = 0, last = 0

// ---- How sharp ----

const most = () => Math.min(3, devicePixelRatio)
let scale = Math.min(2, devicePixelRatio), limit = 9, slow = 16, rest = 20, drawn = [0, 0]

// Thirty frames a second are enough to stay sharp. Below 1.5 pixels per point only if even that is far too slow.
function govern(took) {
  if (rest > 0) { rest -= Math.max(1, took / 33); slow = took; return }
  slow += (took - slow) * .12
  if (slow > 38 && scale > .4) {
    const least = slow > 90 ? .4 : Math.min(1.5, devicePixelRatio)
    const next = Math.max(least, scale * Math.max(.6, Math.sqrt(32 / slow)))
    if (next < scale * .97) { limit = scale * .97; scale = next; rest = 14 }
  } else if (slow < 21 && scale * 1.15 < Math.min(limit, most())) {
    scale *= 1.15
    rest = 40
  }
}

// ---- Where the bell is ----

// How much of the sea fits into the height of the window, so that a figure next to the bell fits into its width.
const high = () => !front ? small ? height / 150 : 1.9 : small ? 3.9 : Math.max(2.6, 4.7 * height / width)

// Near a figure the sea moves as far as the page does. Between two of them, behind what people read, it waits.
function depth_now() {
  if (!front) return own_depth
  const middles = stops.map(stop => { const box = stop.getBoundingClientRect(); return box.top + box.height / 2 })
  const here = canvas.getBoundingClientRect().top + height / 2, whole = height * GAP / high()
  let i = middles.findLastIndex(middle => middle <= here)
  if (i < 0) return 0
  if (i === stops.length - 1) return i
  const gone = here - middles[i], left = middles[i + 1] - here
  if (gone + left <= whole) return i + gone / (gone + left)
  return i + Math.max(Math.min(.5, gone / whole), 1 - left / whole)
}

function move(time, took) {
  const soon = depth_now()
  depth = calm.matches || Math.abs(soon - depth) > 1.5 ? soon : depth + (soon - depth) * Math.min(1, took * 18)
  // Unless somebody points somewhere, the lamp looks at what there is to read.
  const where = Math.round(depth) % 2 ? 1 : -1
  const idle = small && front ? [Math.sin(time * .5) * .25, .8 + Math.sin(time * .6) * .1]
    : [(front ? where : -1) * (.7 + Math.sin(time * .4) * .15), .24 + Math.sin(time * .6) * .1]
  const goal = pointer && time - pointed < 4 ? pointer : idle
  aim = calm.matches ? idle : aim.map((value, i) => value + (goal[i] - value) * Math.min(1, took * 3.5))
}

// ---- Drawing ----

function draw(time) {
  const [full, tall] = [width, height].map(x => Math.round(x * most()))
  const [w, h] = [width, height].map(x => Math.max(1, Math.round(x * scale)))
  if (canvas.width !== full || canvas.height !== tall) { canvas.width = full; canvas.height = tall }
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
  if (drawn[0] !== w || drawn[1] !== h) {
    drawn = [w, h]
    gl.activeTexture(gl.TEXTURE1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, picture, 0)
  }
  const [sea, edges] = programs, view = high()
  // On a narrow page the bell hangs above the title, which can be long.
  const target = [0, -depth * GAP - (front || !small ? .12 : .25 + (height / 2 - 112) / 150), 0]
  const eye = [front ? aim[0] * .2 : 0, target[1] + (front ? .25 : .1), LENS * view / 2]
  gl.viewport(0, 0, w, h)
  gl.useProgram(sea.all)
  gl.uniform2f(sea.at('size'), w, h)
  gl.uniform2f(sea.at('aim'), ...aim)
  gl.uniform2f(sea.at('sheet'), ...SHEET)
  gl.uniform1f(sea.at('time'), time)
  gl.uniform1f(sea.at('depth'), depth)
  gl.uniform1f(sea.at('small'), small ? 1 : 0)
  gl.uniform1f(sea.at('figures'), cells ? 1 : 0)
  // On other pages the bell hangs at the right, as far out as what people read.
  gl.uniform1f(sea.at('side'), front ? 0 : Math.min(width / height * view / 2 - .75, 590 / height * view - .5))
  gl.uniform1f(sea.at('radius'), front && small ? .3 : .4)
  gl.uniform4fv(sea.at('cells'), cells ?? new Float32Array(4 * LAST + 4))
  gl.uniform3f(sea.at('eye'), ...eye)
  gl.uniform3f(sea.at('target'), ...target)
  gl.uniform1i(sea.at('letters'), 0)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.viewport(0, 0, full, tall)
  gl.useProgram(edges.all)
  gl.uniform1i(edges.at('picture'), 1)
  gl.uniform2f(edges.at('pixel'), 1 / w, 1 / h)
  gl.uniform2f(edges.at('size'), full, tall)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
}

function turn(now) {
  waiting = 0
  if (gl.isContextLost() || !width || !height) return
  const took = last ? now - last : 16
  if (last && took < 1000) govern(Math.min(250, took))
  last = now
  const time = calm.matches ? 5 : now / 1000 % 3600
  move(time, Math.min(.05, took / 1000))
  draw(time)
  if (seen && !calm.matches && !document.hidden) waiting = requestAnimationFrame(turn); else last = 0
}
const wake = () => { if (!waiting) waiting = requestAnimationFrame(turn) }

// ---- Letters ----

// Writes the figures on one sheet and has the worker swell them.
async function shape() {
  const words = stops.map(stop => stop.dataset.figure)
  await document.fonts.load('400 100px Shrikhand', words.join(''))
  const w = 900, h = Math.round(w * SHEET[1] / SHEET[0]), unit = w / SHEET[0]
  const page = document.createElement('canvas'), pen = page.getContext('2d', { willReadFrequently: true })
  page.width = w
  page.height = h
  pen.font = '400 100px Shrikhand'
  const all = new Float32Array(4 * LAST + 4)
  words.forEach((word, i) => {
    const x = (i % 2 ? 1 : -1) * 1.02, y = 1.5 - Math.floor(i / 2) * 1.5
    const ink = pen.measureText(word), long = ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight, tall = ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent
    const grow = Math.min(CELL[0] / long, CELL[1] / tall)
    all.set([x, y, long * grow / 2, tall * grow / 2], i * 4)
    pen.setTransform(grow * unit, 0, 0, grow * unit, (x + SHEET[0] / 2 - long * grow / 2) * unit, (SHEET[1] / 2 - y - tall * grow / 2) * unit)
    pen.fillText(word, ink.actualBoundingBoxLeft, ink.actualBoundingBoxAscent)
  })
  const dots = pen.getImageData(0, 0, w, h).data, ink = Uint8Array.from({ length: w * h }, (_, i) => dots[i * 4 + 3])
  const worker = new Worker(own)
  const shaped = await new Promise((done, failed) => {
    worker.onmessage = ({ data }) => done(data)
    worker.onerror = failed
    worker.postMessage({ ink, w, h, unit })
  }).finally(() => worker.terminate())
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, sheet)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, w, h, 0, gl.RG, gl.FLOAT, shaped)
  cells = all
  document.documentElement.classList.add('solid')
  wake()
}

// Inside of the ink, the height of a skin stretched over it, so that strokes swell like balloons. Outside, a negative distance.
function swell({ ink, w, h, unit }) {
  const pixel = 1 / unit, edge = .12
  let skin = null, before = 0
  for (const [step, times] of [[4, 140], [2, 60], [1, 34]]) {
    const wide = Math.floor(w / step), high = Math.floor(h / step), next = new Float32Array(wide * high), inside = new Uint8Array(wide * high), push = (pixel * step) ** 2
    for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) {
      const i = y * wide + x
      inside[i] = ink[Math.min(h - 1, y * step + (step >> 1)) * w + Math.min(w - 1, x * step + (step >> 1))] > 127
      if (skin && inside[i]) next[i] = skin[Math.min(skin.length / before - 1, y >> 1) * before + Math.min(before - 1, x >> 1)]
    }
    for (let t = 0; t < times; t++) for (let y = 1; y < high - 1; y++) for (let i = y * wide + 1, end = i + wide - 2; i < end; i++) {
      if (inside[i]) next[i] += 1.75 * ((next[i - 1] + next[i + 1] + next[i - wide] + next[i + wide] + push) / 4 - next[i])
    }
    skin = next
    before = wide
  }
  const far = distances(ink, w, h), thick = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const away = Math.max(0, far[i] - .5 + (far[i] < 2 ? .5 - ink[i] / 255 : 0)) * pixel
    far[i] = away
    thick[i] = ink[i] > 127 ? 2 * skin[i] : -(away * away + 2 * edge * away)
  }
  // A little blur takes the steps out of the outline.
  const soft = new Float32Array(thick)
  for (let y = 1; y < h - 1; y++) for (let i = y * w + 1, end = i + w - 2; i < end; i++) {
    soft[i] = (thick[i] * 4 + 2 * (thick[i - 1] + thick[i + 1] + thick[i - w] + thick[i + w]) + thick[i - w - 1] + thick[i - w + 1] + thick[i + w - 1] + thick[i + w + 1]) / 16
  }
  const out = new Float32Array(w * h * 2)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, to = ((h - 1 - y) * w + x) * 2
    const across = soft[y * w + Math.min(w - 1, x + 1)] - soft[y * w + Math.max(0, x - 1)], down = soft[Math.min(h - 1, y + 1) * w + x] - soft[Math.max(0, y - 1) * w + x]
    out[to] = soft[i]
    out[to + 1] = ink[i] > 127 ? Math.hypot(across, down) / pixel / 4 : edge + far[i]
  }
  return out
}

// How many pixels each one is away from the ink, after Felzenszwalb and Huttenlocher.
function distances(ink, w, h) {
  const all = Float32Array.from(ink, a => a > 127 ? 0 : 1e7), size = Math.max(w, h)
  const line = new Float64Array(size), best = new Int32Array(size), from = new Float64Array(size + 1)
  const pass = (count, start, step) => {
    for (let i = 0; i < count; i++) line[i] = all[start + i * step]
    let k = 0
    best[0] = 0
    from[0] = -Infinity
    from[1] = Infinity
    for (let i = 1; i < count; i++) {
      let s
      while ((s = (line[i] + i * i - line[best[k]] - best[k] ** 2) / (2 * i - 2 * best[k])) <= from[k]) k--
      best[++k] = i
      from[k] = s
      from[k + 1] = Infinity
    }
    k = 0
    for (let i = 0; i < count; i++) {
      while (from[k + 1] < i) k++
      all[start + i * step] = (i - best[k]) ** 2 + line[best[k]]
    }
  }
  for (let x = 0; x < w; x++) pass(h, x, w)
  for (let y = 0; y < h; y++) pass(w, y * w, 1)
  return all.map(Math.sqrt)
}

// ---- Starting ----

place.prepend(canvas)
document.documentElement.classList.add('deep')
canvas.addEventListener('webglcontextlost', () => document.documentElement.classList.remove('deep', 'solid'))
new ResizeObserver(() => {
  width = canvas.clientWidth
  height = canvas.clientHeight
  small = front ? width < height : width < 700
  wake()
}).observe(canvas)
// It only keeps moving while there is something of it to see.
const open = new Set()
const watch = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) if (isIntersecting) open.add(target); else open.delete(target)
  seen = open.size > 0
  if (seen) wake()
})
for (const part of front ? stops : [place]) watch.observe(part)
if (front) addEventListener('scroll', wake, { passive: true })
addEventListener('pointermove', event => {
  if (event.pointerType !== 'mouse') return
  const box = canvas.getBoundingClientRect()
  pointer = [(event.clientX - box.left) / width * 2 - 1, 1 - (event.clientY - box.top) / height * 2]
  if (!front) pointer = [Math.max(-1, Math.min(1, pointer[0] - .5)) * 1.4, pointer[1]]
  pointed = performance.now() / 1000 % 3600
}, { passive: true })
document.addEventListener('visibilitychange', wake)
calm.addEventListener('change', wake)
if (front) shape().catch(error => console.warn(error))
})()
