---
title: "Semgrep SAST from the CLI to the Merge Request: GitLab, GitHub and the AppSec Platform"
excerpt: "A step-by-step setup of Semgrep on a Go fintech monorepo: local CLI scans, the Semgrep AppSec Platform, a GitLab CI job and a GitHub Actions workflow, a custom rule that blocks merges, and the fix that turns the pipeline green. Every step has a screenshot, and every gotcha I hit is written down."
categories:
  - product-security
tags:
  - sast
  - semgrep
  - devsecops
  - gitlab-ci
  - github-actions
  - secure-code-review
  - golang
toc: true
toc_label: "On this page"
header:
  teaser: /assets/images/posts/semgrep-sast/gl-mr-comment.webp
---

{% raw %}
Most Semgrep tutorials stop at `semgrep scan --config auto`. That's the easy 10%. The useful part is everything around it: findings that land in one place, a merge request that gets blocked for the right reason, a comment on the exact line, and a backlog that doesn't fail every pipeline on day one.

This post walks through that whole setup on a Go fintech monorepo I use as a lab: 21 backend services, a React web app and a Postman API collection. I wired up three places that all report to the same Semgrep organization:

- the **CLI** on my laptop,
- **GitLab CI** on the main repository,
- **GitHub Actions** on a private mirror.

Then I pushed a realistic feature with a SQL injection in it and watched each layer react. App and organization names are redacted in the screenshots and snippets.

## The shape of the setup

```
 laptop                      GitLab (group)                 GitHub (mirror)
 ------                      --------------                 ---------------
 semgrep scan  (local)       .gitlab-ci.yml                 .github/workflows/semgrep.yml
 semgrep ci    (upload)  ->  semgrep ci  on MR + main   ->  semgrep ci  on PR + main
        \                          |                              |
         \                         v                              v
          +-------------->  Semgrep AppSec Platform  <-----------+
                            - detection policy (rules, incl. custom)
                            - block policy (High sev + High confidence)
                            - SCM connections -> MR/PR comments, code view
```

The important idea: **the CI job doesn't decide what blocks a merge. The platform does.** `semgrep ci` pulls the org's rules, runs them, uploads results, and the server answers "block" or "don't". Change the policy in the dashboard and every pipeline follows, without touching a YAML file.

## Step 1: CLI and tokens

Install the CLI and check the version:

```bash
pipx install semgrep
semgrep --version          # 1.182.0
```

Two kinds of credentials matter:

| Token | Where it comes from | Used by |
|---|---|---|
| CLI token | `semgrep login` (browser flow) | your laptop |
| **Agent (CI)** token | Settings → Tokens → Create new token → scope *Agent (CI)* | `semgrep ci` in pipelines, and the CLI if you like |

Gotcha: `semgrep login` refuses to run without a TTY ("semgrep login is an interactive command"). If you script it, or if the activation page never reaches the CLI, create an Agent (CI) token in the dashboard and export it as `SEMGREP_APP_TOKEN`. A quick sanity check that the token points at the right org:

```bash
curl -s -H "Authorization: Bearer $SEMGREP_APP_TOKEN" \
  https://semgrep.dev/api/agent/deployments/current | jq .deployment.slug
```

I already had an older login for a different org on this machine. `semgrep ci` uploads to whichever org the token belongs to, so checking this first saved me from sending findings to the wrong place.

## Step 2: A local baseline

Before wiring any CI, I ran the same public rulesets the repo's old GitHub workflow used, plus the repo's own rules in `.semgrep/`:

```bash
semgrep scan --config p/golang --config p/typescript --config p/secrets \
  --config .semgrep/ --json -o baseline.json
```

<figure><img src="/assets/images/posts/semgrep-sast/cli-01-baseline.webp" alt="Terminal: 469 rules on 1107 files, 27 findings, grouped by rule: fail-open, XSS taint, weak RSA key, math/rand, and others" loading="lazy"><figcaption>Baseline: 27 findings. Nine come from a custom "fail-open" rule the repo already had.</figcaption></figure>

This is the number to keep in mind: a mature-ish codebase already has findings. Whatever gate you add must not fail on these on day one, or people will turn it off.

I also checked coverage, because "we run SAST" means little if half the tree is skipped. From `baseline.json`, `paths.scanned` covered all 21 services under `backend/internal/*`, `cmd/`, `migrations/`, the web app, `deploy/`, `.github/`, and 587 of 588 Postman collection files (one is over Semgrep's 1 MB default and gets skipped). `api/samples/` only holds PNGs, so nothing to parse there.

## Step 3: First upload with `semgrep ci`

`semgrep scan` is local. `semgrep ci` is the one that talks to the platform: it fetches the org's rule set (Pro + Community, about 3,000 rules here), scans, and uploads.

```bash
export SEMGREP_APP_TOKEN=...   # Agent (CI) token
semgrep ci --code
```

<figure><img src="/assets/images/posts/semgrep-sast/cli-02-ci-upload.webp" alt="Terminal: semgrep ci scanning 1079 files with 2983 code rules, 76 findings, 0 blocking, results uploaded" loading="lazy"><figcaption>76 findings with the platform rules, 0 blocking, because every policy starts in monitor mode.</figcaption></figure>

Outside CI, `semgrep ci` works out the repo name from `git remote`. Note that for later: I moved the GitLab project to a group in step 4, the repo name changed, and the dashboard showed two projects with the same 76 findings. I deleted the old one (Projects → select → Delete).

## Step 4: Connect GitLab to Semgrep

For merge request comments, Semgrep needs its own access to GitLab: **Settings → Source code managers → Add → GitLab**.

Two gotchas cost me time here:

1. **It wants a GitLab *group*, not a personal namespace.** My repo lived under my user namespace. The connection saved, then failed to sync with "Not found. Please verify the organization name". The fix was to create a group and transfer the project into it. GitLab redirects the old URL, so I only had to update `git remote`.
2. **A project access token can't see the namespace.** The first token I tried was a project-scoped bot token, and it got `404` on `/api/v4/namespaces/<name>`. A dedicated personal access token with the `api` scope (named after its purpose, with an expiry date) worked.

<figure><img src="/assets/images/posts/semgrep-sast/sg-scm-connected.webp" alt="Semgrep source code managers page: GitLab group connected, GitHub account connected" loading="lazy"><figcaption>Both source code managers connected (the GitHub one comes in step 9).</figcaption></figure>

## Step 5: The GitLab CI job

The token goes into **Settings → CI/CD → Variables** as `SEMGREP_APP_TOKEN`, **masked but not protected**. A protected variable is only exposed on protected branches, and merge request pipelines run on feature branches, so a protected token would leave the MR job without credentials.

<figure><img src="/assets/images/posts/semgrep-sast/gl-ci-variable.webp" alt="GitLab CI/CD variables: SEMGREP_APP_TOKEN, masked" loading="lazy"><figcaption>Masked, available to MR pipelines.</figcaption></figure>

The job itself is short:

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

A few choices worth explaining:

- **Pinned image tag.** `semgrep/semgrep:latest` changes under you. Pin it and bump it on purpose.
- **The workflow rules** avoid duplicate branch and MR pipelines for the same push.
- **`--gitlab-sast-output`** writes a GitLab SAST report as an artifact, so findings also show up in GitLab's security widget on tiers that have it. One scan, two consumers.
- **`allow_failure` on main.** My first version didn't have it. The first pipeline on `main` failed with 9 blocking findings, all from the existing backlog, none from the change being pushed. That's the day-one trap from step 2. On `main` the job still runs a full scan and uploads everything, it just doesn't turn the pipeline red. Merge requests are diff-aware and stay strict.

## Step 6: Decide what blocks

In **Rules & Policies → Policies**, new orgs come with a disabled policy called *Default – Block PR/MR*: when a scan finishes, if a finding is **Critical or High severity** and **High confidence**, block the merge and comment on the PR/MR. I enabled it and left the conditions as they were.

<figure><img src="/assets/images/posts/semgrep-sast/sg-policies.webp" alt="Semgrep policies: Default - Block PR/MR enabled with conditions Critical or High, High confidence; action Block merge and comment on PR/MR" loading="lazy"><figcaption>One policy decides blocking for every repo in the org.</figcaption></figure>

Requiring high confidence is deliberate. Blocking on low-confidence audit rules is how a SAST gate ends up with a bypass label and no one reading it.

## Step 7: A feature with a bug in it

The feature: let users search their transaction history by the note they typed on a transfer (`?q=kos`). The handler passes `q` into a `HistoryQuery`, the wallet service passes it to the ledger, and the Postgres adapter builds the query:

```go
func (s *Store) History(ctx context.Context, walletID uuid.UUID, q app.HistoryQuery) ([]domain.Entry, error) {
	sql := `SELECT id, ref_id, ref_type, direction, amount, balance_after, created_at FROM ledger_entries
		WHERE wallet_id = $1 AND ($2 = '' OR created_at >= $2::date) AND ($3 = '' OR created_at < $3::date + 1)`
	if q.Search != "" {
		sql += ` AND ref_id IN (SELECT id FROM transfers WHERE note ILIKE '%` + q.Search + `%')`
	}
	sql += ` ORDER BY ` + q.OrderBy + ` LIMIT $4`
	rows, err := s.pool.Query(ctx, sql, walletID, q.From, q.To, q.Limit)
	...
```

A classic string-built `ILIKE`. Before pushing, I ran a diff-aware scan on the branch. `--baseline-commit` makes Semgrep scan both versions and report only what the branch introduced:

```bash
semgrep scan --config p/golang --config .semgrep/ \
  --baseline-commit main backend/internal/wallet
```

<figure><img src="/assets/images/posts/semgrep-sast/cli-03-diff-scan.webp" alt="Terminal: diff-aware scan reports 2 blocking findings from the repo's sql-concat rule at store.go lines 146 and 148" loading="lazy"><figcaption>The repo's own <code>sql-concat</code> rule catches it. The public <code>p/golang</code> rules don't.</figcaption></figure>

Line 148 (`ORDER BY`) also shows up. It isn't new logic, I only moved it from the initial assignment into a `+=`, but from a diff's point of view it's a new line matching the pattern. Diff-aware scanning works on lines, not intent.

The more interesting question: do the ~3,000 platform rules (including Pro's cross-file taint analysis) catch it?

<figure><img src="/assets/images/posts/semgrep-sast/cli-04-ci-dry.webp" alt="Terminal: semgrep ci --dry-run on the branch, 2983 rules, 0 findings" loading="lazy"><figcaption><code>semgrep ci --dry-run</code>: 2,983 rules, 0 findings.</figcaption></figure>

No. The request value reaches the SQL through a Go interface (`app.Ledger`), and the taint trace stops at the interface call. That's not a Semgrep bug. Dynamic dispatch is hard for any static tool, and hexagonal Go codebases are full of it. It's the reason the repo carried its own rules in the first place.

## Step 8: Put the custom rule where CI can see it

`semgrep ci` only runs rules that live in the org's detection policy. Local `.semgrep/` files aren't included. So the repo rule has to be published to the org. I added metadata first, since the block policy filters on severity and confidence:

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

<figure><img src="/assets/images/posts/semgrep-sast/cli-05-publish.webp" alt="Terminal: rule validated, published as org-private, and the dry run now picks up 2 findings from the custom rule" loading="lazy"><figcaption>Published as an org-private rule. The next dry run runs 2,984 rules and finds both lines.</figcaption></figure>

Publishing alone isn't enough. In the **Editor**, open the rule and use **Save ▾ → Enable** to add it to the Code detection policy. Until then, scans don't load it.

<figure><img src="/assets/images/posts/semgrep-sast/sg-custom-rule.webp" alt="Semgrep rule editor showing the custom sql-concat rule with an Enabled badge" loading="lazy"><figcaption>The rule in the Semgrep editor, enabled for all projects.</figcaption></figure>

Note that the dry run still says **0 blocking**. That's expected: the block decision happens on the server when a real scan finishes, and `--dry-run` never uploads. You only see the real answer in a pipeline.

## Step 9: The merge request gets blocked

I pushed the branch and opened a merge request. The MR pipeline ran `semgrep ci` in diff-aware mode against the target branch:

<figure><img src="/assets/images/posts/semgrep-sast/gl-mr-job-log.webp" alt="GitLab job log: 2 findings, 2 blocking, blocking code rules fired: sql-concat; exiting with code 1; job failed" loading="lazy"><figcaption>2 blocking findings, exit code 1, job failed. The SAST report is still uploaded as an artifact.</figcaption></figure>

And Semgrep commented on the exact line through the GitLab connection from step 4:

<figure><img src="/assets/images/posts/semgrep-sast/gl-mr-comment.webp" alt="GitLab MR discussion on store.go line 146: High severity blocking issue identified, with a link to the finding in Semgrep" loading="lazy"><figcaption>An inline thread on line 146, with a link back to the finding and an option to ignore it with a reason.</figcaption></figure>

The comment is posted as the owner of the access token. On a real team, create a dedicated bot user for this token so the comments don't look like they come from a colleague.

## Step 10: Fix, and watch everything turn green

The fix is to pass the keyword as a bind parameter and let Postgres build the pattern:

```diff
 	sql := `SELECT id, ref_id, ref_type, direction, amount, balance_after, created_at FROM ledger_entries
 		WHERE wallet_id = $1 AND ($2 = '' OR created_at >= $2::date) AND ($3 = '' OR created_at < $3::date + 1)
+		AND ($5 = '' OR ref_id IN (SELECT id FROM transfers WHERE note ILIKE '%' || $5 || '%'))
 		ORDER BY ` + q.OrderBy + ` LIMIT $4`
-	rows, err := s.pool.Query(ctx, sql, walletID, q.From, q.To, q.Limit)
+	rows, err := s.pool.Query(ctx, sql, walletID, q.From, q.To, q.Limit, q.Search)
```

Locally first:

<figure><img src="/assets/images/posts/semgrep-sast/cli-06-diff-fixed.webp" alt="Terminal: diff-aware scan after the fix, 0 findings" loading="lazy"><figcaption>Same diff-aware command, 0 findings.</figcaption></figure>

Then in the MR pipeline:

<figure><img src="/assets/images/posts/semgrep-sast/gl-mr-job-pass.webp" alt="GitLab job log: 2984 rules including 1 custom, 0 findings, no blocking findings, job succeeded" loading="lazy"><figcaption>2,984 rules (1 custom), 0 findings, job passed.</figcaption></figure>

Semgrep also resolved both MR threads on its own once the flagged lines changed. The pipeline list tells the whole story:

<figure><img src="/assets/images/posts/semgrep-sast/gl-pipelines.webp" alt="GitLab pipelines: #1 main failed (backlog), #2 MR failed (new finding), #3 main warning (backlog allowed to fail), #4 MR passed after fix" loading="lazy"><figcaption>#1 main failed on the backlog, #2 the MR failed on the new finding, #3 main after <code>allow_failure</code> (warning, not red), #4 the MR passed after the fix.</figcaption></figure>

## Step 11: The same flow on GitHub

For GitHub I pushed the repository to a private mirror and added a workflow that does the same thing:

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

`continue-on-error` does what `allow_failure` does on GitLab. `permissions: contents: read` keeps the workflow's `GITHUB_TOKEN` read-only. Semgrep doesn't need write access from the workflow, because it comments through its own GitHub App.

Then **Settings → Source code managers → Add → GitHub**, which installs the Semgrep GitHub App. Choose **Only select repositories** and pick the one repo you need rather than giving it everything.

Same branch, same commit, same result. The PR job failed with 2 blocking findings:

<figure><img src="/assets/images/posts/semgrep-sast/gh-actions-fail.webp" alt="GitHub Actions log: 2 findings, 2 blocking, blocking code rules fired, process completed with exit code 1" loading="lazy"><figcaption>GitHub Actions, triggered by <code>pull_request</code>.</figcaption></figure>

On GitHub the comments come from a proper bot account, `semgrep-app[bot]`:

<figure><img src="/assets/images/posts/semgrep-sast/gh-pr-files-comment.webp" alt="GitHub PR files view: semgrep-app bot review comment on line 148 of store.go" loading="lazy"><figcaption>Review comments from <code>semgrep-app[bot]</code> on the changed lines.</figcaption></figure>

After the fix commit, the bot struck through its own comment, added "Fixed in commit c1f9c97", and the check passed:

<figure><img src="/assets/images/posts/semgrep-sast/gh-pr-pass.webp" alt="GitHub PR: bot comment struck through with Fixed in commit; all checks have passed" loading="lazy"><figcaption>Bot comment updated to "Fixed", all checks passed.</figcaption></figure>

### Gotcha: "File unavailable" in the dashboard

When I opened a GitHub finding in the dashboard, the code panel said *File unavailable*. Semgrep doesn't store your source. The panel fetches the file from the SCM when the page loads, using the SCM connection. The default GitHub integration is a **public app** that can comment on PRs and edit `.github/workflows/semgrep.yml`, but **can't read repository contents**.

The fix is the **private app** under the GitHub connection (**Install**). Semgrep generates a GitHub App for your account from a manifest. I picked the middle option, *Requires code access* (read), not the write option that enables Autofix PRs.

<figure><img src="/assets/images/posts/semgrep-sast/sg-private-app.webp" alt="Semgrep Add GitHub App page with the read-code-access option selected" loading="lazy"><figcaption>Read access to code is enough to show snippets and traces.</figcaption></figure>

Check the repository access after it installs. Mine defaulted to *All repositories*, and a brand-new repo may not show up in the picker until GitHub's search indexes it. Come back and narrow it down to the one repo. GitLab findings didn't have this problem: the `api`-scoped token already allows reading files.

With code access, a finding shows the full taint trace, source to sink:

<figure><img src="/assets/images/posts/semgrep-sast/sg-finding-github-code.webp" alt="Semgrep finding detail for an XSS taint rule: source r.URL at line 22 flowing to sink w.Write(body) at line 26" loading="lazy"><figcaption>A Pro taint finding from the backlog: <code>r.URL</code> at line 22 reaches <code>w.Write</code> at line 26.</figcaption></figure>

## Step 12: The dashboard view

Both repositories report to the same org, each with its own scan history:

<figure><img src="/assets/images/posts/semgrep-sast/sg-projects.webp" alt="Semgrep projects: the GitHub mirror (diff scan) and the GitLab repository (full scan), both with 77 open code findings" loading="lazy"><figcaption>GitHub mirror and GitLab repo, 77 open findings each (the 76 baseline plus one new rule hit on main).</figcaption></figure>

The finding from the merge request keeps its history: which MR, which commit introduced it, and that it's now fixed:

<figure><img src="/assets/images/posts/semgrep-sast/sg-finding-custom-rule.webp" alt="Semgrep finding: custom sql-concat rule, FIXED, High severity, High confidence, CWE-89, linked to MR !1 and commit 27bb705" loading="lazy"><figcaption>Status FIXED, linked to MR !1 and the commit that introduced it.</figcaption></figure>

<figure><img src="/assets/images/posts/semgrep-sast/sg-dashboard.webp" alt="Semgrep dashboard: 2 projects scanning, 100% successful scans, 18 priority findings" loading="lazy"><figcaption>18 priority findings left to triage, which is the real work from here on.</figcaption></figure>

## What I'd tell someone setting this up

1. **Scan locally before you gate anything.** Know your backlog size, and check `paths.scanned` so you know what's actually covered.
2. **Gate merge requests, not main.** Diff-aware scans on MRs catch what a change introduces. Full scans on main feed the backlog without turning every pipeline red.
3. **Let the platform decide.** Keep CI dumb (`semgrep ci`) and put the block/comment logic in one org policy.
4. **Block on high confidence only.** Everything else goes to triage, not to the merge button.
5. **Public rules miss your architecture.** Here, the interface between the service and the repository broke the taint trace. A ten-line rule written for this codebase caught the bug in CI. Publish it to the org, enable it, and give it metadata so the policy can use it.
6. **Watch the integration edges:** GitLab needs a group, project tokens can't see namespaces, protected CI variables hide the token from MR pipelines, the GitHub public app can't show code, and dry runs never tell you whether a real scan will block.
7. **Scope every token and app.** One purpose per token, an expiry date, one repo per app installation, a bot user for comments.

The whole setup took an afternoon. Most of it was the gotchas above, which is why I wrote them down.

## References

- Semgrep docs, [Add Semgrep to CI](https://semgrep.dev/docs/deployment/add-semgrep-to-ci)
- Semgrep docs, [Connect a source code manager](https://semgrep.dev/docs/deployment/connect-scm)
- Semgrep docs, [Policies](https://semgrep.dev/docs/semgrep-code/policies)
- Semgrep docs, [Writing rules](https://semgrep.dev/docs/writing-rules/overview)
- GitLab docs, [SAST report artifacts](https://docs.gitlab.com/ci/yaml/artifacts_reports/#artifactsreportssast)
- OWASP, [SQL Injection Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html)
{% endraw %}
