---
title: "Automating Code Security with Semgrep"
redirect_from:
  - /blog/semgrep-sast-cli-gitlab-github/
excerpt: "I hooked Semgrep into a Go monorepo on GitLab and GitHub, wrote a custom rule, and pushed a feature with a SQL injection in it to see if the pipeline would stop me. It did, eventually. Here's the whole setup and everything that went wrong along the way."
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
For a while, SAST in my lab project meant running `semgrep scan` now and then and scrolling through the output. It worked, but only when I remembered to do it, and nothing stopped a bad change from getting merged. This week I finally set it up properly.

What I wanted was simple enough. Every merge request gets scanned. If it adds a serious bug, the pipeline goes red and there's a comment on the line that caused it. Everything ends up in one dashboard. And the findings that were already in the code shouldn't break every pipeline the moment I turn this on.

The project is a Go monorepo for a fintech app I built for security practice. It has 21 backend services, a React frontend and a big Postman collection. The main repo lives on GitLab, and I also pushed a private copy to GitHub because I wanted to try both. I've blurred the app name and my Semgrep org name in the screenshots.

## Starting with the CLI

Installing Semgrep is one line:

```bash
pipx install semgrep
```

Logging in was less smooth. `semgrep login` opens a browser and waits for you to confirm, and it refuses to run if it can't find an interactive terminal. I ended up creating a token in the Semgrep dashboard instead (Settings → Tokens, scope *Agent (CI)*) and exporting it as `SEMGREP_APP_TOKEN`. I needed that token for CI later anyway, so it wasn't wasted effort.

One thing I'm glad I checked: this laptop already had a token for a different Semgrep org from an older experiment. `semgrep ci` uploads to whatever org the token belongs to, so I asked the API which one that was before sending anything:

```bash
curl -s -H "Authorization: Bearer $SEMGREP_APP_TOKEN" \
  https://semgrep.dev/api/agent/deployments/current | jq .deployment.slug
```

Before touching CI I ran a normal local scan, just to see what I was dealing with. I used the same public rulesets the repo already used, plus its own rules in `.semgrep/`:

```bash
semgrep scan --config p/golang --config p/typescript --config p/secrets \
  --config .semgrep/ --json -o baseline.json
```

<figure><img src="/assets/images/posts/semgrep-sast/cli-01-baseline.webp" alt="kitty terminal: baseline scan with 469 rules on 1097 files and 27 findings, then a count of findings per rule" loading="lazy"><figcaption>27 findings before I changed anything.</figcaption></figure>

27 findings. Not a disaster, but if the pipeline had been blocking on all of them, it would have failed on the very first run, and I know from experience what happens next: someone adds `allow_failure: true` to the whole job and nobody looks at it again. I kept that number in mind for later.

I also wanted to know what was actually being scanned, because a green scan means nothing if half the code is skipped. The `paths.scanned` list in `baseline.json` answered that. All 21 services under `backend/internal/` were there, along with `cmd/`, the migrations, the frontend, the deploy files and the GitHub workflows. 587 of the 588 Postman files were scanned too. The one that wasn't is just over Semgrep's 1 MB default limit.

Then I ran `semgrep ci`, which is the command that actually talks to the Semgrep platform. It pulls down the rules configured for the org, runs them, and uploads the results:

```bash
semgrep ci --code
```

<figure><img src="/assets/images/posts/semgrep-sast/cli-02-ci-upload.webp" alt="kitty terminal: semgrep ci with 2984 rules, 77 findings, results uploaded to the platform" loading="lazy"><figcaption>The org's rule set is a lot bigger: almost 3,000 rules.</figcaption></figure>

With the bigger rule set the count went up to 77. The first time I ran it, none of them were blocking, since a new org starts with every policy in monitor mode. The screenshot is from later, after I'd turned blocking on (more on that below), which is why it says 9 of them block and the command exits with code 1. Hold on to that, because it caused my first failed pipeline.

## Hooking it into GitLab

For Semgrep to comment on merge requests, it needs its own access to GitLab. You set that up under Settings → Source code managers → Add → GitLab, and it asks for a group name and an access token.

This took me longer than it should have. My project was sitting under my personal username, and Semgrep only connects to GitLab *groups*. It happily saved the connection and then failed to sync with a "Not found" error that didn't explain much. Once I figured that out, I created a group and moved the project into it. GitLab redirects the old URL, so the only thing I had to fix locally was the git remote.

The token caused a second round of confusion. I first tried a project access token, since it felt like the safer choice, but it can't see the group (it gets a `404` on the namespace API). A personal access token with the `api` scope worked. I made a separate one just for Semgrep and gave it an expiry date, so it's easy to track and revoke.

<figure><img src="/assets/images/posts/semgrep-sast/sg-scm-connected.webp" alt="Semgrep source code managers page with the GitLab group and the GitHub account both connected" loading="lazy"><figcaption>Both connections working. The GitHub one comes later.</figcaption></figure>

Next was the CI variable. I added `SEMGREP_APP_TOKEN` under Settings → CI/CD → Variables as masked, but not protected. My first instinct was to protect it, but GitLab only passes protected variables to protected branches, and merge request pipelines run on feature branches. The job I cared about most would have started without a token.

<figure><img src="/assets/images/posts/semgrep-sast/gl-ci-variable.webp" alt="GitLab CI/CD variables page with SEMGREP_APP_TOKEN marked as masked" loading="lazy"><figcaption>Masked, so it doesn't show up in job logs.</figcaption></figure>

Here's the job I ended up with:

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

It's short on purpose. The job doesn't decide what's bad enough to block a merge; it just runs `semgrep ci`, and the org policy on the Semgrep side makes that call. If I want to change the rules later, I change them in one place instead of editing YAML in every repo.

The image is pinned to a specific version because I don't want the scanner changing between two runs of the same commit. The `workflow` block stops GitLab from running a branch pipeline and a merge request pipeline for the same push. And `--gitlab-sast-output` writes a second copy of the results in GitLab's own format, so they can show up in GitLab's security widget too.

The `allow_failure` line on `main` was added after the fact. My first push to `main` failed with 9 blocking findings, all of them old and none of them related to what I'd just pushed. That's the number from the screenshot above. Now `main` still gets a full scan and everything is uploaded to the dashboard, but old findings don't turn the pipeline red. Merge requests only report what's new in them, and those stay strict.

The blocking decision itself lives under Rules & Policies → Policies. New orgs come with a policy called *Default – Block PR/MR* that's switched off. It blocks the merge and leaves a comment when a finding is Critical or High severity *and* High confidence. I switched it on and left the conditions alone.

<figure><img src="/assets/images/posts/semgrep-sast/sg-policies.webp" alt="Semgrep policies page showing Default - Block PR/MR enabled" loading="lazy"><figcaption>The one policy that decides what blocks, for every repo in the org.</figcaption></figure>

I like that it requires high confidence. Low-confidence rules are still useful to look at, but if they start blocking merges, people stop trusting the check pretty quickly.

## Testing it with a real bug

A pipeline that has never failed doesn't prove much, so I wrote a feature with a bug in it.

The feature lets users search their transaction history by the note they typed on a transfer, like `?q=rent`. The handler passes `q` down to the wallet service, which passes it to the ledger, and the Postgres code ends up building the query like this:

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

Whatever the user types goes straight into the SQL string. A plain SQL injection, the kind you'd hope any scanner would catch.

Before pushing, I scanned the branch locally. `--baseline-commit` makes Semgrep scan both the branch and `main` and only show findings that are new on the branch:

```bash
semgrep scan --config p/golang --config .semgrep/ \
  --baseline-commit main backend/internal/wallet
```

<figure><img src="/assets/images/posts/semgrep-sast/cli-03-diff-scan.webp" alt="kitty terminal: diff-aware scan of the feature branch with 2 findings from the sql-concat rule on lines 146 and 148" loading="lazy"><figcaption>Two findings, and both come from the repo's own <code>sql-concat</code> rule.</figcaption></figure>

Line 146 is the bug. Line 148, the `ORDER BY`, isn't really new. I only moved it into a `+=`, but a diff-based scan works on lines, not intent, so it shows up too.

The part that surprised me was where the findings came from. Both were from the repo's own rule. The public `p/golang` rules found nothing, so I tried the full platform rule set, which includes Semgrep Pro's cross-file analysis, in a dry run:

<figure><img src="/assets/images/posts/semgrep-sast/cli-04-ci-dry.webp" alt="kitty terminal: semgrep ci dry run on the branch, rules by origin, and findings only from the custom sql-concat rule" loading="lazy"><figcaption>Almost 3,000 rules, and the only hits are from the one custom rule.</figcaption></figure>

Same story: nothing from Pro, nothing from Community. I think the reason is how the code is structured. The search text travels from the HTTP handler to the database through a Go interface (`app.Ledger`), and the analysis loses track of it at the interface call. Static analysis has a hard time with that in general, and Go code written in this ports-and-adapters style is full of it. It's also why the repo had its own rules in the first place.

That left one problem. `semgrep ci` only runs rules that are part of the org's policy. It doesn't look at the `.semgrep/` folder in the repo. So the rule had to be uploaded to the org. I added some metadata first, since the block policy filters on severity and confidence:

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

<figure><img src="/assets/images/posts/semgrep-sast/cli-05-publish.webp" alt="kitty terminal: the rule validates and is published as a private rule for the org" loading="lazy"><figcaption>Published, visible only inside my org.</figcaption></figure>

I assumed that was enough. It isn't. A published rule just sits in the org's registry until you open it in the Semgrep editor and pick Save → Enable, which adds it to the detection policy. Only after that did `semgrep ci` start loading it.

<figure><img src="/assets/images/posts/semgrep-sast/sg-custom-rule.webp" alt="Semgrep rule editor with the custom sql-concat rule marked as Enabled" loading="lazy"><figcaption>The rule in the editor after enabling it.</figcaption></figure>

You might notice the dry run above still says 0 blocking. That confused me for a minute. The block decision is made on Semgrep's side after a real scan has been uploaded, and a dry run never uploads anything. The only way to find out whether something blocks is to run a real pipeline.

So I pushed the branch and opened a merge request.

<figure><img src="/assets/images/posts/semgrep-sast/gl-mr-job-log.webp" alt="GitLab job log: 2 findings, 2 blocking, the sql-concat rule fired, exit code 1" loading="lazy"><figcaption>The merge request pipeline, failing on exactly the two lines.</figcaption></figure>

A few seconds later Semgrep left a comment on the line:

<figure><img src="/assets/images/posts/semgrep-sast/gl-mr-comment.webp" alt="GitLab merge request thread on line 146 of store.go with the Semgrep finding and a link to the platform" loading="lazy"><figcaption>The comment on line 146, with a link to the finding and an option to ignore it with a reason.</figcaption></figure>

The comment shows up under my name, because Semgrep posts with the token I gave it. On a real team I'd create a separate bot account for that token, so people don't think a colleague is leaving them automated reviews.

The fix was to pass the search text as a parameter and let Postgres build the `LIKE` pattern:

```diff
 	sql := `SELECT id, ref_id, ref_type, direction, amount, balance_after, created_at FROM ledger_entries
 		WHERE wallet_id = $1 AND ($2 = '' OR created_at >= $2::date) AND ($3 = '' OR created_at < $3::date + 1)
+		AND ($5 = '' OR ref_id IN (SELECT id FROM transfers WHERE note ILIKE '%' || $5 || '%'))
 		ORDER BY ` + q.OrderBy + ` LIMIT $4`
-	rows, err := s.pool.Query(ctx, sql, walletID, q.From, q.To, q.Limit)
+	rows, err := s.pool.Query(ctx, sql, walletID, q.From, q.To, q.Limit, q.Search)
```

I checked it locally first, with the same command as before:

<figure><img src="/assets/images/posts/semgrep-sast/cli-06-diff-fixed.webp" alt="kitty terminal: the fix commit and a diff-aware scan with 0 findings" loading="lazy"><figcaption>Clean.</figcaption></figure>

Then pushed it. The merge request went green:

<figure><img src="/assets/images/posts/semgrep-sast/gl-mr-job-pass.webp" alt="GitLab job log: 2984 rules including 1 custom rule, 0 findings, job succeeded" loading="lazy"><figcaption>0 findings with the custom rule included.</figcaption></figure>

Semgrep also resolved its own comments once the flagged lines changed, which was a nice touch. The pipeline list tells the whole story, starting from the bottom: `main` failing on old findings, the merge request failing on the new bug, `main` again with `allow_failure` (a warning instead of a failure), and the merge request passing after the fix.

<figure><img src="/assets/images/posts/semgrep-sast/gl-pipelines.webp" alt="GitLab pipeline list with four pipelines: main failed, merge request failed, main warning, merge request passed" loading="lazy"><figcaption>Four pipelines, read from the bottom up.</figcaption></figure>

## Doing the same on GitHub

GitHub went faster, mostly because I'd already hit the annoying parts on GitLab. I pushed the repo to a private GitHub repository and added this workflow:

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

`continue-on-error` is GitHub's version of `allow_failure`. The workflow only gets read access, since Semgrep comments through its own GitHub App and doesn't need the workflow's token for that. Connecting GitHub in Semgrep installs that app, and when GitHub asks which repositories it should have access to, I picked just this one.

Same branch, same commit, same result:

<figure><img src="/assets/images/posts/semgrep-sast/gh-actions-fail.webp" alt="GitHub Actions log: 2 findings, 2 blocking, exit code 1" loading="lazy"><figcaption>GitHub Actions failing on the same two findings.</figcaption></figure>

One thing GitHub does better: the comments come from a proper bot account, `semgrep-app[bot]`, instead of my name.

<figure><img src="/assets/images/posts/semgrep-sast/gh-pr-files-comment.webp" alt="GitHub pull request files view with a semgrep-app bot comment on store.go" loading="lazy"><figcaption>The bot's comment on the changed line.</figcaption></figure>

After the fix, the bot crossed out its own comment and added "Fixed in commit c1f9c97":

<figure><img src="/assets/images/posts/semgrep-sast/gh-pr-pass.webp" alt="GitHub pull request with the bot comment crossed out and all checks passed" loading="lazy"><figcaption>Fixed, and the check passes.</figcaption></figure>

There was one more surprise. When I opened a GitHub finding in the Semgrep dashboard, the code panel just said "File unavailable". It turns out Semgrep doesn't keep a copy of your code. It fetches the file from GitHub or GitLab when you open the page. The standard Semgrep GitHub App can comment on pull requests, but it isn't allowed to read repository contents, so there's nothing to show.

The fix is a second, private app. Under the GitHub connection in Semgrep there's an Install button that generates a GitHub App just for your account. I went with the option that only needs read access to code, rather than the one that also wants write access for auto-fix pull requests.

<figure><img src="/assets/images/posts/semgrep-sast/sg-private-app.webp" alt="Semgrep Add GitHub App page with the read access option selected" loading="lazy"><figcaption>Read access is enough to show code in the dashboard.</figcaption></figure>

Check the repository access after it's installed. Mine defaulted to all repositories, and my brand-new repo didn't show up in GitHub's picker yet (I think GitHub just hadn't indexed it), so I had to come back and narrow it down later. GitLab findings never had this problem, because the `api` token can already read files.

With code access, findings show the whole path from where the input comes in to where it ends up. This one is an older XSS finding from the backlog:

<figure><img src="/assets/images/posts/semgrep-sast/sg-finding-github-code.webp" alt="Semgrep finding detail for an XSS rule: input from r.URL on line 22 reaches w.Write on line 26" loading="lazy"><figcaption><code>r.URL</code> on line 22 ends up in <code>w.Write</code> on line 26.</figcaption></figure>

## Where everything ends up

Both repos report to the same org, so there's one list of projects:

<figure><img src="/assets/images/posts/semgrep-sast/sg-projects.webp" alt="Semgrep projects page with the GitHub mirror and the GitLab repository" loading="lazy"><figcaption>The GitHub copy and the GitLab repo side by side.</figcaption></figure>

The SQL injection from the merge request stays in the history, marked as fixed, with links to the merge request and the commit that introduced it. That's useful later, when someone asks whether a bug ever made it into `main`.

<figure><img src="/assets/images/posts/semgrep-sast/sg-finding-custom-rule.webp" alt="Semgrep finding for the custom sql-concat rule: status FIXED, High severity, High confidence, CWE-89, linked to the merge request and commit" loading="lazy"><figcaption>Marked FIXED, linked to merge request !1 and commit 27bb705.</figcaption></figure>

<figure><img src="/assets/images/posts/semgrep-sast/sg-dashboard.webp" alt="Semgrep dashboard: 2 projects, all scans successful, 18 priority findings" loading="lazy"><figcaption>18 priority findings still waiting for me to go through them.</figcaption></figure>

## Things that tripped me up

Most of the afternoon went into small problems, so here they are in one place in case you run into the same ones.

`semgrep login` needs an interactive terminal. If it won't cooperate, create an *Agent (CI)* token in the dashboard and export it.

Semgrep connects to GitLab groups, not personal namespaces, and a project access token can't see the group. Move the project into a group and use a personal access token with the `api` scope.

A protected CI variable won't reach merge request pipelines. Keep it masked, not protected.

If the first pipeline on `main` fails, look at what's failing before you panic. In my case it was old findings. `allow_failure` on GitLab or `continue-on-error` on GitHub, only for `main`, sorted that out.

Custom rules in the repo are ignored by `semgrep ci` until you publish them to the org and enable them in the editor. And a dry run will always say 0 blocking, because blocking is decided after a real upload.

"File unavailable" on GitHub findings means Semgrep can't read your code. Install the private GitHub App with read access.

If you move or rename a repo after the first upload, Semgrep treats it as a new project. I deleted the old one so the findings weren't counted twice.

## Wrapping up

The setup itself is small: one CI job per platform, one token, one policy. What made it actually useful was everything around it. Knowing how many findings were already there before turning anything on. Only blocking on new, high-confidence findings in merge requests. And writing a rule for my own code, because in this case the built-in rules couldn't follow the data through an interface, and a short rule written for this codebase could.

If I did it again, I'd create the GitLab group and the bot account on day one. That alone would have saved me a good part of the afternoon.

## References

- Semgrep docs, [Add Semgrep to CI](https://semgrep.dev/docs/deployment/add-semgrep-to-ci)
- Semgrep docs, [Connect a source code manager](https://semgrep.dev/docs/deployment/connect-scm)
- Semgrep docs, [Policies](https://semgrep.dev/docs/semgrep-code/policies)
- Semgrep docs, [Writing rules](https://semgrep.dev/docs/writing-rules/overview)
- GitLab docs, [SAST report artifacts](https://docs.gitlab.com/ci/yaml/artifacts_reports/#artifactsreportssast)
- OWASP, [SQL Injection Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html)
{% endraw %}
