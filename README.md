# 0xksadev.github.io

Source for my personal site. Plain HTML/CSS/JS, no build step, deployed with GitHub Pages from `main`.

## Run locally

```bash
python3 -m http.server 8000
```

Then open http://127.0.0.1:8000.

## Notes

- Projects are in the `#projects` section of `index.html`.
- Theme toggle and nav logic live in `assets/app.js`, colors are CSS variables in `assets/styles.css`.
- The X/Twitter link stays hidden until `SITE_CONFIG.twitter` in `assets/app.js` is set.
