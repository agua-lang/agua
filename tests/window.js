// Uses the mouse on a Mac: osascript -l JavaScript tests/window.js PROCESS HEIGHT (click X Y | corner DX DY)..
// Places are in the window's content, which is HEIGHT points high. `corner` drags the lower right one, and comes last.
ObjC.import('Cocoa')
ObjC.bindFunction('CGPreflightPostEventAccess', ['bool', []])

function run([id, height, ...steps]) {
  if (!$.CGPreflightPostEventAccess()) return 'denied'
  const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0)))
  const found = all.find((w) => w.kCGWindowOwnerPID == id && w.kCGWindowLayer == 0)
  if (!found) return 'no window'
  const { X, Y, Width, Height } = found.kCGWindowBounds
  const send = (type, x, y) => {
    const event = $.CGEventCreateMouseEvent($(), type, { x, y }, 0)
    if (type != 5) $.CGEventSetIntegerValueField(event, 1, 1)
    $.CGEventPost(0, event)
    delay(0.05)
  }
  for (let i = 0; i < steps.length; i += 3) {
    const [x, y] = [+steps[i + 1], +steps[i + 2]]
    const [fromX, fromY] = steps[i] == 'click' ? [X + x, Y + Height - height + y] : [X + Width - 2, Y + Height - 2]
    send(5, fromX, fromY)
    send(1, fromX, fromY)
    if (steps[i] == 'corner') for (let k = 1; k <= 10; k++) send(6, fromX + (x * k) / 10, fromY + (y * k) / 10)
    send(2, steps[i] == 'click' ? fromX : fromX + x, steps[i] == 'click' ? fromY : fromY + y)
  }
  return 'done'
}
