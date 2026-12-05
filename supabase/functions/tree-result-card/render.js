// SVG text to a JPEG small enough for every app's link preview (1200x630, kept at 240 KB or less).
// resvg draws the SVG (it reads no CSS fonts, so the game's card font is handed over directly);
// jpeg-js packs the pixels. Both are plain JavaScript/WebAssembly, so this runs on the server and in tests.
import { Resvg } from '@resvg/resvg-wasm';
import jpeg from 'jpeg-js';
import { LILITA_B64 } from './art.js';

export const MAX_BYTES = 240000;
let fontBytes = null;
const font = () => (fontBytes ||= Uint8Array.from(atob(LILITA_B64), ch => ch.charCodeAt(0)));

export function renderJpeg(svg, width = 1200) {
  const r = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    background: '#0b1a2e',
    font: { fontBuffers: [font()], loadSystemFonts: false, defaultFontFamily: 'Lilita One' },
  });
  const img = r.render();
  const raw = { data: img.pixels, width: img.width, height: img.height };
  let out = null;
  for (const q of [82, 72, 62, 50]) {
    out = jpeg.encode(raw, q).data;
    if (out.length <= MAX_BYTES) break;
  }
  img.free?.(); r.free?.();
  if (!out || out.length > MAX_BYTES) throw new Error('Picture too big');
  return { bytes: new Uint8Array(out.buffer, out.byteOffset, out.length), width: raw.width, height: raw.height };
}
