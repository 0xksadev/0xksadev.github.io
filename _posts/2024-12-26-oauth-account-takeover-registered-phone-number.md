---
title: "Account Takeover by Linking OAuth Account to an Already-Registered Phone Number"
excerpt: "After Google sign-in, phone verification accepted a number that already belonged to another user. How that gap in OAuth onboarding turned into account takeover."
link: https://0xksadev.medium.com/bypass-verification-in-oauth-flaw-can-lead-account-takeover-310e7aae5fa9
categories:
  - bug-bounty
tags:
  - oauth
  - account-takeover
  - bypass-verification
toc: true
toc_label: "On this page"
---

After Google sign-in, phone verification accepted a number that already belonged to another user. How that gap in OAuth onboarding turned into account takeover.

## Summary

A private company's app let users sign in with Google and then asked them to verify a phone number.
The verification step did not check whether that number was already tied to another account. The
OTP went to the existing owner's phone, and the new OAuth account ended up linked to the same number,
which opened the way to taking over the account.

## What the write-up covers

- **Background**: how OAuth login is usually paired with phone or OTP verification.
- **The flaw**: verification bypass during the OAuth flow and unrestricted verification settings.
- **Discovery and proof of concept**: the sign-up sequence that led to the takeover.
- **Mitigation**: strict OAuth configuration and validation, a verification step that rejects
  numbers already in use, and strong MFA.

[Read the full write-up on Medium](https://0xksadev.medium.com/bypass-verification-in-oauth-flaw-can-lead-account-takeover-310e7aae5fa9){: .btn .btn--primary}
