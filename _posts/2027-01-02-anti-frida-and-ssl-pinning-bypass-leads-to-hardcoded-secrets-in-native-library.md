---
title: "Anti-Frida and SSL Pinning Bypass Leads to Hardcoded Secrets in Native Library"
redirect_from:
  - /blog/anti-frida-ssl-pinning-bypass-hardcoded-secrets-native-library/
date: 2027-01-02 10:00:00 +0700
excerpt: "A telco Android app had PairIP, a commercial RASP SDK and certificate pinning. Frida in attach mode got past all of it, and the native library behind the app turned out to hold an OAuth client secret, request-signing keys and encryption keys in plain text."
categories:
  - pentesting
tags:
  - android
  - mobile
  - reverse-engineering
  - frida
  - ssl-pinning
toc: true
toc_label: "On this page"
---

{% raw %}
This write-up comes from an authorized mobile pentest of a telco self-care Android app. I'll call it "redacted", with package `com.redacted.app`. Class names, hosts and symbol names below are renamed or shortened, and no secret values are shown. The flow is exactly what I did.

Short version: the app's own Java code is hidden behind PairIP and a commercial RASP SDK, and it pins its TLS certificates. Frida in spawn mode didn't work, but attaching to the running process did, and the RASP only logged that it noticed. Once traffic was going through Burp, I went after the one part of the app that wasn't protected at all: a native library that hands the app its OAuth client secret, request-signing keys and encryption keys straight out of `.rodata`.

## The setup

- Rooted Android 13 phone (KernelSU), my own test account
- Burp Suite as the proxy
- `jadx`, `apktool`, `rabin2`/`r2`, `hbc-decompiler` for static work
- Frida 17 for everything at runtime

## First look: the Java code isn't there

I pulled the APK from Google Play and opened it in `jadx`. The manifest lists plenty of activities under `com.redacted.app`, but the decompiled package only contained `R.java`. The real application class is PairIP's:

```xml
<application android:name="com.pairip.application.Application" ...>
```

PairIP wraps the app's DEX and only decrypts it in memory at runtime. On top of that there's a commercial RASP SDK (native libraries, an isolated service, encrypted config files) that checks for root, hooks and tampering. So from the APK alone, I could read the third-party SDKs and nothing else.

The app is also React Native, so I decompiled the Hermes bundle with `hbc-decompiler`. That gave me about 718,000 lines, mostly UI code and SDK glue. No API credentials in there.

That left the native libraries. More on those later.

## Frida spawn mode: no Java

My usual first move is to spawn the app with a script:

```bash
frida -U -f com.redacted.app -l hooks.js
```

The process started, but the script died right away:

```
SPAWNED pid=7614
ERR ReferenceError: Java is not defined
RESUMED
```

Frida's Java bridge never became available in the spawned process. With the PairIP loader and the RASP both running early in startup, the runtime wasn't in a state Frida could hook into at that point.

## Attach mode works

So I let the app start normally and attached to it afterwards:

```bash
frida -U -p $(adb shell pidof com.redacted.app) -l bypass.js
```

That worked. The RASP did notice something. Logcat showed exceptions from the SDK with error codes like `-1410` and `20012`. But the app didn't close, didn't show a warning, and kept serving the UI normally. It detected the root and the instrumentation and then did nothing about it.

## The attach-mode problem with pinning

Attach mode has one catch. By the time you attach, the app has already built its HTTP clients. Most pinning bypass scripts hook `OkHttpClient.Builder` or the `CertificatePinner` constructor, which is useless if those objects already exist.

The app uses OkHttp, renamed by R8 to something like `a.b`. The pins themselves come from the native library (three `sha256/...` values), and the Android 13 system CA store doesn't trust Burp either. So I needed three things:

1. Make the system trust Burp's CA for this app
2. Fix the OkHttp clients that already exist
3. Turn off the pin check

### 1. Burp CA inside the app's mount namespace

On Android 13 you can't just drop a cert into `/system`. Instead I bind-mounted a CA folder that includes Burp's cert into the app's own mount namespace:

```bash
PID=$(adb shell pidof com.redacted.app)
adb shell "su -c 'nsenter --mount=/proc/$PID/ns/mnt -- \
  mount --rbind /data/adb/cacerts-live /system/etc/security/cacerts'"
```

Only that process sees the change, and it's gone when the app restarts.

### 2. Patch the live OkHttp clients

`Java.choose` walks the heap and gives you every live instance of a class. So I found all the OkHttp clients and swapped their trust manager and socket factory for permissive ones. The app already bundles Apache Commons Net, which has an accept-all trust manager, so I didn't need to write my own:

```javascript
Java.perform(function () {
  var TMU = Java.use('org.apache.commons.net.util.TrustManagerUtils');
  var tm = TMU.getAcceptAllTrustManager();
  var ctx = Java.use('javax.net.ssl.SSLContext').getInstance('TLS');
  ctx.init(null, Java.array('javax.net.ssl.TrustManager', [tm]), null);
  var sf = ctx.getSocketFactory();

  function patch(client) {
    client._x509TrustManager.value = tm;
    client._sslSocketFactoryOrNull.value = sf;
  }

  // clients that already exist
  Java.choose('a.b', { onMatch: patch, onComplete: function () {} });

  // clients created later
  var Client = Java.use('a.b');
  Client.$init.overload('a.b$a').implementation = function (builder) {
    this.$init(builder);
    patch(this);
  };
});
```

The leading underscore is how Frida reaches a field that has the same name as a method.

### 3. Skip the pin check and the chain check

```javascript
var CP = Java.use('okhttp3.CertificatePinner');
['a', 'b', 'c', 'e'].forEach(function (m) {
  CP[m].overloads.forEach(function (ov) {
    ov.implementation = function () {};  // check passes, nothing thrown
  });
});

var TMI = Java.use('com.android.org.conscrypt.TrustManagerImpl');
TMI.verifyChain.overloads.forEach(function (ov) {
  ov.implementation = function () { return arguments[0]; };
});
```

Running it:

```
[+] patched #1 tm
[+] patched #2 tm
...
[+] patched #29 tm
[+] clients=29
[+] ctor hooked
[+] pinner hooked
[+] verifyChain hooked
[+] FULL BYPASS READY
```

29 live clients patched, and Burp started showing decrypted API traffic. Because the mount and the hooks only last as long as the process, I wrapped all of it (system proxy, frida-server, CA mount, attach) in one shell script and re-ran it every time the app restarted.

## The part nobody protected: libnative-lib.so

While looking for where the pins came from, I found `libnative-lib.so`. The Java layer had two layers of protection, but this library had none that mattered for reversing. It's stripped of debug info, but the JNI exports keep their full names, because that's how Java finds them:

```bash
rabin2 -qs lib/arm64-v8a/libnative-lib.so | grep -c Java_
285
```

285 exported functions, each named `Java_<package>_<Class>_<method>`. So even with the Java code hidden, the symbol table tells you the class and method names. A few of them (renamed):

```
Java_com_redacted_app_..._OtpApiService_clientID
Java_com_redacted_app_..._OtpApiService_clientSecret
Java_com_redacted_app_..._OtpApiService_xApikey
Java_com_redacted_app_..._OtpApiService_grantType
Java_com_redacted_app_config_Signature_apiKey
Java_com_redacted_app_config_Signature_keyA ... keyE
Java_com_redacted_app_helper_AppHelpers_getSecretKey
Java_com_redacted_app_helper_AppHelpers_getPassword
Java_com_redacted_app_helper_AppHelpers_getSaltKey
```

209 of the 285 just return URLs, which gives you a full map of the backend hosts for free.

### What the functions actually do

I opened a couple of them in `r2`:

```bash
r2 -qc 's sym.Java_com_redacted_app_..._OtpApiService_clientSecret; pdf' libnative-lib.so
```

Each one is a tiny stub. It loads the address of a string in `.rodata`, builds a `std::string` from it, converts it with `NewStringUTF` and returns it. No decryption, no key derivation, no Keystore. The secret sits in the binary as plain text, and `strings -t x` at the right offset prints it.

### What was in there

Going through all the getters, I counted 19 values that should never be in a client app:

| What | How many | Notes |
|---|---|---|
| OAuth client ID + client secret | 2 | grant type is hardcoded as `client_credentials` |
| API key | 1 | same value reused by three different classes |
| Request-signing keys | 5 | one for each partner feature (names suggest financing, marketplace, insurance) |
| Local encryption material | 5 | salt, secret key, "password", algorithm and padding strings |
| Payment gateway public keys | 2 | production **and** development key both in the release build |
| Analytics SDK token | 1 | long-lived JWT |
| TLS pins | 3 | the same pins I had just bypassed |

Two small things stood out:

- The function called `randomKey` isn't random. The disassembly shows it glues a fixed prefix onto the same static salt every time.
- The `client_credentials` grant type is meant for servers talking to servers. Shipping that secret in an app means every copy of the APK is, as far as the OAuth server can tell, the app itself.

### Checking it at runtime

I also wanted to confirm these getters are live code, not leftovers. My first Frida script failed:

```
TypeError: not a function
    at native_secret_hooks.js:15:36
```

then:

```
Error: unable to find global export 'Java_com_redacted_app_..._clientID'
```

Frida 17 changed the module API. The old static `Module.findExportByName(null, name)` is gone, and a global lookup doesn't search this library. Looking the exports up on the module itself fixed it:

```javascript
var mod = Process.getModuleByName('libnative-lib.so');
var exports = mod.enumerateExports();

names.forEach(function (name) {
  var e = exports.find(function (x) { return x.name === name; });
  Interceptor.attach(e.address, {
    onLeave: function (ret) {
      var s = Java.vm.getEnv().getStringUtfChars(ret, null).readUtf8String();
      console.log('[HIT] ' + name + ' len=' + s.length);  // log length only, never the value
    }
  });
});
```

```
[+] hooked=22 of 22
```

All 22 getters I cared about were there in the running process and could be hooked.

## What I didn't do

The engagement was read-only against the backend, so I want to be clear about where I stopped:

- I did **not** use the client secret to request a token from the OAuth server.
- I did **not** try to forge a signed request with the signing keys.

So I can say the secrets are in the app and anyone can pull them out in a few minutes. I can't say what the server accepts with them. Based on the names and the `client_credentials` grant type, my guess is quite a lot, but that's a guess.

## Impact

- Anyone with the APK can extract the OAuth client ID and secret and act as the app toward the login/OTP service.
- If the signing keys protect partner requests (financing, marketplace, insurance), whoever holds them can create valid signatures. The server can no longer tell the real app from a script.
- Anything the app encrypts locally with the hardcoded salt and key can be decrypted offline.
- The development payment key in a production build points to environment config mixed between dev and prod.
- The RASP detected root and Frida but didn't block anything, so it gave a false sense of protection.

## Fix

1. Take secrets out of the client completely. Use a public-client OAuth flow with PKCE, or have the backend do the token exchange.
2. Move request signing to the server, or use per-device keys created in the Android Keystore and tied to attestation (Play Integrity or key attestation).
3. Use Keystore-backed keys for local encryption instead of constants.
4. Rotate every value that was in the binary. Assume they're already public.
5. Ship only production config in release builds.
6. If you pay for RASP, configure it to actually respond (close the app, or tell the backend so it can refuse risky actions).

## Wrapping up

The Java code of this app was well hidden. PairIP and the RASP did make static analysis harder, and spawn mode did fail. But the app's secrets were one layer down, in a native library that anyone can list with `rabin2`, and the runtime checks only wrote to logcat.

Obfuscation and RASP slow people down, but they don't keep a secret. If the app can read a value, so can someone with Frida and an afternoon. The real fix is to not ship the secret at all.
{% endraw %}
