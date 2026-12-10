# Lightbox

A tiny web app that turns a phone into a tracing lightbox. Lay paper on the screen, trace the image at real-world scale, and slide the phone under the paper tile by tile to trace drawings bigger than the phone.

It's plain HTML, CSS and JS: no build step, no dependencies. Images never leave the device.

## Use

1. **Calibrate** once: hold a bank card on the screen and adjust the slider until the box matches the card.
2. **Pick an image**: choose a file, enter a URL, or *Share → Lightbox* from the gallery or Chrome (works once installed). Press **Crop** to keep only part of it (free, 1:1, 3:4 or 4:3).
3. **Size it**: type a width or height in cm, pinch the preview, or press *Fit to A3* (or another paper size). The preview shows the sheet, its margin, and the tile grid.
   Choose whether the drawing sits **Centered** on the sheet or in the **Top-left** corner (at the margin). Top-left needs fewer tiles when the drawing is much smaller than the sheet.
4. **Look**: *Original*, *Outline* (edge detection, with detail and line-weight sliders) or *B&W* (threshold). Invert, mirror and a cm grid are optional.
5. **Start tracing**. The screen goes fullscreen, stays awake, and locks so the paper can't trigger touches.
   - **First tile**: put the paper's top-left corner on the bold blue corner mark. Grey on screen means off the paper. On every tile at the paper's edge, the edge shows as a blue line to line the paper up with.
   - **Unlock**: tap 4× quickly, or hold a top corner for 2 s.
   - **Move between tiles**: use the arrows, tap a cell on the map, or press *Done ✓* to go to the next untraced tile. Slide the phone under the paper until the red crosshairs in the overlap strip line up with the ones you already traced, then press *Lock*.
   - **Resize**: pinch the image while unlocked.

Your image, settings and tile progress are kept between sessions.

## Files

| File | Contents |
| --- | --- |
| `index.html`, `style.css`, `app.js` | the app |
| `sw.js` | offline cache and Android share target |
| `manifest.webmanifest`, `icons/` | install metadata and icons |

## Deploy

GitHub Pages serves the repo root. Installing the app, keeping the screen awake, and the share target all need HTTPS.
