---
title: "Response Manipulation Leads to Privilege Escalation in Supplier Registration Portal"
excerpt: "A low-privileged supplier account could reach the internal \"invite prospect supplier\" feature, invite any email address and mint temporary credentials for the registration workflow and E-Tender portal."
link: https://0xksadev.medium.com/response-manipulation-leads-to-privilege-escalation-in-supplier-registration-portal-4d66a0d2f603
categories:
  - bug-bounty
tags:
  - access-control
  - privilege-escalation
  - api-security
toc: true
toc_label: "On this page"
---

A low-privileged supplier account could reach the internal "invite prospect supplier" feature, invite any email address and mint temporary credentials for the registration workflow and E-Tender portal.

## TL;DR

On a supplier registration portal (target redacted), a supplier-level account with `role_ids: [3]` could
call the invitation endpoint that is meant for internal supplier-management or procurement staff.
The server did not check the caller's role, so the account could send an invitation to an arbitrary
email address and receive working temporary credentials. That bypasses the registration approval
process and lets an outside user introduce new supplier identities into the supply chain.

## What the write-up covers

- **Background**: the portal's modules (self registration, supplier registration, supplier master,
  pre-qualification) and the role of the test account.
- **The finding**: how the "Invite Prospect Supplier / Mapping New Supplier" action was reachable
  from a supplier account, and the request that completed the flow end to end.
- **Root cause**: authorization enforced only in the UI, with no server-side role check on
  `POST /func/api/[REDACTED]/invitation/send`.
- **Impact**: unapproved supplier accounts with access to the registration workflow and E-Tender.
- **Remediation**: server-side RBAC on every sensitive endpoint, an approval step for invitations,
  and audit logging for supplier creation.

[Read the full write-up on Medium](https://0xksadev.medium.com/response-manipulation-leads-to-privilege-escalation-in-supplier-registration-portal-4d66a0d2f603){: .btn .btn--primary}
