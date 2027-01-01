---
title: "Error-Based SQL Injection via Registration Form"
excerpt: "One unvalidated field in a sign-up form leaked PostgreSQL errors. From the first single quote to enumerating databases and tables with sqlmap, and how to fix it."
link: https://0xksadev.medium.com/sql-injection-vulnerability-via-registration-form-ccaf7bbddd0b
categories:
  - bug-bounty
tags:
  - sqli
  - injection
  - pentesting
toc: true
toc_label: "On this page"
---

One unvalidated field in a sign-up form leaked PostgreSQL errors. From the first single quote to enumerating databases and tables with sqlmap, and how to fix it.

## Summary

A registration form (target redacted) asked for an NPWPD, a local taxpayer ID, and checked it with a
`POST` request to a validation endpoint. The field was passed into the database query without
validation: a single quote returned a raw SQL error, and a boolean payload changed the response.

## What the write-up covers

- **Scenario**: how the NPWPD check works and where the input ends up.
- **Steps to reproduce**: the normal response, the error triggered by `'`, the boolean test, then
  saving the request from Burp and confirming the injection with sqlmap (tamper scripts included).
- **Impact**: PostgreSQL backend with 3 databases and 34 tables reachable from an unauthenticated form.
- **Mitigation**: parameterized queries / prepared statements, strict input validation for the ID
  format, and generic error messages instead of database errors.

[Read the full write-up on Medium](https://0xksadev.medium.com/sql-injection-vulnerability-via-registration-form-ccaf7bbddd0b){: .btn .btn--primary}
