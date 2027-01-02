---
title: "What the Scanners Didn't See"
excerpt: "SAST, SCA, secret scanning, container scanning and DAST all passed, and the release still had a High bug. What shift left looks like beyond the pipeline: threat models, abuse cases, a secure code review before prod, and where an AI agent helps. With 43 bugs from my Go fintech lab, the vulnerable code and the fixes."
categories:
  - product-security
tags:
  - secure-code-review
  - api-security
  - bopla
  - business-logic
  - golang
  - devsecops
  - shift-left
  - ai-agent
toc: true
toc_label: "On this page"
---

{% raw %}
For the last few weeks I've been building a deliberately vulnerable fintech "super app" for practicing product security. It has a Go API gateway, about ten services (auth, wallet, payments, bills, lending, savings, promos, rides, food, mall, travel), REST and gRPC, Kafka, Postgres and Redis. Everything runs locally.

Part of the lab is a full release process. Every feature goes through the security gates a real team would run before production: security requirements, a threat model, SAST, SCA, secret scanning, IaC and container scanning, image signing, DAST, and then a manual secure code review. The first time I ran a feature all the way through, every automated gate passed, and the release still had a High bug.

"Shift left" usually gets sold as "add scanners to CI". That part is useful, but it's only half of it. The bug that slipped through was found by a threat model written before any code existed, and by a person reading the code before release. Moving those earlier and making them routine is the other half of shifting left.

This post is about that last step, the manual review. It covers the two bug classes the pipeline is worst at: **BOPLA** (OWASP API3:2023, Broken Object Property Level Authorization) and **business logic**. I collected 43 of them from the lab, grouped by pattern. Four get a deep dive with the vulnerable code and the fix. The rest are in tables.

A note on honesty: these bugs were planted on purpose, in a lab I wrote. They aren't findings from a real company. They are modeled on patterns I've seen while hunting, though, and a few are close to bugs I've reported.

## Where secure code review fits in the release

This is the gate list the lab uses. Each phase has to pass before the next one starts.

| Phase | Security activity | Tools | Gate |
|---|---|---|---|
| 1. PRD | Security requirements, abuse cases, data classification | Review | Requirements are testable and approved |
| 2. Design | Threat model (DFD, trust boundaries, STRIDE), access control review | Review | Every threat with risk ≥ 12 has a control |
| 3. Build | Secure coding, lint, unit tests, pre-commit secret scan | golangci-lint (gosec), gitleaks | No new lint issues, tests pass, no secrets |
| 4. CI | SAST, SCA, secret scan, IaC scan | Semgrep (public + custom rules), govulncheck, OSV-Scanner, npm audit, gitleaks, hadolint, Checkov, Trivy config | No Critical/High in code or dependencies |
| 5. Package | Container scan, SBOM, signing | Trivy image, Syft, Cosign | Image passes scan, SBOM attached, signature valid |
| 6. Dev | Scenario tests, regression | Newman (Postman collection) | All tests pass, no 5xx |
| 7. DAST | Passive and authenticated active scan | OWASP ZAP, Nuclei | No new High |
| 8. Pre-deploy | Manifest and admission checks | kube-linter, Kubescape, Kyverno | Manifests clean, unsigned images rejected |
| 9. Release review | **Manual secure code review** of the change, abuse cases tested by hand | Reading code, Burp, grpcurl | No open High from this change |

Phases 3 to 8 are automated and cheap, so they run on every change. Phase 9 is slow and done by a person, so it needs a clear scope: the things the earlier phases can't see.

## What the scanners saw on one real feature

The first feature I put through every gate was "email my e-statement". The user can send their monthly statement CSV to their registered email. Sending it to any other address needs a PIN, with at most three addresses and a 10-minute throttle.

Here is what each automated gate reported:

| Gate | Result |
|---|---|
| golangci-lint (incl. gosec) | 0 new issues |
| gitleaks | no leaks |
| Semgrep `p/golang` + `p/secrets` | **0 findings** |
| govulncheck, OSV-Scanner, npm audit | 0 vulnerabilities |
| hadolint, Trivy config | 0 |
| Checkov | 32 failures, all pre-existing baseline |
| Trivy image | **web image failed: 3 Critical, 77 High** from the nginx base image, fixed by moving to `nginx:1.30-alpine` |
| ZAP baseline + authenticated active scan | 0 FAIL, only Info |

So the pipeline did its job. It caught a real problem in the base image and blocked the build until it was fixed. But the feature also had this bug, which no gate flagged:

```go
list, err := mail.ParseAddressList(s.Recipient)
if err != nil || len(list) > maxStatementRecipients {
	return nil, ErrInvalidInput
}
if !s.PINVerified && !strings.EqualFold(list[0].Address, contact.Email) {
	return nil, ErrPINRequired
}
to := make([]string, len(list))
for i, a := range list {
	to[i] = a.Address
}
return to, nil
```

`recipient` is parsed as an RFC 5322 address list, but only the **first** address is compared with the registered email. `"victim@example.test, attacker@example.net"` passes the check without a PIN, and the victim's transaction ledger goes to the attacker too. With a stolen session (the lab has a stored XSS that gives you one), that's a data leak with no PIN.

What found it was the threat model. One of the abuse cases written in phase 2 was "the attacker manipulates `recipient`". Testing that abuse case by hand in the review found the bug. Afterwards I wrote a custom Semgrep rule for "only the first element of a parsed list is validated", so the pipeline catches this pattern from now on. That's the loop I want in a review process: a person finds a new class of bug, and the fix includes a rule so the next one is caught automatically.

## Why scanners miss BOPLA and business logic

Each tool answers a different question:

- **SCA** asks whether a dependency has a known CVE. These bugs are in our own code, so SCA will never see them. It found 0 of the 43.
- **Generic SAST** looks for dangerous sinks: SQL built from strings, `exec`, unescaped HTML. A negative fee or a shared DTO doesn't reach a dangerous sink. It's ordinary code doing the wrong thing.
- **DAST** sends malformed input and looks for errors, reflections and known signatures. A request with `"fee": -50000` returns `200 OK` with a normal response, so to a scanner it looks like success.

What these bugs have in common is that they break a **business rule**, and the rule only exists in the PRD, the threat model and the developer's head. A tool can't tell that "one share per user" or "the server decides the fee" was the intent.

In the lab catalogue every scenario is tagged with the test types that should be able to catch it. For these 43:

| Test type | How many of the 43 it should catch |
|---|---|
| Manual review / pentest | 42 (the 43rd is a deployment issue found by reviewing the Helm config) |
| SAST, but only with a **custom rule** written for the pattern | 17 |
| IAST (tracing data from request to sink at runtime) | 6 |
| SCA | 0 |

Even the "SAST" ones need a rule someone writes after understanding the bug. The public rulesets don't have them.

## The one idea behind all of them

The rule I set for every scenario: **there has to be a real defense, and the bug has to get around it.** A PIN, a signature, a quota, a status check. Almost every bug below then comes from one mistake: **a value the server should own is taken from the client, or a control checks the wrong property of the request.**

- The server should own prices, fees, roles, KYC levels, timestamps, state transitions and quotas.
- A control should check the property that actually carries the risk: each component, not just the total; the canonical identity, not the string as typed; the current state, not "not failed".

In the tables, **Best caught by** shows the cheapest review step that can flag each bug. Manual review catches all of them.

## Part 1: The client writes what the server owns (BOPLA, write)

### Deep dive: raising your own KYC level

**Defense:** `role` and `kyc_level` at the top level of the profile update body are ignored.

**Bypass:**

```http
PATCH /me
Content-Type: application/json

{"full_name": "Bob", "profile": {"kyc_level": 2}}
```

The account now has `kyc_level = 2` without ever uploading an ID card or a selfie. Level 2 is what the lending service requires before it offers a credit line, so this skips identity verification for credit.

**Why the code is vulnerable.** Three small decisions stack up.

First, one DTO is shared by two endpoints. Sign-up needs `profile.account_type`, so someone made a `profileFields` struct, and the profile update reused it:

```go
type profileFields struct {
	AccountType string `json:"account_type"`
	KYCLevel    *int   `json:"kyc_level"`
}

// updateMeRequest deliberately has no role or kyc_level at the top level.
type updateMeRequest struct {
	FullName  *string       `json:"full_name"`
	AvatarURL *string       `json:"avatar_url"`
	Profile   profileFields `json:"profile"`
}
```

The comment is true, and that is the problem. The top-level check is real, but the field comes in one level down.

Second, "ignored" only works because of how the decoder behaves. The handler uses `json.NewDecoder(r.Body).Decode(&req)` without `DisallowUnknownFields`. A top-level `kyc_level` is dropped because the struct has no field for it, not because any rule rejects it. As soon as any nested struct declares that name, the protection is gone.

Third, the app and database layers mix user-editable and system-owned fields in one patch:

```go
// ProfilePatch is a partial profile update; nil fields are left unchanged.
type ProfilePatch struct {
	FullName  *string
	AvatarURL *string
	KYCLevel  *int
}
```

```sql
UPDATE users SET
    full_name  = COALESCE($2, full_name),
    avatar_url = COALESCE($3, avatar_url),
    kyc_level  = COALESCE($4, kyc_level),
    perm_ver   = perm_ver + CASE WHEN $4::int IS NULL THEN 0 ELSE 1 END
WHERE id = $1
```

The real way KYC goes up is a Kafka consumer that runs after the user service has verified the documents. That consumer calls the same `UpdateProfile` as the user's own request. There's even a range check (`0..2`) in `Profile.Update`, which makes the field look like something a user is meant to set. The `perm_ver` bump means the new level shows up in the caller's permissions right away.

**How to spot it in review.** For every request struct, list each field and ask who owns its value. Then follow each nested struct too. A request type that embeds another request type is worth a second look.

**Fix.** Each endpoint gets its own allowlist of fields, and system-owned fields get their own write path.

```go
// updateMeRequest lists every field a user may change on their own profile.
type updateMeRequest struct {
	FullName  *string `json:"full_name"`
	AvatarURL *string `json:"avatar_url"`
}

// BindStrict is Bind that rejects fields the target struct does not declare.
func BindStrict(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(io.LimitReader(r.Body, MaxBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		Error(w, r, http.StatusBadRequest, "INVALID_JSON", "invalid request body")
		return false
	}
	return true
}
```

```go
// ProfilePatch is what a user may change on their own account.
type ProfilePatch struct {
	FullName  *string
	AvatarURL *string
}

// SetKYCLevel is written only by the KYC-verified consumer, never by a user request.
func (s *Store) SetKYCLevel(ctx context.Context, id uuid.UUID, level int) error {
	_, err := s.pool.Exec(ctx, `UPDATE users SET kyc_level = $2, perm_ver = perm_ver + 1, updated_at = now()
		WHERE id = $1`, id, level)
	return err
}
```

The regression test is simple: `PATCH /me` with `{"profile":{"kyc_level":2}}` returns 400, and `kyc_level` in the database doesn't change. Giving sign-up its own request struct also closes the sign-up case at the top of the table below.

### Deep dive: a negative fee that adds money

**Defense:** the bank transfer needs a PIN, and the balance check covers `amount + fee`.

**Bypass**, with a wallet balance of zero:

```http
POST /bank-transfers
Content-Type: application/json

{"bank_account_id": "<my own account>", "amount": 10000, "fee": -50000, "pin": "123456"}
```

- The balance check runs `CanSpend(10000 + -50000)`, which is `CanSpend(-40000)`. A balance of 0 isn't less than -40,000, so it passes.
- The ledger debits `-(amount + fee)`, which is +40,000. The debit becomes a credit.
- The payout sends 10,000 to my bank account.

Each request creates 50,000 out of thin air: 10,000 in the bank and 40,000 in the wallet. To a DAST scanner this is a normal `200 OK`.

**Why the code is vulnerable:**

```go
// WithdrawalInput is a withdrawal request. Fee defaults to the standard fee; promotions
// may lower it.
type WithdrawalInput struct {
	BankAccountID uuid.UUID
	Amount        int64
	Fee           *int64
	PIN           string
	Description   string
}

// ...
fee := int64(domain.BankTransferFee)
if in.Fee != nil {
	fee = *in.Fee
}
if err := wl.CanSpend(in.Amount + fee); err != nil {
	return domain.BankTransfer{}, err
}
```

1. **A price component comes from the client.** The comment says why: a promo screen sends a lower fee. But only the server knows which promo the user qualifies for.
2. **Only `Amount` is validated** (`>= MinBankTransfer`). `fee` has no lower or upper bound.
3. **No layer holds the invariant.** `CanSpend` accepts a negative number. The ledger helper quietly turns a positive delta into a credit. The `fee BIGINT NOT NULL` column has no `CHECK`.

While reading this I noticed a second problem I haven't tested yet. `Amount` has no upper bound, so `in.Amount + fee` can overflow `int64` and go negative, and `CanSpend` would let that through too. The fix below closes both.

**How to spot it in review.** Look for the shape "server default, overridden by an optional request field": `x := Default; if in.X != nil { x = *in.X }`. When `x` is money, that's almost always a finding. This pattern is also regular enough for a custom Semgrep rule.

**Fix.** The server computes the price, and the invariant is enforced at three layers: input, domain and database.

```go
// WithdrawalInput is a withdrawal request. The fee is always computed by the server.
type WithdrawalInput struct {
	BankAccountID uuid.UUID
	Amount        int64
	PIN           string
	Description   string
}

// FeePolicy returns the bank transfer fee for a caller after any promotion they qualify for.
type FeePolicy interface {
	BankTransferFee(ctx context.Context, caller authz.Identity, amount int64) (int64, error)
}

// in Transfer:
if in.Amount < domain.MinBankTransfer || in.Amount > domain.MaxBankTransfer {
	return domain.BankTransfer{}, domain.ErrInvalidAmount
}
fee, err := w.fees.BankTransferFee(ctx, caller, in.Amount)
if err != nil {
	return domain.BankTransfer{}, err
}
if fee < 0 || fee > domain.BankTransferFee {
	return domain.BankTransfer{}, domain.ErrInvalidAmount
}
```

```go
func (w Wallet) CanSpend(amount int64) error {
	if amount <= 0 {
		return ErrInvalidAmount
	}
	// ... status and balance checks as before
}
```

```sql
ALTER TABLE withdrawals
    ADD CONSTRAINT withdrawals_amount_positive CHECK (amount > 0),
    ADD CONSTRAINT withdrawals_fee_non_negative CHECK (fee >= 0);
```

### The rest of Part 1

| # | Defense | What it misses | Fix | Best caught by |
|---|---|---|---|---|
| #01 | Roles are assigned by the server | Sign-up reads `profile.account_type`; `merchant` gives the new account `merchant_owner` | Separate sign-up DTO; merchant role only after merchant onboarding | Manual review |
| #02 | Campaigns start as `draft`; publishing needs `campaign:approve` from someone other than the creator | `PUT /backoffice/campaigns/{id}` also accepts `status`, so a marketer publishes their own campaign | Status changes only through a dedicated approve endpoint; drop `status` from the edit DTO | Custom SAST rule |
| #03 | Invoice total comes from the catalogue | The `amount` field meant for open-amount links is also read on fixed-amount links, so paying Rp1 closes the invoice | Read `amount` only when the link type allows it; compare paid amount with the stored total | Custom SAST rule |
| #04 | Declared package value is capped at Rp10M in the quote; premium is computed by the server | At booking, `declared_value` is read from the body instead of the quote, so the premium is for Rp100k and the claim is for Rp1M | Booking references the quote ID and copies every priced value from it | IAST |
| #05 | Passenger type is derived from date of birth on the server | Date of birth comes from the client with no document match, so an adult books as an infant (10% fare) | Tie passenger type to verified identity data, or re-check at check-in | Manual review |
| #06 | No-show only after `arrived` plus a 5-minute wait; `arrived_at` can't be in the future | The driver app's "offline" `arrived_at` is trusted, so `arrived_at = accepted_at` allows an instant no-show fee | Use server receive time or verified GPS; treat client timestamps as hints only | Manual review |
| #07 | One check-in per day (primary key on user and date) | "Today" is computed from the client's `X-Timezone`, so switching between UTC+14 and UTC-11 gives two check-ins a day | Compute the date in one fixed business time zone on the server | Manual review |

## Part 2: The API says more than the UI shows (BOPLA, read)

The UI masks the data, but the API response doesn't. Anyone with a token, or a proxy, sees everything. In review, compare each response struct with what the screen actually shows.

| # | Defense | What it misses | Fix | Best caught by |
|---|---|---|---|---|
| #08 | Recipient lookup masks the name; rate limited to 10 per minute | The response still includes `user_id`, which feeds other ID-based bugs | Response DTOs per use case; return only what the screen needs | Manual review |
| #09 | API secret is masked in the merchant dashboard | The API returns the full secret, even to the cashier role | Show the secret once at creation; afterwards return only a prefix | Manual review |
| #10 | Driver order details go through `ForDriver()`, which hides the handover code | The incoming-orders list returns the raw trip object, so every nearby driver sees `delivery_code` and the recipient's phone number | Serialize through the same view function on every endpoint; test that sensitive fields never appear | Custom SAST rule |
| #11 | Card number is masked in the UI; full number and CVV only after PIN | `GET` on the card returns PAN, CVV and expiry, so a leaked access token is enough to shop online | Full PAN/CVV only through a PIN-gated, short-lived endpoint; never in the default view | Custom SAST rule |

## Part 3: Numbers without a lower bound

These all validate a number, just not in the right way: `!= 0` instead of `> 0`, or no bound at all. In review, check every numeric field in a request, including nested ones, for both a lower and an upper bound.

| # | Defense | What it misses | Fix | Best caught by |
|---|---|---|---|---|
| #12 | `amount > 0` | The amount is parsed as a float, converted to `uint64`, then to `int64`, so `18446744073709551000` wraps to a negative number | Parse integers directly into `int64` with an explicit maximum; reject floats for money | Custom SAST rule |
| #13 | Split-bill shares must add up to the total | Each share is only checked for `!= 0`, so a negative share makes the "payment request" credit the payer | Every share must be `> 0`, and the sum must equal the total | Custom SAST rule |
| #14 | Product price must be > 0 in the form | CSV import skips that validation, so a negative-price product lowers the invoice total | Put the validation in the domain constructor that every entry point uses | Custom SAST rule |
| #15 | Menu and add-on prices come from the server; line quantity is 1 to 20 | Add-on `qty` isn't validated, so `"qty": -9` makes the line total zero or negative | Validate every quantity the same way, including nested ones | IAST |
| #16 | Fund purchases are limited by the risk profile, and the score is computed by the server | Answer indexes are only checked for `>= 0`, so `answers: [99,0,0,0,0]` gives an aggressive profile | Check each answer against the number of options for that question | Custom SAST rule |
| #17 | One complaint per order, qty per line up to the ordered qty, refund capped | The same line can appear twice in the array, so the item is refunded twice and stays under the auto-approve limit | Reject duplicate line indexes; check the cap on the combined quantity per line | IAST |

## Part 4: Arithmetic that leaks money

Rounding and "what counts as paid" look too small to matter. Repeated by a script, they add up. No tool knows what the correct rounding is. This needs someone who has read the business rule.

| # | Defense | What it misses | Fix | Best caught by |
|---|---|---|---|---|
| #18 | Early repayment needs a PIN; 1% admin fee up front | Interest is whole months (`days/30` rounded down), so a loan of 29 days or less costs no interest, every month | Accrue interest daily, or charge a minimum period | Custom SAST rule |
| #19 | 1 point per Rp1,000; points are revoked on refund | Points round to nearest (Rp500 is 1 point), and the merchant fee rounds down per transaction, so small payments to your own merchant farm points | Round in the platform's favor; set minimum amounts; flag self-dealing | Custom SAST rule |
| #20 | One return per order, qty up to purchased, capped at order value | The cap uses `subtotal`, not money actually paid, and used coins are also returned, so the refund is larger than the payment | Cap refunds at the amount actually paid per tender, and refund each tender proportionally | IAST |
| #21 | Promo fares can't be refunded; reschedule costs Rp150k | A negative fare difference on reschedule is credited to the wallet, so the promo fare gets "refunded" through a reschedule | A cheaper reschedule gives no credit (or credit only for refundable fares) | IAST |
| #22 | Vouchers are single-use; campaign budget is checked atomically | A refund revokes points but not cashback, so pay your own merchant, keep the cashback, get a full refund | A refund reverses every reward tied to the payment | Manual review |
| #23 | A limit increase needs KYC 2 and no overdue payments | The score is 30% of top-up inflow over 30 days and ignores outflow, so top-up and withdraw in a loop inflates the limit | Score on net balance or income, not gross inflow | Manual review |

## Part 5: State machines with a missing edge

### Deep dive: refunding a transfer that succeeded

**Defense:** a failed bank transfer is refunded once, when it moves to `failed`.

```go
// FinishBankTransfer refunds amount+fee when a transfer becomes failed (including reversals).
err := tx.QueryRow(ctx, `UPDATE withdrawals SET status = $2, failure_code = $3, updated_at = now()
	WHERE id = $1 AND status <> 'failed' RETURNING wallet_id, amount, fee`, id, status, failureCode).Scan(&walletID, &amount, &fee)
// ...
if status != domain.TransferFailed {
	return nil
}
_, err = adjust(ctx, tx, walletID, amount+fee, id, domain.RefBankRefund)
```

The guard prevents a double refund (`failed` to `failed`), but it allows `succeeded` to `failed`. A fake "reversed" webhook (another bug in the lab lets you forge one) on a transfer that already landed in the bank refunds the wallet, and the money exists twice.

**How to spot it in review.** Draw the state diagram from the PRD, then find every `UPDATE ... SET status`. The guard here describes the one state that's *not* allowed. It should describe the states that *are*.

```go
// allowedFinish lists, for each target status, the statuses a transfer may leave to reach it.
var allowedFinish = map[string][]string{
	domain.TransferSucceeded: {domain.TransferProcessing},
	domain.TransferFailed:    {domain.TransferProcessing},
}

err := tx.QueryRow(ctx, `UPDATE withdrawals SET status = $2, failure_code = $3, updated_at = now()
	WHERE id = $1 AND status = ANY($4) RETURNING wallet_id, amount, fee`,
	id, status, failureCode, allowedFinish[status]).Scan(&walletID, &amount, &fee)
```

A real reversal after success is a different business event: the bank returned the money. It should be its own transition, confirmed against the provider's API, not the same "failed" path.

### The rest of Part 5

| # | Defense | What it misses | Fix | Best caught by |
|---|---|---|---|---|
| #24 | Failed bill payments are refunded automatically | `FinishPayment` doesn't require status `pending`, so repeated "failed" callbacks give repeated refunds | Transition only from `pending`; make the refund idempotent per payment | Custom SAST rule |
| #25 | Early withdrawal from a savings goal costs 1% and needs a PIN | `DELETE /goals/{id}` returns the whole balance with no penalty and no PIN | Deleting a goal goes through the same withdrawal rules; every exit path is a state transition with the same checks | Manual review |
| #26 | A dispute resolves only while `open`; refund up to the claim; resolver is not the requester | A customer reply reopens a resolved dispute, and the refund cap is per resolution, not cumulative | Resolved disputes stay closed (new ticket instead); cap the cumulative refund per transaction | Manual review |
| #27 | Subscription refund within 24 hours only if unused | "Unused" only counts `delivered` orders, so order with free delivery, cancel before the courier arrives, get a full refund | "Used" means any order that consumed a benefit, whatever its status | Manual review |
| #28 | Risky payment methods need NIB/NPWP and risk team approval; active methods can be paused and resumed | Pause/resume only distinguishes "active" from "not active", so `enabled: true` activates a `pending` or `rejected` method | Resume is allowed only from `paused`; approval is a separate transition | Manual review |

## Part 6: Check, then act (races)

### Deep dive: claiming the same red envelope many times

**Defense:** one share per recipient, the sender can't claim, and shares are taken atomically with `FOR UPDATE SKIP LOCKED`.

```go
claimed, err := l.store.HasClaimed(ctx, a.ID, caller.UserID)
if err != nil {
	return domain.GiftShare{}, err
}
if claimed {
	return domain.GiftShare{}, domain.ErrAlreadyClaimed
}
share, err := l.store.TakeShare(ctx, a.ID, caller.UserID, now)
```

```sql
UPDATE gift_shares SET claimed_by = $2, claimed_at = $3
WHERE id = (SELECT id FROM gift_shares
            WHERE gift_id = $1 AND claimed_by IS NULL
            ORDER BY idx LIMIT 1 FOR UPDATE SKIP LOCKED)
```

`TakeShare` really is atomic: two requests never get the *same* share. But "has this user already claimed" is a separate read. Send 20 claims from one account at the same time: all 20 see `claimed = false`, and each takes a *different* share. The row lock protects the share, not the rule "one share per user".

**How to spot it in review.** Any rule of the form "at most N per user" that is checked with a `SELECT` and then enforced with a separate `INSERT` or `UPDATE` is a race. Ask where the database itself enforces the rule. If the answer is "nowhere", it's a finding.

The fix is to let the database enforce the rule:

```sql
CREATE UNIQUE INDEX gift_shares_one_per_user
    ON gift_shares (gift_id, claimed_by)
    WHERE claimed_by IS NOT NULL;
```

Then `TakeShare` maps a unique violation (`23505`) to `ErrAlreadyClaimed`. `HasClaimed` can stay as a fast path for a friendly error, but it's no longer the control.

### The rest of Part 6

| # | Defense | What it misses | Fix | Best caught by |
|---|---|---|---|---|
| #29 | Idempotency key plus an atomic balance update | The key is scoped per `X-Device-ID` and the balance is checked before the transaction, so parallel requests with different device IDs double-spend | Scope the idempotency key to the user; check the balance inside the update (`WHERE balance >= $amount`) | Manual review |
| #30 | Claim limit per user and a voucher quota | Both are counted in the app, then inserted with no lock or constraint, so parallel claims go past both | Unique constraint per (voucher, user); quota decremented with `UPDATE ... WHERE remaining > 0` | Manual review |
| #31 | Auto-debit runs once a day (`last_run`) | No row lock or leader election, and production runs 3 replicas, so each replica pays | `SELECT ... FOR UPDATE SKIP LOCKED` per job, or a unique (autodebit, date) run record | Deployment config review |
| #32 | A price quote is valid for 30 seconds, bound to the user and the side | The quote isn't consumed on use, so one buy quote is reused, locking the price just before a market move | Mark the quote used in the same transaction as the order | Manual review |

## Part 7: The key identifies the wrong thing

A limit or lookup is keyed on something the attacker can vary, or on a narrower thing than the rule is about.

| # | Defense | What it misses | Fix | Best caught by |
|---|---|---|---|---|
| #33 | A voucher is claimed once per buyer (primary key `code + user`) | Lookup is case-insensitive (`lower(code)`), but the claim stores the code as typed, so `HEMAT20`, `hemat20` and `Hemat20` are three claims | Canonicalize once, at the boundary, and store only the canonical form | Custom SAST rule |
| #34 | Flash sale: quota, per-buyer limit, atomic transaction | The per-buyer limit is counted per SKU, but the campaign is per product, so buy the maximum of every variant | Count the limit on the same entity the campaign is defined on | Manual review |
| #35 | Paying a bill needs your own unexpired inquiry | `sku` and `customer_no` in the payment aren't matched to the inquiry, so a small bill's inquiry pays someone else's large bill | Payment carries only the inquiry ID; everything else is read from the inquiry | Custom SAST rule |
| #36 | Bill check is limited to 5 per hour | The throttle key is (user, number), not user, so you can harvest customer names for electricity and BPJS numbers | Throttle per user (and per device/IP) across all numbers | Manual review |
| #37 | 6-digit cash-out code, 5 failures per outlet per 10 minutes | The throttle key uses the outlet name from the request body, so an agent rotates `outlet` and brute-forces other customers' codes | Key on the authenticated agent ID; lock the code after N failures overall | Custom SAST rule |
| #38 | 60-second cooldown on OTP resend | The cooldown only exists in the UI | Enforce the cooldown on the server | Manual review |
| #39 | Orders after the 13:00 WIB cut-off get the next day's NAV | The clock is the container's UTC time, so the real cut-off is 20:00 WIB, after today's NAV is published at 17:00 (late trading) | Business rules use an explicit business time zone, never the host clock | Custom SAST rule |

## Where an AI agent fits

Manual review doesn't scale well. It's slow, it depends on who's reviewing, and it usually happens once, right before release. That's where I think AI coding agents are actually useful for shifting left. Not as another scanner, but as a reviewer that can read the code against the business rules at every step, not only at the end.

Here is how I'd put an agent into the same gates:

| Phase | What the agent does | What a person still does |
|---|---|---|
| 1. PRD | Reads the requirement and drafts abuse cases ("what if `recipient` holds two addresses?", "what if `fee` is negative?") | Decides which abuse cases matter and turns them into security requirements |
| 2. Design | Drafts a STRIDE table from the DFD and the API contract, and lists which fields in each request the server should own | Sets the risk ratings and approves the threat model |
| 3. Build / PR | Reviews the diff against the threat model and the checklist below: shared DTOs, unbounded numbers, status guards written as a blocklist, read-then-write rules | Reads the agent's findings and confirms or rejects each one |
| 4. CI | Triages SAST output: is the flagged code reachable, is it new in this branch, is it a known false positive | Owns the gate: what blocks a merge and what only notifies |
| 9. Release review | Writes the PoC request for each abuse case, runs it against dev, and drafts a custom Semgrep rule when a confirmed bug has a regular shape | Verifies the PoC, reviews the rule, signs off the release |

The last row is the one I care about most. The statement email bug became a Semgrep rule after a person found it. An agent makes that step cheap enough to do for every confirmed finding, so the pipeline keeps learning.

I tried this while writing this post. I had an AI coding agent read the handlers for the deep dives with me, pulling the vulnerable code and checking each claim against the repo. On the negative fee handler it pointed out something I hadn't planted on purpose: `Amount` has no upper bound, so `in.Amount + fee` can overflow `int64`. That's the kind of thing a second reader catches. It's also why that overflow is marked "haven't tested yet" above: the agent gave me a hypothesis, not a confirmed bug.

That distinction is the important part. What I'd keep in mind when using an agent for security review:

- **Its findings are hypotheses.** It reasons about code without running it. Every finding needs a PoC or a person to confirm it before it goes in a report or blocks a merge.
- **It isn't consistent.** The same code reviewed twice can give different findings. Use it to widen coverage, not as a pass/fail gate.
- **It can be confidently wrong,** in both directions: flagging safe code, or explaining why vulnerable code is fine. Business logic is exactly where it needs the PRD and the threat model as context, or it will guess.
- **The code it reads is untrusted input.** A comment in a PR can carry instructions for the agent. Give a review agent read-only access, no secrets and no push rights.
- **It doesn't own the business rule.** It can ask "who owns this field?", but only the team knows the answer. The rules still have to be written down somewhere the agent can read.

So the split I'd use: tools for known patterns and known CVEs, an agent for a fast first read of logic on every change, and a person for the rules, the risk calls and the final sign-off.

## My secure code review checklist

The automated gates run on every change. The manual review runs on changes that touch money, identity, permissions or state, and it starts from the PRD and the threat model, not from the diff. These are the questions I ask, each one taken from the bugs above:

1. **Who owns each field?** For every request field, including nested ones, is the value the client's to decide? Prices, fees, roles, levels, statuses and timestamps almost never are.
2. **Is there one DTO per endpoint, decoded strictly?** Shared request structs and silently dropped unknown fields are how mass assignment gets in.
3. **Does each number have both bounds?** `> 0` and a maximum, on every nested quantity too, and validated in the domain so CSV imports and gRPC go through the same check.
4. **Are state transitions an allowlist?** "From which states may this move?", not "which state is forbidden?".
5. **Is each rule enforced where a race can't get around it?** Uniqueness and quotas belong in the database, not in a read-then-write.
6. **Is every limit keyed on the thing the rule is about?** The authenticated user, the canonical code, the product rather than the SKU.
7. **Does the response have its own DTO?** If the UI masks it, the API shouldn't send it.
8. **Was every abuse case from the threat model tested?** That's how the statement email bug was found.
9. **Can the finding become a rule?** If the pattern is regular, write the Semgrep rule as part of the fix, so the next one is caught in CI instead of in review.

## Wrapping up

SAST, SCA, secret scanning, container scanning and DAST are worth running on every change. On the statement email feature they caught a base image with 3 Critical CVEs that I would have shipped otherwise. But they answer "is there a known dangerous pattern or a known CVE?", and BOPLA and business logic bugs are neither. A `200 OK` with a negative fee looks like success to every tool in the pipeline.

That's the job of the manual secure code review before release: read the change against the business rules, test the abuse cases, and turn whatever you find into a rule so the pipeline catches it next time.

So for me, shift left means three things, not one: security requirements and abuse cases in the PRD, a threat model in design, and a code review that feeds new rules back into CI. The scanners are the part that's easy to buy. The rest is the part that actually caught the bug, and it's the part an AI agent can help with most: not by replacing the reviewer, but by making a careful first read cheap enough to happen on every change.

## Further reading

- Julian Cohen, [Product Security Framework](https://hockeyinjune.medium.com/product-security-14127b5838ba)
- Astha Singhal, [Scaling Appsec at Netflix](https://netflixtechblog.medium.com/scaling-appsec-at-netflix-6a13d7ab6043)
- Alex Smolen, [Scalable threat modeling](https://alsmola.medium.com/scalable-threat-modeling-1189c519d54b)
- [How to "Shift-Left" SAST scans (Semgrep as an example)](https://medium.com/appsec-untangled/how-to-shift-left-sast-scans-semgrep-as-an-example-56f4428c31d3)
- [AI Security Review Fails in Practice](https://medium.com/@gadi_50049/ai-security-review-fails-in-practice-an-analysis-of-opus-4-6-87af7486efa3)
- OWASP, [API Security Top 10 (2023)](https://owasp.org/API-Security/editions/2023/en/0x11-t10/)
{% endraw %}
