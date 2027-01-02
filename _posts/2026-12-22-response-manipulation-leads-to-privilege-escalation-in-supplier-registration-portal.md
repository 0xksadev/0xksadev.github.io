---
title: "Response Manipulation Leads to Privilege Escalation in Supplier Registration Portal"
redirect_from:
  - /blog/response-manipulation-privilege-escalation-supplier-portal/
excerpt: "A low-privileged supplier account could reach the internal \"invite prospect supplier\" feature, invite any email address and mint temporary credentials for the registration workflow and E-Tender portal."
categories:
  - bug-bounty
tags:
  - access-control
  - privilege-escalation
  - api-security
toc: true
toc_label: "On this page"
---

{% raw %}
## TL;DR

A low-privileged supplier account (role_ids: [3]) on the Supplier Registration Portal of **redacted.com** was able to access and invoke the **"Invite Prospect Supplier / Mapping New Supplier"** feature. By calling POST /func/api/[REDACTED]/invitation/send, the account could send a supplier invitation to an arbitrary email address and issue a temporary account with credentials that granted access to the supplier registration workflow and the E-Tender portal.

The server did not enforce proper authorization on the invitation endpoint. The result is a broken access control / privilege escalation issue that allows an external supplier-level user to perform a function intended for internal supplier-management or procurement roles, effectively bypassing the registration approval process.

## Introduction

Supplier registration portals usually sit at the boundary between an organization and its third parties. Every account that can create, invite, or map a supplier is effectively a gatekeeper for the supply chain if an attacker can control that gate, they can introduce arbitrary supplier identities into the system.

While testing the Supplier Registration Portal on **redacted.com**, I noticed that a low-privileged supplier account had access to the **Supplier Registration** menu and the **“Invite Prospect Supplier / Mapping New Supplier”** action. Normally, this functionality should be restricted to internal supplier-management users. Instead, the account was able to complete the invitation flow end-to-end: sending an invitation email to an arbitrary address, receiving generated temporary credentials, and logging in with that newly created account.

This write-up describes the discovery, the reproduction steps, the root cause, the impact, and the recommended remediation.

## Background

The target is a supplier portal hosted at supplier.redacted.com with an accompanying E-Tender application at supplier-tender.redacted.com.

The portal exposes several modules, including:

- **Self Registration**
- **Supplier Registration**
- **Supplier Master**
- **Supplier Data Request**
- **Pre Qualification**

The test account was a supplier-level account (user_XXXXXX) with role_ids: [3] in the login response. This is a low-privilege role, not an internal administrator or supplier-management role.

Despite that role, the dashboard rendered the **Invite Prospect Supplier / Mapping New Supplier** action the same action that should be reserved for privileged users who manage supplier invitations.

## The Finding

The invitation feature performs two sensitive actions:

**1.** It sends a supplier registration invitation to an email address supplied by the caller.

**2.** It generates **temporary credentials** for the invited supplier, which can then be used to log in to the portal.

The endpoint responsible is:

```http
POST /func/api/[REDACTED]/invitation/send
```

The server accepted this request from the low-privileged supplier session and returned a successful response. No server-side authorization check verified that the caller had the role or permission required to invite or map new suppliers.

After the invitation was sent, the target mailbox received an email from the portal’s system sender containing a temporary username and password. Logging in with those credentials produced a valid supplier registration session with access to:

- **Registration Form**
- **[REDACTED] Supplier E-Tender**

This is the privilege escalation: a low-privileged supplier user could create and control a new account that entered the registration and E-Tender workflow.

## Steps to Reproduce

**1.** Log in to supplier.redacted.com using the low-privileged supplier account user_XXXXXX (password [REDACTED]).

**2.** Observe the authentication response. The account has only role ID 3, confirming that it is not an administrative or supplier-management role.

```json
{
  "status": "Success",
  "code": 200,
  "message": "Success",
  "data": {
    "username": "user_XXXXXX",
    "role_ids": [3],
    "dataareaid": "0000",
    "email": "user@redacted.com",
    "user_id": 0,
    "user_nob_id": 7
  },
  "total": 1
}
```

**3.** On the dashboard, note that the **Invite Prospect Supplier / Mapping New Supplier** action is available to this account.

**4.** Open the invitation dialog and fill in the required fields:

- Legal Subject: PT
- Company Name: TEST-PRIVILEGE
- Identity Type: XXX
- Identity Number: [REDACTED]
- PIC Name: test-privilege
- Email Supplier: attacker@redacted.com

**5.** Intercept the request sent when clicking **Send Invitation**. The request is:

```http
POST /func/api/[REDACTED]/invitation/send HTTP/1.1
Host: supplier.redacted.com
Content-Type: application/json
Cookie: [REDACTED]
```

```json
{
  "legal_entity_id": 1,
  "company_name": "TEST-PRIVILEGE",
  "pic_name": "test-privilege",
  "pic_email_address": "attacker@redacted.com",
  "pic_identity_type": 1,
  "pic_identity_num": "[REDACTED]"
}
```

The server responds with success:

```json
{
  "status": "Success",
  "code": 200,
  "message": "Success",
  "data": null,
  "total": 1
}
```

**6.** Check the invited mailbox. The portal sends an invitation email containing temporary login credentials:

```
Subject: Invitation to Register as [REDACTED] Group Supplier
Temporary Username: temp_XXXXX
Password: [REDACTED]
```

**7.** Log in to the portal using the temporary account. The new account successfully reaches the registration dashboard.

**8.** Open the E-Tender module. The newly created account can access the E-Tender invitation page.

As a result, a low-privileged supplier account can create additional supplier accounts and place them into the registration and E-Tender workflow without approval from a privileged supplier-management user.

## Root Cause

The core issue is **missing server-side authorization on the invitation endpoint** combined with excessive privileges exposed to a low-privileged role.

Specifically:

- POST /func/api/[REDACTED]/invitation/send did not verify that the authenticated user held the permission or role required to invite or map new suppliers.
- The frontend rendered the privileged **Invite Prospect Supplier / Mapping New Supplier** action for an account with role_ids: [3].
- The invite flow generated usable temporary credentials and delivered them by email without requiring an approval step from a supplier-management role.

**Relevant weaknesses:**

- CWE-269: Improper Privilege Management
- CWE-862: Missing Authorization
- CWE-285: Improper Authorization
- CWE-639: Authorization Bypass Through User-Controlled Key

## Impact

An attacker with a low-privileged supplier account can:

- Send supplier invitations to arbitrary email addresses from the trusted portal sender.
- Create temporary supplier accounts and enter the registration workflow without privileged approval.
- Access the E-Tender portal with the newly created account.
- Introduce arbitrary supplier identities into the supplier ecosystem, undermining supplier due-diligence and registration controls.
- Use legitimate-looking invitation emails for social engineering or phishing against third parties.

## Remediation

1\. **Enforce server-side RBAC** on POST /func/api/[REDACTED]/invitation/send. Only users with an explicit supplier-management or procurement permission should be allowed to invoke it.

**2.** **Restrict menu visibility by role** on the frontend as a defense-in-depth measure, but never rely on it as the only control.

**3.** **Validate tenant and entity scope** ensure legal_entity_id and any related identifiers are checked against the caller's permitted scope.

**4.** **Add an approval workflow** before an invitation is issued or mapped to a new supplier.

**5.** **Bind temporary credentials to the invited email address** with a short expiry, one-time use, and a secure activation flow.

**6.** **Audit existing records** for invitations created by low-privileged accounts and review their legitimacy.

**7.** **Log and monitor** invitation events with actor, role, target email, and entity context; add rate limiting and alerting for unusual invitation activity.

**8.** **Add automated authorization tests** covering every privileged endpoint from each role.

## Conclusion

The supplier registration portal’s invitation function was exposed to a low-privileged supplier account without server-side authorization checks. A user with only role_ids: [3] could invite an arbitrary email, receive temporary credentials, and enter the registration and E-Tender workflows.

The takeaway is simple: every privileged action must be authorized on the server, not hidden in the interface. Supplier registration is a sensitive supply-chain gate, and access to it should be treated as a privileged capability.
{% endraw %}
