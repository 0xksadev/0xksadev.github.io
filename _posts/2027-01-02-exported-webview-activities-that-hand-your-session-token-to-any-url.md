---
title: "Exported WebView Activities That Hand Your Session Token to Any URL"
redirect_from:
  - /blog/exported-webview-session-token-leak/
date: 2027-01-02 09:00:00 +0700
excerpt: "Three exported activities in a healthcare Android app loaded whatever URL another app sent them, and one of them added the user's session token to that URL first. The token also stayed in the WebView cache after the session ended."
categories:
  - pentesting
tags:
  - android
  - mobile
  - webview
  - deep-link
toc: true
toc_label: "On this page"
---

{% raw %}
This write-up comes from a mobile pentest of a healthcare Android app. I'll call it "redacted", with package `com.redacted.app`. I've also renamed the activities and extras below, but the logic is exactly what I found.

Short version: three activities are `exported="true"`, take a URL from the incoming `Intent`, and load it into a WebView with JavaScript on. Nothing checks the scheme or host. One of them can be reached with a normal deep link and will load any URL. Another one adds the user's live session token and user ID to the URL before loading it. And because the token travels in the URL, it also ends up in plaintext in the WebView cache.

## How the app uses WebViews

The app is used to book appointments and check-ups, see lab results, and order home services. A lot of those screens are just a native toolbar with a WebView underneath that loads a page from the company's website.

I pulled the APK from Google Play and decompiled it with `jadx` and `apktool`. For dynamic testing I used a rooted Android 13 device and my own test account. One thing to mention: on the device I ran a re-signed build with a network config that trusts user CAs, so I could proxy traffic. The app code and component manifest are the same as the Play version.

A bit of background in case you haven't looked at this before. An activity with `android:exported="true"` can be started by any other app on the device. If it reads something from the `Intent` and trusts it, that input is controlled by whoever sent the intent. WebViews are where this usually hurts, because `webView.loadUrl(intent.getStringExtra("url"))` means any app can open its own page inside your app, with your toolbar and JavaScript enabled.

## Finding the sinks

I grepped the decompiled code for `loadUrl(` and compared the results against the manifest. Three exported activities load a URL taken from an extra:

| Activity (renamed) | Extra | What happens |
|---|---|---|
| `HomeServiceActivity` | `url` | token + user ID appended, then `loadUrl` |
| `CheckupActivity` | `URL` | token + user ID appended, or loaded as-is when `is_detail=true` |
| `AiBookingActivity` | `webview_url` | token + user ID appended, then `loadUrl` |

All three have `android:permission=""`, and none of them check who the caller is.

The helper that adds the token is the same everywhere:

```java
// HomeServiceActivity.java
String url = write(
    getIntent().getStringExtra("url"),
    prefs.get("token"),
    prefs.get("user_id"),
    lang);
webView.loadUrl(url);

String write(String base, String token, String userId, String lang) {
    return base + "token=" + token + "&userId=" + userId + "&os=android&l=" + lang;
}
```

And the WebView settings don't help:

```java
settings.setJavaScriptEnabled(true);
settings.setJavaScriptCanOpenWindowsAutomatically(true);
settings.setDomStorageEnabled(true);
if (Build.VERSION.SDK_INT >= 30) settings.setAllowFileAccess(true);
```

`shouldOverrideUrlLoading` only handles `tel:`, `whatsapp:` and `http:`. Everything else gets loaded in the WebView.

## Loading any URL through a deep link (no root)

`CheckupActivity` handles the deep link `redacted://checkup`. Simplified, it does this:

```java
String url = getIntent().getStringExtra("URL");

if (!intent.getBooleanExtra("is_detail", false)) {
    if (openedFromDeepLink) { handleDeepLink(); return; }
    webView.loadUrl(write(url, token, userId, lang));
    return;
}
// is_detail == true: load the caller's URL as-is
webView.loadUrl(url);
```

So if you send the deep link with `is_detail=true` and a `URL` extra, the URL goes straight into `loadUrl`:

```bash
adb shell am start -a android.intent.action.VIEW \
  -c android.intent.category.BROWSABLE \
  -d 'redacted://checkup' \
  --es URL 'http://192.168.18.35:8899/mcu?' \
  --ez is_detail true
```

The WebView tried to open my URL:

<figure><img src="/assets/images/posts/exported-webview-token-leak/01.png" alt="WebView trying to load the attacker URL, blocked only by cleartext policy" loading="lazy"><figcaption>My URL made it into the WebView. It only failed because my listener was plain HTTP.</figcaption></figure>

The `ERR_CLEARTEXT_NOT_PERMITTED` error comes from the network policy, not from any URL check. The app took the URL and passed it on; an attacker would just use an `https://` page. I got the same result from a small helper app with no permissions, so this doesn't need root or adb. What I didn't do is show a full attacker page rendering over HTTPS.

## Getting the session token

`HomeServiceActivity` adds the token whenever the intent has no data URI. I didn't want to send a real token over the network, so I pointed it at a local HTML file that just prints its own URL:

```html
<h2>token sink PoC</h2>
<div id=x>pending</div>
<script>document.getElementById("x").innerText = location.href</script>
```

```bash
adb shell 'su -c "am start -n com.redacted.app/.HomeServiceActivity \
  --es url file:///data/data/com.redacted.app/files/poc.html?"'
```

The page printed:

```
file:///data/data/com.redacted.app/files/poc.html?token=<REDACTED_JWT>&userId=<REDACTED>&os=android&l=en
```

<figure><img src="/assets/images/posts/exported-webview-token-leak/02.png" alt="PoC page printing its URL, which now contains the session token" loading="lazy"><figcaption>The activity added the real JWT to the URL I gave it (token redacted).</figcaption></figure>

That's the actual session JWT of the logged-in account (HS256, about three months left before expiry when I tested), and it works against the app's API. Swap the local file for an `https://attacker` URL and the token and user ID show up in the attacker's server logs.

There's a catch I should be upfront about. On my test phone, the ROM blocked a normal app from sending an explicit intent without a data URI. It looks like an OEM backport of Android 16's "Safer Intents" check. So for this part I started the activity as root. On stock Android 15 and older, and on Android 16 when the app hasn't opted in with `intentMatchingFlags` (this one hasn't), a normal app can start an exported activity like this without matching an intent filter. I'm going by how Android works and by the code here. I didn't re-test it from a normal app on a stock device. Either way, the OS check is just something that happened to protect my device. It's not a fix in the app.

## file:// also works

With `setAllowFileAccess(true)` on API 30+, the same WebView will render files from the app's private folder:

<figure><img src="/assets/images/posts/exported-webview-token-leak/03.png" alt="file:// page rendered inside the app's WebView with token and user ID appended" loading="lazy"><figcaption>A <code>file://</code> page from the app's sandbox, rendered in the WebView.</figcaption></figure>

I don't want to oversell this part. An attacker app can't drop files into another app's sandbox (I put mine there as root), and the settings needed to read other local files from a `file://` page are off. It's still a setting that shouldn't be on, but it's a hardening issue, not an exploit.

For comparison, `CheckupActivity` doesn't turn on file access, and the same URL gets refused there:

<figure><img src="/assets/images/posts/exported-webview-token-leak/04.png" alt="Control: another activity refuses the same file:// URL with ERR_ACCESS_DENIED" loading="lazy"><figcaption>Same URL, <code>ERR_ACCESS_DENIED</code> where file access is off.</figcaption></figure>

## The token stays in the WebView cache

Putting the token in the URL has another side effect: Chromium's disk cache saves the full request URL in plaintext. Look at the app in the screenshot below. It's on the home screen saying "Hi Guest", so no one is logged in.

<figure><img src="/assets/images/posts/exported-webview-token-leak/05.png" alt="Root shell in the app data directory; the app itself shows a guest session" loading="lazy"><figcaption>Root shell in the app's data folder while the app is in a guest session (package name and app UI redacted).</figcaption></figure>

Searching the cache files for JWTs still found two tokens:

```bash
cd "/data/data/com.redacted.app/cache/WebView/Default/HTTP Cache/Cache_Data"
strings * | grep -oE 'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+' | sort -u
```

Both belong to the same user, and the payload has the user ID, phone number and patient ID. There's no `jti`:

```json
{"user":{"userID":<redacted>,"phoneNumber":"<redacted>","patientId":"<redacted>"},"iat":1796961378,"exp":1805601378}
{"user":{"userID":<redacted>,"phoneNumber":"<redacted>","patientId":"<redacted>"},"iat":1796307084,"exp":1804947084}
```

<figure><img src="/assets/images/posts/exported-webview-token-leak/06.png" alt="Two JWTs extracted from the WebView cache and their decoded payloads" loading="lazy"><figcaption>Two real session JWTs from the WebView cache and their payloads (tokens and personal data redacted).</figcaption></figure>

One was issued on 3 December and the other on 11 December, each valid for 100 days, so until March 2027. Earlier that same day I ran a read-only request against the API with each token, and both came back `200 OK`, even the older one that had already been replaced. I didn't screenshot that request, so you'll have to take my word for it.

In the code, logout and the 401 handler only clear the app's encrypted preferences. Nothing calls `WebView.clearCache`, `CookieManager.removeAllCookies` or `WebStorage.deleteAllData`, and there's no call to revoke the token on the server.

What this does and doesn't prove: you need root or forensic access to read the cache, so it's not a remote attack. I also didn't do the full test of pressing Sign Out and then reusing the token. What it does show is that a long-lived token and patient identifiers are still sitting on disk in plaintext after the app session is gone, and that old tokens keep working on the server.

## Impact

- Any app on the device can get the patient's token and user ID sent to its own server, which means access to their appointments, lab results and prescriptions.
- An attacker page runs inside the real app with its toolbar, so a fake login or payment form looks legit.
- With root or forensic access, the token (valid up to 100 days) and the patient's phone number and patient ID can be pulled straight from the cache.

## Fix

1. Set `exported="false"` on activities that are only opened from inside the app, or protect them with a signature permission.
2. Don't put the session token in URLs. Send it in a header, or use a short one-time ticket.
3. Check the scheme and exact host before `loadUrl`, and don't let a flag from the caller like `is_detail` skip that check.
4. Turn off `setAllowFileAccess` and the other file access settings.
5. On logout, clear the WebView cache, cookies and web storage, and revoke the token on the server.

## Wrapping up

None of these pieces look like much on their own: an exported activity, a URL extra, a helper that sticks the token onto a link. Put them together and any app on the phone can walk away with a patient's session token.

If you test Android apps, it's worth listing every exported activity that calls `loadUrl` and checking what gets added to the URL before it loads.
{% endraw %}
