# Lightbox

A tiny web app that turns a phone or tablet into a tracing lightbox. Lay paper on the screen, trace the image at real-world scale, and slide the screen under the paper tile by tile to trace drawings bigger than the screen.

**Open it:** https://propaint.github.io/lightbox/

## Phones and tablets

The same app works on both, and it is calibrated to the exact screen it runs on, so sizes in cm are true on every device.

- **Tablet:** each tile covers a much bigger area, so an A3 drawing takes a few tiles instead of a dozen. The setup screen puts the preview and the settings side by side.
- **Phone:** fits in a bag, and is enough for small drawings or for tracing bigger ones tile by tile.

Calibrate once on each device: the calibration is stored in that device's browser.

It's plain HTML, CSS and JS: no build step, no dependencies. Images never leave the device.

## Use

1. **Calibrate** once: hold a bank card on the screen and adjust the slider until the box matches the card.
2. **Pick an image**: choose a file, enter a URL, or *Share → Lightbox* from the gallery or Chrome (works once installed). Press **Crop** to keep only part of it (free, 1:1, 3:4 or 4:3).
3. **Size it**: type a width or height in cm, pinch the preview, or press *Fit to A3* (or another paper size). The preview shows the sheet, its margin, and the tile grid.
   Choose whether the drawing sits **Centered** on the sheet or in the **Top-left** corner (at the margin). Top-left needs fewer tiles when the drawing is much smaller than the sheet.
4. **Moving the screen**: choose **Tiles** (step between overlapping tiles, lining up red crosshairs) or **Free pan** (drag the image to any position yourself, lining it up with what you've already traced or with the paper edges). In free pan, tap the preview to choose where to start. **Lock zoom** stops a pinch from changing the size while you trace; with it off, pinching resizes around your fingers.
5. **Look**: *Original*, *Outline* (edge detection, with detail and line-weight sliders) or *B&W* (threshold). Invert, mirror and a cm grid are optional.
6. **Start tracing**. The screen goes fullscreen, stays awake, and locks so the paper can't trigger touches.
   - **First tile**: put the paper's top-left corner on the bold blue corner mark. Grey on screen means off the paper. On every tile at the paper's edge, the edge shows as a blue line to line the paper up with.
   - **Unlock**: tap 4× quickly, or hold a top corner for 2 s.
   - **Move between tiles**: use the arrows, tap a cell on the map, or press *Done ✓* to go to the next untraced tile. Slide the phone or tablet under the paper until the red crosshairs in the overlap strip line up with the ones you already traced, then press *Lock*.
   - **Free pan**: unlock, drag the image with one finger (the panel fades so you can see), nudge 1 mm with the arrows, or tap the mini map to jump. **Reset view** goes back to the paper's top-left corner.
   - **Resize**: pinch the image while unlocked, if zoom isn't locked.

Your image, settings and tile progress are kept between sessions.

## Files

| File | Contents |
| --- | --- |
| `index.html`, `style.css`, `app.js` | the app |
| `sw.js` | offline cache and Android share target |
| `manifest.webmanifest`, `icons/` | install metadata and icons |

## Deploy

GitHub Pages serves the repo root. Installing the app, keeping the screen awake, and the share target all need HTTPS.

Install it from Chrome on Android (*Add to Home screen*, *Install app*), or from Safari on an iPad (*Share → Add to Home Screen*). The share target works on Android only.
