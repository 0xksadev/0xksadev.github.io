# 0xksadev.github.io

Personal site for **Kevin Sahala** (0xksadev), security engineer in Jakarta: bug bounty write-ups and security tooling.

Built with [Jekyll](https://jekyllrb.com/) and the [Minimal Mistakes](https://mademistakes.com/work/jekyll-themes/minimal-mistakes/) theme (loaded with `remote_theme`, pinned to 4.28.1). GitHub Pages builds it from the `main` branch, so there is no workflow to maintain.

## Structure

```text
.
├── _config.yml               # site settings, sidebar profile, social links, plugins
├── _data/navigation.yml      # top navigation
├── _posts/                   # full write-ups, served at /blog/<slug>/ (migrated from Medium)
├── _pages/                   # about, posts/categories/tags archives, 404
├── _includes/                # head/custom.html (fonts), author-profile + footer overrides (icon-only links)
├── assets/css/main.scss      # skin overrides (neon green on graphite)
├── assets/images/posts/      # post images, one folder per post
├── assets/favicon.svg
├── index.html                # home: paginated recent posts
└── robots.txt
```

## Adding a write-up

Create `_posts/YYYY-MM-DD-slug.md`:

```yaml
---
title: "Post title"
excerpt: "One or two sentences shown in the post list."
categories: [bug-bounty]
tags: [idor, api-security]
---
```

Then the article in Markdown. Wrap the body in `{% raw %}` / `{% endraw %}` so payloads or JSON containing `{{` are not treated as Liquid, and put images in a folder under `assets/images/posts/`.

## Local preview

```bash
gem install bundler jekyll
cat > Gemfile <<'EOF'
source "https://rubygems.org"
gem "github-pages", group: :jekyll_plugins
gem "jekyll-include-cache", group: :jekyll_plugins
EOF
bundle install && bundle exec jekyll serve
# open http://127.0.0.1:4000
```

`Gemfile` is excluded from the site build, so keeping it locally is harmless.
