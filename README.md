# JucoFoods

**Where Food Meets Healthier Cravings.**

A single-file, vertically scrolling product showcase driven by a 120-frame unblended `1920×1080` WebP sequence on a full-viewport `<canvas>` — no build step required.

## Highlights

- **Scroll-scrubbed playback:** Scrolling down advances frame-by-frame; scrolling up reverses cleanly via `requestAnimationFrame` with delta-time-normalized lerp smoothing (zero autoplay/looping).
- **Pure white corner-to-fullscreen transition:** Opens on crisp `#FFFFFF` with the character and crimson fridge anchored in the bottom-right corner, smoothly expanding into the bright interior showcase as you scroll.
- **Interactive `Buy` pop-ups:** All 4 chilled products (**Citrus Press**, **Ruby Berry Jam**, **Matcha Oat**, and **Classic Almond**) spring into view after zoom-in and add directly to the reservation modal bundle.
- **Responsive & accessible:** Tailored desktop (`1440×900`) and mobile portrait (`390×844`) framing with full `prefers-reduced-motion` support and progressive multi-wave frame preloading.

## Run Locally

Open `index.html` directly in a browser, or serve the folder locally:

```bash
npx serve .
```
