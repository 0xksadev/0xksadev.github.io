---
title: "Account Takeover by Linking OAuth Account to an Already-Registered Phone Number"
redirect_from:
  - /blog/oauth-account-takeover-registered-phone-number/
excerpt: "After Google sign-in, phone verification accepted a number that already belonged to another user. How that gap in OAuth onboarding turned into account takeover."
categories:
  - bug-bounty
tags:
  - oauth
  - account-takeover
  - bypass-verification
toc: true
toc_label: "On this page"
---

{% raw %}
## Background

OAuth (Open Authorization) is a widely adopted open standard for authorization that allows third-party applications to access user resources without exposing their credentials. It provides a secure method for users to grant limited access to their data on one service to another service without sharing passwords. OAuth is commonly used in web applications and mobile apps, enabling users to authenticate with their accounts on platforms like Google, Facebook, or Twitter without needing to create new credentials for each service.

Despite its widespread use, improper implementation of OAuth can introduce serious security vulnerabilities, particularly when combined with weak verification mechanisms. A common issue arises when OAuth is misconfigured, allowing attackers to bypass verification steps, such as phone number validation or OTP checks, which are typically implemented as part of the authentication process. These vulnerabilities can lead to account takeover (ATO), allowing malicious actors to access sensitive user data, perform fraudulent activities, or hijack accounts.

Understanding and addressing these misconfigurations is crucial to securing OAuth-based authentication systems and protecting users from the growing threat of account takeover. Proper configuration, robust verification mechanisms, and strong multi-factor authentication are essential to mitigate these risks and maintain secure user access.

### How Bypass Verification in OAuth Flaws Can Lead to Account Takeover

OAuth misconfigurations are a serious threat to account security, often leading to account takeover (ATO). These flaws can bypass critical verification processes, making it easier for attackers to gain unauthorized access to accounts. A common vulnerability arises when OAuth authentication is paired with insecure verification methods like phone number validation or OTP checks.

In a typical OAuth flow, after granting permission to a third-party application, an access token is issued to authenticate the user. OAuth is often paired with verification processes, such as sending a one-time password (OTP) or requiring phone number validation, as an added layer of security. However, OAuth misconfigurations can allow attackers to bypass these steps in the following ways:

### 1. Bypass Verification During OAuth Flow

In certain misconfigured OAuth systems, after users authenticate, the system may fail to correctly associate the phone number or the chosen verification method with the authenticated user. As a result, attackers can manipulate the verification process by associating their own phone number with the target account. This allows them to receive OTPs or complete verification steps meant for the legitimate user.

### 2. Unrestricted Verification Settings

Some OAuth implementations do not strictly enforce validation during the verification process. If an attacker can modify their phone number or bypass the OTP check, the system may fail to validate whether the phone number or other verification factor belongs to the original authenticated user. This creates an opportunity for the attacker to hijack the verification process and gain access to the account.

### Impact

The impact of such vulnerabilities is significant. By bypassing critical verification steps, attackers can take control of user accounts without needing to know the credentials. This is particularly dangerous for sensitive accounts (such as email, financial services, or social media) where personal information, transactions, or sensitive communication may be exposed. For instance, an attacker exploiting these verification flaws could gain unauthorized access to a user’s account, change settings, steal personal information, or even engage in fraudulent activities. Without secure verification in place, these accounts become easy targets for takeover with minimal effort from attackers.

### Discovery

Last month, I discovered a vulnerability in the OAuth configuration of a private company’s system that allowed attackers to exploit a flaw in the OAuth setup. This vulnerability resulted in account takeover by simply verifying a phone number that was already associated with another account. This flaw enabled an attacker to use a phone number, already registered to another user, to register and verify a new account without any additional verification steps.

### Proof Of Concept

1\. I begin by logging into the application using the already registered “kpi” account, which has a complete profile and an associated phone number.

<figure><img src="/assets/images/posts/310e7aae5fa9/01.png" alt="" loading="lazy"></figure>

Proof Of Concept : 1

2\. I open a new tab in the browser and navigate to the login page of the application. I select the option to log in using Google (OAuth login).

<figure><img src="/assets/images/posts/310e7aae5fa9/02.png" alt="" loading="lazy"></figure>

Proof Of Concept : 2

3\. It will later redirect to the page [https://accounts.google.com/o/oauth2/auth/oauthcoosexxxxxxxxxxxxxxxxxxx](https://accounts.google.com/o/oauth2/auth/oauthcoosexxxxxxxxxxxxxxxxxxx). On the login page, two email options are displayed:

- **Email 1:** kpixxxxxxx@gmail.com (which is already registered with the "kpi" account)
- **Email 2:** pentestxxxxxxx@gmail.com (which is not registered).

<figure><img src="/assets/images/posts/310e7aae5fa9/03.png" alt="" loading="lazy"></figure>

Proof Of Concept : 3

4\. I attempt to log in with the unregistered email (pentestxxxxxxx@gmail.com) and am redirected to the OTP verification page.

<figure><img src="/assets/images/posts/310e7aae5fa9/04.png" alt="" loading="lazy"></figure>

Proof Of Concept : 4

5\. On the OTP verification page, I am prompted to enter a phone number.

<figure><img src="/assets/images/posts/310e7aae5fa9/05.png" alt="" loading="lazy"></figure>

Proof Of Concept : 5

6\. Instead of entering my own phone number, I enter the phone number that is already associated with the “kpi” account.

<figure><img src="/assets/images/posts/310e7aae5fa9/06.png" alt="" loading="lazy"></figure>

Proof Of Concept : 6

7\. The system sends an OTP to the phone number that is already linked to the “kpi” account.

<figure><img src="/assets/images/posts/310e7aae5fa9/07.png" alt="" loading="lazy"></figure>

Proof Of Concept : 7

8\. The OTP is successfully received in WhatsApp on the phone number associated with the “kpi” account.

<figure><img src="/assets/images/posts/310e7aae5fa9/08.png" alt="" loading="lazy"></figure>

Proof Of Concept : 8

9\. I enter the OTP and successfully log in to the pentestxxxxxxx@gmail.com account, even though this account was not registered before.

<figure><img src="/assets/images/posts/310e7aae5fa9/09.png" alt="" loading="lazy"></figure>

Proof Of Concept : 9

10\. After logging in, I can see that the pentestxxxxxxx account is now associated with the same phone number as the "kpi" account, resulting in account takeover.

<figure><img src="/assets/images/posts/310e7aae5fa9/10.png" alt="" loading="lazy"></figure>

Proof Of Concept : 10

## Mitigate

### 1. Strict OAuth Configuration and Validation

- **Restrict Redirect URIs:** Ensure that the OAuth implementation strictly enforces the correct redirect URIs to prevent attackers from hijacking the flow. The redirect URI should always be validated on the server side to avoid redirection to malicious endpoints.
- **Limit OAuth Scopes:** Limit the permissions granted by OAuth to only the essential ones. Avoid requesting excessive access that could lead to unnecessary exposure of user data.

### 2. Implement Proper Verification Process

- **Phone Number and OTP Validation:** During the OAuth authentication process, ensure that phone number verification is linked directly to the user and cannot be manipulated. Always validate that the phone number associated with the account matches the one used for verification.
- **OTP Expiry and Revalidation:** Ensure OTPs are time-sensitive and have strict expiration times. Revalidate the user’s identity after a set period of inactivity or after any changes to sensitive account settings, such as the phone number.

### 3. Enforce Strong Multi-Factor Authentication (MFA)

- **Use MFA Beyond OTPs:** Instead of relying solely on OTPs sent to phone numbers, consider implementing additional multi-factor authentication mechanisms, such as authentication apps (Google Authenticator, Authy) or hardware tokens (YubiKey), to prevent bypass.
- **Force MFA for Sensitive Actions:** Enforce MFA for high-risk actions such as changing account settings, transferring funds, or accessing sensitive data.

## References

- [Two-Factor Authentication Misconfiguration Bypass | Black Duck Blog](https://www.blackduck.com/blog/two-factor-authentication-misconfiguration-bypass.html)
- [Shopify disclosed on HackerOne: Misconfiguration in Two Factor...](https://hackerone.com/reports/178293)

## Conclusion

OAuth misconfigurations and insecure verification mechanisms present significant vulnerabilities that can lead to account takeover (ATO) attacks. When OAuth is not properly implemented, it allows attackers to bypass critical verification steps, such as phone number validation or OTP checks, enabling unauthorized access to sensitive accounts. By enforcing strict OAuth configurations, implementing robust verification processes, and utilizing strong multi-factor authentication (MFA), these risks can be significantly mitigated. Additionally, securing session management and educating users about security best practices further strengthens defenses against account takeover attempts. As OAuth continues to be a widely used authentication method, ensuring its secure implementation is crucial to protecting user data and preventing unauthorized access.
{% endraw %}
