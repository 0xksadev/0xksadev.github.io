---
title: "Automating Code Security with Semgrep"
redirect_from:
  - /blog/semgrep-sast-cli-gitlab-github/
excerpt: "How I connected Semgrep to a Go monorepo: scans from the terminal, a GitLab CI job, a GitHub Actions workflow, a custom rule, and a merge request that got blocked by a real SQL injection and unblocked by the fix."
categories:
  - product-security
tags:
  - sast
  - semgrep
  - devsecops
  - gitlab-ci
  - github-actions
  - golang
toc: true
toc_label: "On this page"
header:
  teaser: /assets/images/posts/semgrep-sast/gl-mr-comment.webp
---

{% raw %}
I wanted SAST on my lab project to work the way it would at a real company. Findings should go to one place, a merge request with a new vulnerability should be blocked, and the developer should see a comment on the exact line. Old findings shouldn't break every pipeline on the first day.

The project is a Go monorepo for a fintech app I use for security practice: 21 backend services, a React frontend and a Postman collection for the API. The main repository is on GitLab, and I made a private mirror on GitHub so I could test both.

In this post I go through the setup step by step, then test it with a feature that has a SQL injection in it. The app name and my Semgrep organization name are hidden in the screenshots.

## What I set up

- Semgrep CLI on my laptop
- A Semgrep organization on semgrep.dev (the Semgrep AppSec Platform), where all results go
- A GitLab CI job that runs on merge requests and on `main`
- A GitHub Actions workflow that does the same on the mirror
- Connections from Semgrep to GitLab and GitHub, so it can comment on merge requests and show code in the dashboard

The CI jobs only run `semgrep ci`. They don't decide whether a finding should block a merge. That decision comes from a policy in the Semgrep organization, so if I want to change it later, I change it in one place and every repository follows.

## Part 1: The CLI

### Install and log in

```bash
pipx install semgrep
semgrep --version
```

There are two ways to authenticate:

- `semgrep login` opens a browser and saves a token for your machine.
- A CI token, created in Semgrep under Settings → Tokens with the *Agent (CI)* scope, and passed as `SEMGREP_APP_TOKEN`.

`semgrep login` needs an interactive terminal. If it doesn't work for you, create a CI token in the dashboard and export it instead. You need that token for the pipelines anyway.

I already had a token for a different Semgrep organization on this laptop, so I checked which organization the new token belongs to before uploading anything:

```bash
curl -s -H "Authorization: Bearer $SEMGREP_APP_TOKEN" \
  https://semgrep.dev/api/agent/deployments/current | jq .deployment.slug
```

### Baseline scan

Before adding anything to CI, I wanted to know how many findings the code already had. I used the same public rulesets the repository used before, plus the custom rules in its `.semgrep/` folder:

```bash
semgrep scan --config p/golang --config p/typescript --config p/secrets \
  --config .semgrep/ --json -o baseline.json
```

<figure><img src="/assets/images/posts/semgrep-sast/cli-01-baseline.webp" alt="Terminal output of the baseline scan: 469 rules on 1096 files, 27 findings, followed by a count of findings per rule" loading="lazy"><figcaption>27 findings before any change. Nine of them come from one of the repository's own rules.</figcaption></figure>

So there were 27 existing findings. If the pipeline blocked on those, it would fail on the first run, and people would start looking for ways around it. I kept that in mind when I set up CI later.

I also checked what was actually scanned. The `paths.scanned` list in `baseline.json` covered all 21 services in `backend/internal/`, plus `cmd/`, the migrations, the frontend, the deployment files, the GitHub workflows, and 587 of the 588 Postman files. The last Postman file is bigger than 1 MB, which Semgrep skips by default.

### First upload to the platform

`semgrep scan` only runs locally. `semgrep ci` downloads the rules configured for the organization, runs them, and uploads the results:

```bash
export SEMGREP_APP_TOKEN=...
semgrep ci --code
```

<figure><img src="/assets/images/posts/semgrep-sast/cli-02-ci-upload.webp" alt="Terminal output of semgrep ci: scan environment, organization, rule counts by language and origin, scan summary and the link to the results" loading="lazy"><figcaption><code>semgrep ci</code> runs the organization's rule set (Pro, Community and custom rules) and uploads the results.</figcaption></figure>

The platform rule set is much bigger, about 3,000 rules, so the number of findings goes up to 77. On my very first upload none of them were blocking, because new organizations start with every policy in monitor mode. I took the screenshot above later, after turning on the block policy from Part 2, so it shows 9 blocking findings on `main`. That is exactly why `main` needs the `allow_failure` rule described below.

When you run `semgrep ci` on your laptop, it takes the repository name from the git remote. I moved the GitLab project to a group later (see Part 2), the name changed, and Semgrep showed the same repository twice. I deleted the old project in the dashboard.

## Part 2: GitLab

### Connect GitLab to Semgrep

To comment on merge requests, Semgrep needs access to GitLab. This is in Settings → Source code managers → Add → GitLab, and it asks for a group name and an access token.

I had two problems here:

1. Semgrep connects to a GitLab group, not a personal namespace. My project was under my username, so the connection was saved but the sync failed with "Not found". I created a group and moved the project into it. GitLab redirects the old URL, so I only had to update my git remote.
2. A project access token didn't work, because it can't read the group or namespace (`404` on `/api/v4/namespaces/...`). A personal access token with the `api` scope worked. I created a separate one for Semgrep, with an expiry date.

<figure><img src="/assets/images/posts/semgrep-sast/sg-scm-connected.webp" alt="Semgrep source code managers page with the GitLab group and the GitHub account both connected" loading="lazy"><figcaption>GitLab and GitHub connected. The GitHub part comes later in this post.</figcaption></figure>

### The CI variable

The CI token goes into Settings → CI/CD → Variables as `SEMGREP_APP_TOKEN`. I made it masked but not protected. GitLab only gives protected variables to jobs on protected branches, and merge request pipelines run on feature branches, so a protected token wouldn't reach the job that needs it most.

<figure><img src="/assets/images/posts/semgrep-sast/gl-ci-variable.webp" alt="GitLab CI/CD variables page with SEMGREP_APP_TOKEN marked as masked" loading="lazy"><figcaption>The token, masked.</figcaption></figure>

### The CI job

```yaml
stages:
  - sast

workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH && $CI_OPEN_MERGE_REQUESTS
      when: never
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
    - if: $CI_PIPELINE_SOURCE == "web"

# Findings go to Semgrep AppSec Platform (org policies decide comment/block)
# and to the GitLab security widget through the SAST report.
semgrep:
  stage: sast
  image: semgrep/semgrep:1.182.0
  variables:
    SEMGREP_APP_TOKEN: $SEMGREP_APP_TOKEN
  script:
    - semgrep ci --code --gitlab-sast-output=gl-sast-report.json
  artifacts:
    when: always
    reports:
      sast: gl-sast-report.json
  rules:
    - if: $SEMGREP_APP_TOKEN == null || $SEMGREP_APP_TOKEN == ""
      when: never
    # Full scans on main report the existing backlog to the platform;
    # only merge requests are gated on new findings.
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
      allow_failure: true
    - when: on_success
```

Some notes on this file:

- The image version is pinned. With `latest`, the scanner can change between two runs without anyone noticing.
- The `workflow` rules stop GitLab from running a branch pipeline and a merge request pipeline for the same push.
- `--gitlab-sast-output` writes a report in GitLab's SAST format, so the findings can also appear in GitLab's own security widget.
- `allow_failure` on `main`: my first version didn't have it, and the first pipeline on `main` failed because of 9 old findings that had nothing to do with the change. With this rule, `main` still gets a full scan and all results are uploaded, but old findings don't turn the pipeline red. Merge requests only look at new findings and are still strict.

### What blocks a merge

Under Rules & Policies → Policies there is a policy called *Default – Block PR/MR*. It's disabled by default. When a scan finishes and a finding is Critical or High severity with High confidence, it blocks the merge and leaves a comment. I turned it on and kept the default conditions.

<figure><img src="/assets/images/posts/semgrep-sast/sg-policies.webp" alt="Semgrep policies page showing Default - Block PR/MR enabled" loading="lazy"><figcaption>One policy for the whole organization.</figcaption></figure>

I think High confidence is the right bar for blocking. Lower-confidence rules are useful for review, but if they block merges, people stop trusting the check.

## Part 3: Testing with a real bug

### The feature

I added a small feature: users can search their transaction history by the note they wrote on a transfer, for example `?q=rent`. The HTTP handler passes `q` to the wallet service, the service passes it to the ledger, and the Postgres code builds the query like this:

```go
func (s *Store) History(ctx context.Context, walletID uuid.UUID, q app.HistoryQuery) ([]domain.Entry, error) {
	sql := `SELECT id, ref_id, ref_type, direction, amount, balance_after, created_at FROM ledger_entries
		WHERE wallet_id = $1 AND ($2 = '' OR created_at >= $2::date) AND ($3 = '' OR created_at < $3::date + 1)`
	if q.Search != "" {
		sql += ` AND ref_id IN (SELECT id FROM transfers WHERE note ILIKE '%` + q.Search + `%')`
	}
	sql += ` ORDER BY ` + q.OrderBy + ` LIMIT $4`
	rows, err := s.pool.Query(ctx, sql, walletID, q.From, q.To, q.Limit)
```

The search text goes straight into the SQL string, so this is a SQL injection.

### Scanning the branch locally

`--baseline-commit` tells Semgrep to scan both the branch and `main`, and only report findings that are new on the branch:

```bash
semgrep scan --config p/golang --config .semgrep/ \
  --baseline-commit main backend/internal/wallet
```

<figure><img src="/assets/images/posts/semgrep-sast/cli-03-diff-scan.webp" alt="Terminal output of the diff-aware scan with 2 findings from the sql-concat rule on lines 146 and 148 of store.go" loading="lazy"><figcaption>Two findings, both from the repository's own <code>sql-concat</code> rule.</figcaption></figure>

Line 146 is the bug. Line 148 (`ORDER BY`) was already in the old code. I only moved it into a `+=`, but for a diff-based scan that counts as a new line.

### Why the platform rules missed it

The public `p/golang` rules didn't report anything, so I also checked the platform rule set, which includes Semgrep Pro's cross-file analysis. In the dry run below, the only finding comes from my own rule. None of the Pro or Community rules found the bug.

<figure><img src="/assets/images/posts/semgrep-sast/cli-04-ci-dry.webp" alt="Terminal output of semgrep ci --dry-run on the branch: rules by origin and the findings, all from the custom sql-concat rule" loading="lazy"><figcaption>A dry run on the branch. The findings come only from the custom rule.</figcaption></figure>

The reason is the code structure. The search text travels from the handler to the database through a Go interface (`app.Ledger`), and the analysis loses track of it at the interface call. This is hard for static analysis in general, and a lot of Go code is written this way. It's also why the repository had its own rules in the first place.

### Adding the custom rule to the organization

`semgrep ci` only runs rules that are in the organization's policy. It doesn't read the `.semgrep/` folder in the repository. So I published the rule to the organization, after adding metadata, because the block policy filters on severity and confidence:

```yaml
rules:
  - id: <app>-sql-concat
    languages: [go]
    severity: ERROR
    message: SQL built with string concatenation of request data. Pass the value as a bind parameter ($N) instead.
    metadata:
      category: security
      subcategory: [vuln]
      cwe: ["CWE-89: Improper Neutralization of Special Elements used in an SQL Command ('SQL Injection')"]
      owasp: ["A03:2021 - Injection"]
      confidence: HIGH
      likelihood: HIGH
      impact: HIGH
      technology: [go, pgx]
    patterns:
      - pattern-either:
          - pattern: $DB.Query($CTX, "..." + $X + ...)
          - pattern: $DB.Exec($CTX, "..." + $X + ...)
          - pattern: $SQL += "..." + $X + ...
      - pattern-not: $DB.Query($CTX, "..." + $CONST + ..., ...)
```

```bash
semgrep --validate --config sql-concat.yml
semgrep publish --visibility org_private sql-concat.yml
```

<figure><img src="/assets/images/posts/semgrep-sast/cli-05-publish.webp" alt="Terminal output: the rule file is valid and is published as a private rule for the organization" loading="lazy"><figcaption>The rule is published as private to the organization.</figcaption></figure>

Publishing isn't enough on its own. I also had to open the rule in the Semgrep editor and choose Save → Enable, which adds it to the organization's detection policy. After that, `semgrep ci` loaded one more rule.

<figure><img src="/assets/images/posts/semgrep-sast/sg-custom-rule.webp" alt="Semgrep rule editor with the custom sql-concat rule marked as Enabled" loading="lazy"><figcaption>The rule in the Semgrep editor, enabled.</figcaption></figure>

The dry run still says 0 blocking. That's normal: the block decision is made on the server after a real scan is uploaded, and a dry run doesn't upload anything. To see whether something blocks, you have to run a real pipeline.

### The merge request

I pushed the branch and opened a merge request. The pipeline ran `semgrep ci`, compared the branch with `main`, and failed:

<figure><img src="/assets/images/posts/semgrep-sast/gl-mr-job-log.webp" alt="GitLab job log: 2 findings, 2 blocking, the sql-concat rule fired, exit code 1" loading="lazy"><figcaption>Two blocking findings, so the job fails with exit code 1.</figcaption></figure>

Semgrep also left a comment on the line:

<figure><img src="/assets/images/posts/semgrep-sast/gl-mr-comment.webp" alt="GitLab merge request thread on line 146 of store.go with the Semgrep finding and a link to the platform" loading="lazy"><figcaption>The comment on line 146, with a link to the finding.</figcaption></figure>

The comment shows my name because Semgrep posts it with the token I gave it. In a team, it's better to create a separate bot user for this token.

### The fix

The fix is to pass the search text as a query parameter and build the `LIKE` pattern in SQL:

```diff
 	sql := `SELECT id, ref_id, ref_type, direction, amount, balance_after, created_at FROM ledger_entries
 		WHERE wallet_id = $1 AND ($2 = '' OR created_at >= $2::date) AND ($3 = '' OR created_at < $3::date + 1)
+		AND ($5 = '' OR ref_id IN (SELECT id FROM transfers WHERE note ILIKE '%' || $5 || '%'))
 		ORDER BY ` + q.OrderBy + ` LIMIT $4`
-	rows, err := s.pool.Query(ctx, sql, walletID, q.From, q.To, q.Limit)
+	rows, err := s.pool.Query(ctx, sql, walletID, q.From, q.To, q.Limit, q.Search)
```

I ran the same local scan again first:

<figure><img src="/assets/images/posts/semgrep-sast/cli-06-diff-fixed.webp" alt="Terminal output of the diff-aware scan after the fix: 0 findings" loading="lazy"><figcaption>No findings after the fix.</figcaption></figure>

Then I pushed the fix. The merge request pipeline passed:

<figure><img src="/assets/images/posts/semgrep-sast/gl-mr-job-pass.webp" alt="GitLab job log: 2984 rules including 1 custom rule, 0 findings, job succeeded" loading="lazy"><figcaption>0 findings, the job passes.</figcaption></figure>

Semgrep resolved its two comments on its own once the lines changed. This is the pipeline list for the whole test:

<figure><img src="/assets/images/posts/semgrep-sast/gl-pipelines.webp" alt="GitLab pipeline list with four pipelines: main failed, merge request failed, main warning, merge request passed" loading="lazy"><figcaption>From the bottom: #1 <code>main</code> failed on old findings, #2 the merge request failed on the new bug, #3 <code>main</code> with <code>allow_failure</code> (warning instead of failure), #4 the merge request passed after the fix.</figcaption></figure>

## Part 4: GitHub

### The workflow

I pushed the repository to a private GitHub repository and added this workflow:

```yaml
name: semgrep

on:
  pull_request:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  semgrep:
    runs-on: ubuntu-24.04
    container: semgrep/semgrep:1.182.0
    if: github.actor != 'dependabot[bot]'
    # Full scans on main report the existing backlog; pull requests are gated.
    continue-on-error: ${{ github.event_name != 'pull_request' }}
    env:
      SEMGREP_APP_TOKEN: ${{ secrets.SEMGREP_APP_TOKEN }}
    steps:
      - uses: actions/checkout@v4
      - run: semgrep ci --code
```

```bash
gh secret set SEMGREP_APP_TOKEN -R <owner>/<repo> < semgrep-ci.token
```

`continue-on-error` does the same job as `allow_failure` in GitLab. The workflow only needs read access to the repository. Semgrep comments through its own GitHub App, so the workflow token doesn't need write permissions.

To connect GitHub, go to Settings → Source code managers → Add → GitHub in Semgrep. This installs the Semgrep GitHub App. When GitHub asks which repositories it can access, pick only the one you need.

### The pull request

I pushed the same branch and opened a pull request. The result was the same as on GitLab:

<figure><img src="/assets/images/posts/semgrep-sast/gh-actions-fail.webp" alt="GitHub Actions log: 2 findings, 2 blocking, exit code 1" loading="lazy"><figcaption>The GitHub Actions job fails with the same two findings.</figcaption></figure>

On GitHub the comments come from the `semgrep-app[bot]` account:

<figure><img src="/assets/images/posts/semgrep-sast/gh-pr-files-comment.webp" alt="GitHub pull request files view with a semgrep-app bot comment on store.go" loading="lazy"><figcaption>The bot's comment on the changed line.</figcaption></figure>

After I pushed the fix, the bot crossed out its comment, added "Fixed in commit c1f9c97", and the check passed:

<figure><img src="/assets/images/posts/semgrep-sast/gh-pr-pass.webp" alt="GitHub pull request with the bot comment crossed out and all checks passed" loading="lazy"><figcaption>The comment is marked as fixed and the check passes.</figcaption></figure>

### Showing code in the dashboard

When I opened a GitHub finding in the Semgrep dashboard, the code panel showed "File unavailable". Semgrep doesn't store source code. It loads the file from GitHub or GitLab when you open the page. The standard Semgrep GitHub App can comment on pull requests, but it can't read the repository's files.

To fix it, I installed the private app from the GitHub connection in Semgrep (the Install button). Semgrep creates a GitHub App for your account. I chose the option that needs read access to code, not the one with write access.

<figure><img src="/assets/images/posts/semgrep-sast/sg-private-app.webp" alt="Semgrep Add GitHub App page with the read access option selected" loading="lazy"><figcaption>Read access to code is enough to show code in findings.</figcaption></figure>

After installing, check which repositories the app can access. Mine was set to all repositories, and my new repository didn't appear in the picker yet, probably because GitHub hadn't indexed it. I changed it to that one repository later. GitLab findings didn't have this problem, because the `api` token can already read files.

With code access, the finding page shows the whole path from input to output:

<figure><img src="/assets/images/posts/semgrep-sast/sg-finding-github-code.webp" alt="Semgrep finding detail for an XSS rule: input from r.URL on line 22 reaches w.Write on line 26" loading="lazy"><figcaption>An older finding: <code>r.URL</code> on line 22 reaches <code>w.Write</code> on line 26.</figcaption></figure>

## Part 5: The dashboard

Both repositories report to the same organization:

<figure><img src="/assets/images/posts/semgrep-sast/sg-projects.webp" alt="Semgrep projects page with the GitHub mirror and the GitLab repository" loading="lazy"><figcaption>The GitHub mirror and the GitLab repository, with the same open findings.</figcaption></figure>

The SQL injection from the merge request is marked as fixed, with links to the merge request and the commit that introduced it:

<figure><img src="/assets/images/posts/semgrep-sast/sg-finding-custom-rule.webp" alt="Semgrep finding for the custom sql-concat rule: status FIXED, High severity, High confidence, CWE-89, linked to the merge request and commit" loading="lazy"><figcaption>Status FIXED, linked to merge request !1 and commit 27bb705.</figcaption></figure>

<figure><img src="/assets/images/posts/semgrep-sast/sg-dashboard.webp" alt="Semgrep dashboard: 2 projects, all scans successful, 18 priority findings" loading="lazy"><figcaption>The overview page. 18 priority findings are left to review.</figcaption></figure>

## Problems I ran into

| Problem | What fixed it |
|---|---|
| `semgrep login` fails without an interactive terminal | Create an *Agent (CI)* token in the dashboard and export it |
| GitLab connection saved, but sync says "Not found" | Move the project from a personal namespace into a GitLab group |
| Project access token gets `404` on the namespace | Use a personal access token with the `api` scope |
| Merge request job has no token | Make the CI variable masked, not protected |
| First pipeline on `main` fails on old findings | `allow_failure` (GitLab) or `continue-on-error` (GitHub) on `main` only |
| Custom rule in `.semgrep/` isn't used by `semgrep ci` | Publish it to the organization and enable it in the editor |
| Dry run shows 0 blocking | Normal. Blocking is decided on the server after a real upload |
| "File unavailable" for GitHub findings | Install the private GitHub App with read access to code |
| Same repository shows up twice | Repository name changed after the move. Delete the old project |

## Summary

This took an afternoon, and most of that time went into the problems in the table above. The setup that works for me:

- Run a local baseline first, so you know how many findings you already have and what gets scanned.
- Block on merge requests only, and only for new High severity, High confidence findings. Let `main` do full scans without failing.
- Keep the CI job simple and put the blocking rules in the Semgrep organization.
- Write custom rules for your own code. Here, the built-in rules couldn't follow the data through an interface, and a short rule written for this codebase caught the bug.
- Give each token and app only the access it needs, and set expiry dates.

## References

- Semgrep docs, [Add Semgrep to CI](https://semgrep.dev/docs/deployment/add-semgrep-to-ci)
- Semgrep docs, [Connect a source code manager](https://semgrep.dev/docs/deployment/connect-scm)
- Semgrep docs, [Policies](https://semgrep.dev/docs/semgrep-code/policies)
- Semgrep docs, [Writing rules](https://semgrep.dev/docs/writing-rules/overview)
- GitLab docs, [SAST report artifacts](https://docs.gitlab.com/ci/yaml/artifacts_reports/#artifactsreportssast)
- OWASP, [SQL Injection Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html)
{% endraw %}
