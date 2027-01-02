---
title: "Session Token Appended to a Server-Supplied URL and Opened in the Browser"
date: 2027-01-02 09:30:00 +0700
excerpt: "A healthcare Android app took a URL from an API response, appended the user's session token and user ID, and opened it with an implicit ACTION_VIEW intent, handing the token to whatever browser or app handled the link."
categories:
  - pentesting
tags:
  - android
  - mobile
  - token-leak
toc: true
toc_label: "On this page"
---

{% raw %}
## TL;DR

In the same healthcare Android app as my [exported WebView write-up](/blog/exported-webview-session-token-leak/) (package `com.redacted.app`), the lab-result screen has a **"book recommendation on web"** button. When tapped, the app:

1. Takes a URL from the API response (`recommendation.url`).
2. Appends `token=<session JWT>&userId=<id>` to it.
3. Opens it with an **implicit** `ACTION_VIEW` intent, so the system browser (or any app that claims the link) gets the full URL.

The app never checks the host. If that URL ever points somewhere other than the company's own site, the session token goes with it. It also ends up in browser history and `Referer` headers.

## 1. Understanding the Feature

After a lab test, the app shows a **Recommended Treatment** screen. It calls a recommendation endpoint and, if the response contains a URL, shows a button that opens the booking page on the web.

<figure><img src="/assets/images/posts/token-in-url-action-view/01.png" alt="Recommended treatment screen with the web booking button" loading="lazy"><figcaption>Recommended treatment screen (labels redacted).</figcaption></figure>

In the decompiled code, the button handler looks like this (names simplified):

```java
String url = recommendation.getUrl();   // from the API response

String full = url
    + "&session_id=" + gaSessionId
    + "&token="  + prefs.get("token")
    + "&userId=" + prefs.get("user_id")
    + "&os=android&l=" + lang;

startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(full)));
```

Two problems stand out:

- **The token goes in the query string.** Anything that sees the URL sees the token.
- **It is an implicit intent.** The URL leaves the app and goes to the browser (or whichever app handles that host), with no host allowlist first.

## 2. Reproducing It

To show the flow end to end without touching the real backend data, I put a local MITM proxy in front of the test device and changed only the recommendation response. The original call returned an error for my test account, so the proxy returned `200 OK` with a `recommendation.url` pointing to a listener on my laptop:

<figure><img src="/assets/images/posts/token-in-url-action-view/02.png" alt="MITM proxy log injecting a 200 response with an attacker recommendation URL" loading="lazy"><figcaption>The proxy injects a recommendation URL pointing to my listener (API host redacted).</figcaption></figure>

The app accepted the response and showed the recommendation. Tapping the button fired an implicit `ACTION_VIEW` intent from the app's UID, which Chrome handled:

<figure><img src="/assets/images/posts/token-in-url-action-view/04.png" alt="logcat showing the injected 200 response and the implicit ACTION_VIEW intent to Chrome" loading="lazy"><figcaption>logcat: the response is accepted, then <code>ACTION_VIEW</code> goes to Chrome.</figcaption></figure>

<figure><img src="/assets/images/posts/token-in-url-action-view/05.png" alt="Chrome opened on the attacker listener URL" loading="lazy"><figcaption>Chrome opens the attacker URL.</figcaption></figure>

The listener received the request with the extra parameters appended:

<figure><img src="/assets/images/posts/token-in-url-action-view/06.png" alt="Attacker listener receiving the URL with token and userId parameters" loading="lazy"><figcaption>The listener receives <code>token=</code> and <code>userId=</code> in the query string.</figcaption></figure>

In this run the test account was logged out, so the values were `token=null&userId=null`. What this shows is the mechanism: the URL format matches the code exactly, and with a logged-in session the same parameters carry the live JWT and user ID that the app reads from its encrypted preferences.

## 3. Why It Matters

To be clear about the preconditions, an attacker needs to influence `recommendation.url`. In my PoC that was a MITM proxy with a user-installed CA, which is a lab setup, not a remote attack. Realistic paths are a compromised or misconfigured backend or CMS entry, or a recommendation URL that legitimately points to a third-party site.

Even when the URL points to the company's own site, the token still leaks in places it should not:

- **Browser history and sync.** The full URL, token included, is saved in Chrome history and can sync to other devices.
- **Referer headers and analytics.** Third-party scripts on the landing page can see the URL.
- **Other apps.** Any app that registers for that host, or that the user picks in the chooser, receives the token.

## 4. Remediation

1. Do not put the session token in URLs. Use a short-lived, single-use ticket that the web page exchanges server-side.
2. Check the host of `recommendation.url` against an allowlist before opening it.
3. Open the page in an in-app WebView or Custom Tab that sends auth in a header, instead of handing the token to an implicit intent.

## Conclusion

This is the same root cause as the WebView bug: the app treats "add the token to the URL" as the normal way to log the user into web pages. Once the token is in a URL, it goes wherever the URL goes.

When reviewing an Android app, search for `"token="` string building next to `startActivity` or `loadUrl`. It is a quick check and it often finds something.

Thanks for reading.
{% endraw %}
