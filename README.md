# 0xksadev.github.io

Personal site for **Kevin Sahala** (0xksadev), security engineer in Jakarta: bug bounty write-ups and security tooling.

Built with [Jekyll](https://jekyllrb.com/) and the [Minimal Mistakes](https://mademistakes.com/work/jekyll-themes/minimal-mistakes/) theme (loaded with `remote_theme`, pinned to 4.28.1). GitHub Pages builds it from the `main` branch, so there is no workflow to maintain.

## Structure

```text
.
├── _config.yml               # site settings, sidebar profile, social links, plugins
├── _data/navigation.yml      # top navigation
├── _posts/                   # one post per write-up (summary + link to Medium)
├── _pages/                   # about, projects, posts/categories/tags archives, 404
├── _includes/head/custom.html# favicon + Google Fonts
├── assets/css/main.scss      # skin overrides (neon green on graphite)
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
link: https://0xksadev.medium.com/...   # list title links straight to Medium
categories: [bug-bounty]
tags: [idor, api-security]
---
```

Then a short summary and a `[Read the full write-up on Medium](...){: .btn .btn--primary}` button.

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
