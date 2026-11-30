// STUDIO SHALOM - which screen the media wall opens on (macOS). Run by start-wall.command:
//   osascript -l JavaScript wall-screen.js <choice>
// Prints "x,y,width,height" (points, top-left origin of the main screen = Chrome's
// --window-position / --window-size). The browser goes full screen on that screen.
//
// <choice> is the second line of wall-hub.txt, without "screen=":
//   auto (or empty)  the largest screen that is not the main one (the one with the menu bar);
//                    the main screen when there is only one. Default.
//   main             always the main screen.
//   x,y              a fixed point on the wanted screen, e.g. 1920,0 (rarely needed).
//   name:X16E        the screen whose name (as in 시스템 설정 → 디스플레이 and the 화면 미러링 menu,
//                    e.g. "X16E HDMI") contains this text, case ignored. For a Mac with more than
//                    one external screen. When no screen has that name, prints "missing" instead of
//                    a box, so the launcher can say the LED is not connected rather than open the
//                    wall on the wrong screen.
// The screen list is read every time the wall browser (re)opens, so plugging the LED in later
// and closing the browser once is enough.

/**
 * @param {{x:number,y:number,width:number,height:number,name?:string}[]} screens Cocoa frames
 *   (bottom-left origin, y up); screens[0] is the main screen.
 * @param {string} choice
 * @returns {{x:number,y:number,width:number,height:number} | null} top-left origin, y down; null
 *   only for `name:` when no screen has that name
 */
function pickScreen(screens, choice) {
  if (!screens || screens.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  var main = screens[0];
  var c = String(choice || "")
    .trim()
    .toLowerCase()
    .replace(/^screen\s*=\s*/, "");
  var toTop = function (s) {
    return { x: s.x, y: main.height - (s.y + s.height), width: s.width, height: s.height };
  };
  var named = /^name\s*:\s*(.+)$/.exec(c);
  if (named) {
    var want = named[1].trim();
    for (var n = 0; n < screens.length; n++) {
      if (
        String(screens[n].name || "")
          .toLowerCase()
          .indexOf(want) !== -1
      )
        return toTop(screens[n]);
    }
    return null;
  }
  var point = /^(-?\d+)\s*,\s*(-?\d+)$/.exec(c);
  if (point) {
    var px = Number(point[1]);
    var py = Number(point[2]);
    for (var i = 0; i < screens.length; i++) {
      var t = toTop(screens[i]);
      if (px >= t.x && px < t.x + t.width && py >= t.y && py < t.y + t.height) return t;
    }
    return toTop(main);
  }
  if (c === "main" || screens.length === 1) return toTop(main);
  var best = screens[1];
  for (var j = 2; j < screens.length; j++) {
    if (screens[j].width * screens[j].height > best.width * best.height) best = screens[j];
  }
  return toTop(best);
}

// JXA entry point (osascript calls run with the command-line arguments).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function run(argv) {
  ObjC.import("AppKit");
  var list = $.NSScreen.screens;
  var screens = [];
  for (var i = 0; i < list.count; i++) {
    var screen = list.objectAtIndex(i);
    var f = screen.frame;
    var name = "";
    try {
      // NSScreen.localizedName: macOS 10.15 and later.
      name = ObjC.unwrap(screen.localizedName) || "";
      // A catch with a binding: older JXA engines reject `catch {}`.
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (e) {
      name = "";
    }
    screens.push({
      x: f.origin.x,
      y: f.origin.y,
      width: f.size.width,
      height: f.size.height,
      name: name,
    });
  }
  var s = pickScreen(screens, argv && argv[0]);
  if (!s) return "missing";
  return [s.x, s.y, s.width, s.height].map(Math.round).join(",");
}

if (typeof module !== "undefined") module.exports = { pickScreen: pickScreen };
