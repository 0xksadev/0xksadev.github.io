# 0xksadev.github.io

Personal portfolio site for **Kevin Sahala** — Security Engineer, Jakarta.

Static HTML, CSS and JavaScript with no build step and no trackers. Fonts (Chakra Petch, IBM Plex Sans/Mono) load from Google Fonts. Served by GitHub Pages from the `main` branch.

## Structure

```text
.
├── index.html          # blog-first page: profile sidebar, Medium write-ups, tools, about
├── assets/
│   ├── styles.css      # dark/light theme tokens, responsive layout
│   ├── app.js          # theme toggle, mobile nav, write-up search + tag filter, scroll spy
│   └── favicon.svg
├── robots.txt
├── sitemap.xml
└── README.md
```

## Updating content

- **Write-ups**: each Medium post is an `<li class="post" data-tags="...">` in `#post-list`. Add a new one at the top, and add a `.tag-btn` for any new tag (update the counts).
- **Projects**: edit the `.repo-grid` in `#projects`.
- **Social links**: LinkedIn, X, GitHub and Medium are plain links in the sidebar, the about list and the footer.
- **Theme**: dark by default, toggle stored in `localStorage`; all colors are CSS custom properties in `assets/styles.css`.

## Local preview

```bash
python3 -m http.server 8000
# open http://127.0.0.1:8000
```

## Deploy

Push to `main` — GitHub Pages (legacy build from branch root) publishes automatically.
