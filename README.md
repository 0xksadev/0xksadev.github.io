# 0xksadev.github.io

Personal portfolio site for **Kevin Sahala** - Security Engineer, Jakarta.

Static HTML, CSS and JavaScript with no build step, no trackers and no external fonts. Served by GitHub Pages from the `main` branch.

## Structure

```text
.
├── index.html          # single-page portfolio (about, focus, projects, process, contact)
├── assets/
│   ├── styles.css      # dark/light theme tokens, responsive layout
│   ├── app.js          # theme toggle, mobile nav, scroll reveal, social link config
│   └── favicon.svg
├── robots.txt
├── sitemap.xml
└── README.md
```

## Updating content

- **Projects**: edit the `#projects` section in `index.html` (four featured cards + "Earlier work" links).
- **Social links**:
  - GitHub and LinkedIn are linked directly in `index.html`.
  - X/Twitter is hidden while `SITE_CONFIG.twitter` in `assets/app.js` is empty. Set it to a full profile URL (e.g. `https://x.com/yourhandle`) and all `[data-social="twitter"]` links appear automatically.
- **Theme**: dark by default, toggle stored in `localStorage`; all colors are CSS custom properties in `assets/styles.css`.

## Local preview

```bash
python3 -m http.server 8000
# open http://127.0.0.1:8000
```

## Deploy

Push to `main` - GitHub Pages (legacy build from branch root) publishes automatically.
