---
title: "Shift-Left Security with AI, or Fall Behind"
redirect_from:
  - /blog/shift-left-security-with-ai/
excerpt: "Teams write code faster than ever, but security review still happens once, at the end. How I'd put an AI agent into each phase of a shift-left pipeline: the structure, the method, and three case studies from a Go fintech lab where every scanner passed and the bug was still there."
categories:
  - product-security
tags:
  - shift-left
  - devsecops
  - ai-agent
  - secure-code-review
  - api-security
  - golang
toc: true
toc_label: "On this page"
header:
  teaser: /assets/images/posts/shift-left-ai/02-review-agent.svg
---

{% raw %}
Code is getting written faster than it used to. Autocomplete, chat assistants and coding agents mean a small team can now ship what a big team shipped a few years ago. Security review hasn't kept up. In most places I've seen, it's still one person, one pass, right before release.

"Shift left" was supposed to fix that, and in practice it usually means one thing: put scanners in CI. That part helps, and I run all of them. But I recently put one feature through a full release process in a fintech lab I built, with every gate a real team would use, and every automated gate passed. The feature still had a bug that leaked a user's full transaction history.

This post is about closing that gap. It covers where an AI agent fits in a shift-left pipeline, how I'd structure it so it helps instead of adding noise, and three bugs from the lab that show the difference.

## The pipeline, and where bugs actually hide

<figure><img src="/assets/images/posts/shift-left-ai/01-pipeline.svg" alt="Eight release phases: plan, design, code, CI, package, test, review, production. Plan, design and review need a person; code to test run automatically." loading="lazy"><figcaption>The release phases in the lab. Pink needs a person, green runs on every change.</figcaption></figure>

The idea of shift left is simple: the earlier you find a problem, the cheaper it is to fix. In the plan phase, a fix is a sentence in a document. In production, it's a hotfix, an incident and maybe a disclosure.

The lab's pipeline has eight phases. Phases 3 to 6 are automated: lint and secret scanning on commit, SAST, SCA and IaC scanning in CI, image scanning, an SBOM and signing at packaging, then DAST and API tests on a dev environment. Phases 1, 2 and 7 need a person: writing security requirements and abuse cases, threat modeling, and a secure code review before release.

Here's what the automated gates said about the feature I mentioned, a "send my monthly statement by email" endpoint:

| Gate | Result |
|---|---|
| Lint with security rules, secret scan | clean |
| SAST (public rulesets) | 0 findings |
| SCA (Go and npm dependencies) | 0 vulnerabilities |
| IaC and Dockerfile scan | nothing new |
| Container image scan | **failed: 3 Critical, 77 High** in the web server base image |
| DAST, passive and authenticated active scan | 0 failures, informational only |

The pipeline did its job. It blocked the release on a vulnerable base image until I upgraded it. But the logic bug sailed through, because no scanner knows what the feature is supposed to do. It was caught by an abuse case I wrote in phase 1 and tested by hand in phase 7. Two phases that depend on a person, and that's exactly the part that doesn't scale.

## Why "or fall behind"

If more code ships every week and the human phases stay the same size, one of two things happens. Either review becomes a bottleneck and people route around it, or it becomes a rubber stamp. Both end the same way.

Scanners can't fill that gap on their own. They're good at known shapes: a string concatenated into SQL, a dependency with a CVE, a secret in a commit. The bugs I worry about in fintech are different. A negative number where only positives make sense. A check on the first item of a list. Two requests at the same moment. To a scanner these are ordinary code returning `200 OK`.

What those bugs need is someone who reads the code next to the rules it's supposed to follow. That's slow for a person. It's something an AI agent can do on every change, as long as it's set up carefully.

## The structure

<figure><img src="/assets/images/posts/shift-left-ai/02-review-agent.svg" alt="Structure: context (requirements, threat model, field ownership, the change) feeds a review agent inside a read-only sandbox with code search, Semgrep, unit tests and a PoC runner. Output is hypotheses, triaged by a person into rejected or confirmed; confirmed findings become new rules that feed back into the toolset." loading="lazy"><figcaption>Context in, hypotheses out, a person in between, and a loop back into CI.</figcaption></figure>

There are four parts, and each one is there for a reason.

**Context.** An agent that only sees the diff does the same job as a linter, just slower. What makes it useful is reading the change next to the documents that define "correct": the requirements and abuse cases, the threat model, and a field ownership list that says which values a client may set and which the server owns. If those documents don't exist, writing them is the first step, and it's worth doing even without an agent.

**A sandbox.** The agent reads untrusted code. A comment in a pull request can carry instructions aimed at it. So it gets read-only access to the repository, no production credentials, no push rights, and it can only run things against a dev environment. The tools inside are ordinary ones: code search, Semgrep, the unit tests, and a runner for proof-of-concept requests.

**Hypotheses, not verdicts.** Everything the agent produces is a suggestion with evidence attached: "this value can be negative here, and this is the request that would show it." It doesn't block merges, and it doesn't file reports.

**A person, and a loop.** Someone runs the PoC and decides. Rejected findings get a short note on why, which improves the next review. Confirmed ones get a fix, a regression test and, when the pattern is regular enough, a Semgrep rule. That rule goes back into CI, so the next instance is caught by a cheap scanner instead of an expensive review. Over time the pipeline learns.

## The method

<figure><img src="/assets/images/posts/shift-left-ai/03-method.svg" alt="Five steps: write the rules (person), draft abuse cases (agent then person), review the change (agent), prove it (agent then person), make it a rule (agent then person)." loading="lazy"><figcaption>Five steps per change. The agent drafts and checks, people decide.</figcaption></figure>

### 1. Write the rules down

The single most useful artifact I made for the lab was a field ownership table per endpoint. It takes ten minutes and answers the question most API bugs come from.

| Field | Who sets it | Rule |
|---|---|---|
| `amount` | client | integer, `MIN ≤ amount ≤ MAX` |
| `fee` | **server** | computed from the user's promo, never read from the request |
| `bank_account_id` | client | must belong to the caller |
| `pin` | client | verified before anything else |
| `status` | **server** | only moves `processing → succeeded` or `processing → failed` |

The agent can't decide who owns a field. It can check whether the code agrees with a table like this one.

### 2. Draft abuse cases before the code exists

From a one-paragraph requirement, an agent can list a dozen "what if" questions in seconds. For the statement email feature, the useful ones were:

- What if `recipient` contains two addresses?
- What if the period is in the future, or ten years ago?
- What if the same user requests it fifty times in a minute?
- What if the event that triggers the email is forged?

Most of the list will be obvious or irrelevant. A person picks the ones that matter and turns them into requirements. The first question on this list is the bug in case study 1.

### 3. Review the change against the rules

The agent gets the diff, the surrounding code and the documents, plus a short checklist. Mine is plain text in the repository:

```text
For every request struct in the change:
- List each field. Is it in the ownership table? Who owns it?
- Follow nested structs. A shared struct across endpoints is a finding to check.
For every number:
- Is there a lower AND upper bound, including nested quantities?
For every list:
- Is every element validated, or only the first / the total?
For every status update:
- Is the allowed "from" state an allowlist?
For every "at most N per user" rule:
- Is it enforced by the database, or by a read followed by a write?
Report each finding with: file:line, the rule it breaks, and a request that would prove it.
```

### 4. Prove it

A finding without a working request is a guess. The agent writes the PoC, runs it against dev, and attaches the response. A person reads both before anything else happens.

### 5. Make it a rule

When the fix lands, the agent drafts a Semgrep rule for the pattern and the person reviews it. This is the step that makes the whole thing compound.

## Case study 1: one check, two recipients

<figure><img src="/assets/images/posts/shift-left-ai/04-recipient-case.svg" alt="Attacker with a stolen session sends a recipient list of victim and attacker. The check only compares the first address with the registered email, so no PIN is needed, and the sender emails the statement to every address." loading="lazy"><figcaption>The first address passes the check. Every address gets the email.</figcaption></figure>

**The rule:** a user can email their monthly statement to their own registered address. Any other address needs the PIN.

**The code** (names changed):

```go
func statementRecipients(contact Contact, req StatementEmail) ([]string, error) {
	if req.Recipient == "" {
		return []string{contact.Email}, nil
	}
	list, err := mail.ParseAddressList(req.Recipient)
	if err != nil || len(list) > maxRecipients {
		return nil, ErrInvalidInput
	}
	if !req.PINVerified && !strings.EqualFold(list[0].Address, contact.Email) {
		return nil, ErrPINRequired
	}
	to := make([]string, len(list))
	for i, a := range list {
		to[i] = a.Address
	}
	return to, nil
}
```

`ParseAddressList` accepts a comma-separated list, which is correct. The check looks at `list[0]` only. The loop below it sends to every address. So this request needs no PIN:

```http
POST /statements/2026-12/email
Authorization: Bearer <stolen session>
Content-Type: application/json

{"recipient": "victim@example.test, attacker@example.net"}
```

The victim gets their statement as usual and probably thinks nothing of it. The attacker gets a CSV of every transaction that month. In the lab, a stored XSS elsewhere gives you the session, so this turns "I have a token" into "I have the ledger" without the PIN that was supposed to stop exactly that.

**Why every scanner missed it:** there's no dangerous sink. No SQL, no HTML, no shell. It's an `if` statement that checks the wrong thing.

**What caught it:** abuse case number one from step 2, tested by hand.

**The fix** checks every address:

```go
for _, a := range list {
	if !req.PINVerified && !strings.EqualFold(a.Address, contact.Email) {
		return nil, ErrPINRequired
	}
}
```

**The rule** that now runs in CI:

```yaml
rules:
  - id: address-list-only-first-validated
    languages: [go]
    severity: ERROR
    message: >-
      Only the first element of a parsed address list is validated, but the whole list
      is used afterwards. Validate every address before using the list.
    patterns:
      - pattern-inside: |
          $LIST, $ERR := mail.ParseAddressList(...)
          ...
      - pattern: $LIST[0].Address
      - pattern-not-inside: |
          for ... := range $LIST { ... }
```

## Case study 2: a fee that adds money

**The rule:** a bank withdrawal costs a fixed fee. A promo can lower it.

**The code** (names changed):

```go
type WithdrawalInput struct {
	BankAccountID uuid.UUID
	Amount        int64
	Fee           *int64 // promotions may lower it
	PIN           string
}

// ...
fee := int64(StandardFee)
if in.Fee != nil {
	fee = *in.Fee
}
if err := wallet.CanSpend(in.Amount + fee); err != nil {
	return Transfer{}, err
}
```

The promo screen sends its own fee, and the server trusts it. With a balance of zero:

```json
{"bank_account_id": "<my account>", "amount": 10000, "fee": -50000, "pin": "<my pin>"}
```

`CanSpend(-40000)` passes, because zero isn't less than minus forty thousand. The ledger debits `-(amount + fee)`, which is a credit of 40,000, and the payout sends 10,000 to my bank. Every request makes 50,000 appear from nowhere. To DAST it's a normal `200 OK`.

**What the review asks:** the checklist question "who owns `fee`?" The ownership table from step 1 says the server. The code says the client. That mismatch is the finding, and a reviewer reading with the table open would spot it in a minute.

When I went through this handler with an agent, it found something else too. `Amount` has a lower bound but no upper bound, so `in.Amount + fee` can overflow `int64` and wrap to a negative number, and `CanSpend` would let that through as well. I hadn't planted that one. I haven't confirmed it with a working request yet, so for now it's a hypothesis in my notes, not a finding. That's the right place for it.

**The fix** takes the fee away from the client and holds the invariant in three places:

```go
// The fee is always computed by the server.
type WithdrawalInput struct {
	BankAccountID uuid.UUID
	Amount        int64
	PIN           string
}

if in.Amount < MinAmount || in.Amount > MaxAmount {
	return Transfer{}, ErrInvalidAmount
}
fee, err := w.fees.WithdrawalFee(ctx, caller, in.Amount) // applies any promo server-side
if err != nil {
	return Transfer{}, err
}
if fee < 0 || fee > StandardFee {
	return Transfer{}, ErrInvalidAmount
}
```

```sql
ALTER TABLE withdrawals
    ADD CONSTRAINT withdrawals_amount_positive CHECK (amount > 0),
    ADD CONSTRAINT withdrawals_fee_non_negative CHECK (fee >= 0);
```

`CanSpend` also starts rejecting anything `<= 0`. Input validation, a domain check, and a database constraint: if one of them is removed in a refactor later, the other two still hold.

## Case study 3: twenty claims at once

**The rule:** a digital gift envelope is split into shares. Each person can claim one share.

**The code** (names changed):

```go
claimed, err := store.HasClaimed(ctx, gift.ID, caller.UserID)
if err != nil {
	return Share{}, err
}
if claimed {
	return Share{}, ErrAlreadyClaimed
}
share, err := store.TakeShare(ctx, gift.ID, caller.UserID)
```

```sql
UPDATE gift_shares SET claimed_by = $2, claimed_at = now()
WHERE id = (SELECT id FROM gift_shares
            WHERE gift_id = $1 AND claimed_by IS NULL
            ORDER BY idx LIMIT 1 FOR UPDATE SKIP LOCKED)
```

This looks careful. `FOR UPDATE SKIP LOCKED` means two requests never take the same share. But "has this person claimed already?" is a separate read that happens first. Send twenty claims from one account at the same moment: all twenty read `false`, and each takes a different share. The lock protects each share. Nothing protects the rule "one per person".

**What the review asks:** "Is this 'at most N per user' rule enforced by the database, or by a read followed by a write?" It's the second one, so it's a race.

**The fix** puts the rule where a race can't reach it:

```sql
CREATE UNIQUE INDEX gift_shares_one_per_user
    ON gift_shares (gift_id, claimed_by)
    WHERE claimed_by IS NOT NULL;
```

`TakeShare` maps the unique violation to `ErrAlreadyClaimed`. The `HasClaimed` check can stay as a fast path for a friendly error message, but it's no longer what keeps the money safe.

## Who does what

After going through these, this is the split I'd use:

| | Scanners | Review agent | People |
|---|---|---|---|
| Known patterns (injection, XSS, secrets) | ✅ main job | second opinion | spot checks |
| Known CVEs in dependencies and images | ✅ main job | explain reachability | decide on exceptions |
| Logic against business rules | ❌ | ✅ first read on every change | write the rules, confirm findings |
| Abuse cases | ❌ | drafts | choose and own them |
| Race conditions | ❌ | flags read-then-write | prove with parallel requests |
| Turning a finding into a rule | ❌ | drafts the Semgrep rule | reviews and merges it |
| Blocking a release | ✅ on Critical/High | ❌ never | ✅ final sign-off |

## Guardrails I'd keep

An agent makes review cheaper, not automatic. These are the rules I'd hold to:

- **Findings are hypotheses.** No PoC, no finding. The overflow in case study 2 stays a note until a request proves it.
- **It isn't consistent.** The same code reviewed twice can give different results. Use it to widen coverage, never as a pass/fail gate.
- **It can be confidently wrong,** in both directions. It will sometimes explain why vulnerable code is fine. The ownership table and the abuse cases are what keep it honest.
- **The code is untrusted input.** Read-only access, no secrets, no push, dev environment only.
- **Measure it.** Track how many of its findings get confirmed. If that number is low, fix the context and the checklist before adding more automation.

## Starting small

You don't need all of this at once. What I'd do in a first month:

1. Pick the one service that moves money and write its field ownership table.
2. Add abuse cases to the template for new features, and let an agent draft them.
3. Run the checklist review on every pull request to that service, as a comment, not a gate.
4. Every time a finding is confirmed, write the Semgrep rule before closing the ticket.

After a month you'll know whether the findings are worth the noise, and you'll have a few new CI rules either way.

## Wrapping up

Shift left was never only about scanners. The cheapest fix is still the sentence in the requirements that says "the server computes the fee", and the most valuable review is still the one that reads code against what it's supposed to do. What's changed is that the reading part no longer has to wait for one person at the end of the release. An agent can do a careful first pass on every change, a person can make the calls, and every confirmed bug can become a rule the pipeline enforces from then on.

Teams that set this up will review more code, earlier, with the same people. Teams that don't will keep finding these bugs the expensive way.

## Further reading

- [Shift Left with AI — or Fall Behind](https://medium.com/devsecops-ai/shift-left-with-ai-or-fall-behind-411bf6e40ecf)
- [The Zero-Code Security Team: Shifting Left with Prompt-Native AI Agents](https://nitishagar.medium.com/the-zero-code-security-team-shifting-left-with-prompt-native-ai-agents-8a582b6380a9)
- [How to "Shift-Left" SAST scans (Semgrep as an example)](https://medium.com/appsec-untangled/how-to-shift-left-sast-scans-semgrep-as-an-example-56f4428c31d3)
- [AI Security Review Fails in Practice](https://medium.com/@gadi_50049/ai-security-review-fails-in-practice-an-analysis-of-opus-4-6-87af7486efa3)
- [Finding Security Vulnerabilities using an AI code scanner](https://katsuragi.medium.com/finding-security-vulnerabilities-using-an-ai-code-scanner-d424239f7b3b)
- Alex Smolen, [Scalable threat modeling](https://alsmola.medium.com/scalable-threat-modeling-1189c519d54b)
- Astha Singhal, [Scaling Appsec at Netflix](https://netflixtechblog.medium.com/scaling-appsec-at-netflix-6a13d7ab6043)
- OWASP, [API Security Top 10 (2023)](https://owasp.org/API-Security/editions/2023/en/0x11-t10/)
{% endraw %}
