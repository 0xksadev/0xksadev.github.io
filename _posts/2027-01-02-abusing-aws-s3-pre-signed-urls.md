---
title: "Abusing AWS S3 Pre-Signed URLs"
redirect_from:
  - /blog/unauthenticated-s3-pre-signed-url-upload/
excerpt: "An upload endpoint gave out S3 pre-signed PUT URLs to anyone, and Content-Type wasn't part of the signature. So I could host my own HTML on the company's image domain without an account."
categories:
  - pentesting
tags:
  - access-control
  - aws
  - s3
  - file-upload
toc: true
toc_label: "On this page"
---

{% raw %}
This one is short and simple, but I like it because it shows how a normal upload feature can turn into free hosting on someone else's domain.

The target is a big beauty e-commerce site. I'll call it redacted.com. Its help center has an endpoint, `/pre-signed-url`, that hands out an S3 upload URL to anyone who asks. No login, no token. On top of that, the signature doesn't cover `Content-Type`, so the file I upload doesn't have to be an image. I uploaded an HTML page, and it was served as a normal web page from `images.redacted.com`.

## Where I found it

After the usual recon I started reading the JavaScript bundles on the main site. One of them had the code for the "contact us" form in the help center, the one where customers can attach screenshots to a ticket. Even minified, the upload flow was easy to follow:

<figure><img src="/assets/images/posts/s3-presigned-upload/01.png" alt="Minified JS showing the image upload flow calling /pre-signed-url" loading="lazy"><figcaption>Upload code in the JS bundle (domains redacted).</figcaption></figure>

What it does:

1. Checks the file in the browser: under 5 MB, type `png`, `jpg` or `jpeg`, then resizes it.
2. Calls `GET https://api.redacted.com/pre-signed-url` with a random `fileName` and the file's `contentType`.
3. Takes `data.signedUrl` from the response and uploads the file straight to S3 with `axios.put(signedUrl, file, { headers: { "Content-Type": file.type } })`.
4. Uses `data.url` (on `images.redacted.com`) as the link attached to the ticket.

The file type check only happens in the browser, so I wanted to see what the backend actually enforced.

## Quick background on pre-signed URLs

If you haven't worked with them: instead of sending big files through the backend, the server uses its AWS credentials to sign a URL for one action (here `PutObject`) on one object key, valid for a short time. The browser then uploads directly to S3 with that URL.

The signature covers the method, the key, the expiry, and whatever headers are listed in `X-Amz-SignedHeaders`. Headers that aren't in that list can be set to anything by whoever has the URL. So two questions matter: who can get a signed URL, and what does the signature actually lock down. Here the answers were "anyone" and "not much".

## Getting a URL without logging in

I sent the request with no cookies, no auth header, and no parameters at all:

```http
GET /pre-signed-url HTTP/2
Host: api.redacted.com
Accept: application/json
```

It came back `200 OK` with a fresh upload URL:

```json
{
  "success": true,
  "data": {
    "signedUrl": "https://s3.ap-southeast-1.amazonaws.com/images.redacted.com/<uuid>?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=<REDACTED>&X-Amz-Date=20260706T132136Z&X-Amz-Expires=60&X-Amz-Signature=<REDACTED>&X-Amz-SignedHeaders=host&x-amz-checksum-crc32=AAAAAA%3D%3D&x-amz-sdk-checksum-algorithm=CRC32&x-id=PutObject",
    "key": "<uuid>",
    "url": "https://images.redacted.com/<uuid>",
    "cdn_url": "https://images.redacted.com/<uuid>"
  }
}
```

<figure><img src="/assets/images/posts/s3-presigned-upload/02.png" alt="Burp Repeater: unauthenticated GET /pre-signed-url returns a signed S3 URL" loading="lazy"><figcaption>No session, still a valid upload URL.</figcaption></figure>

The URL expires after 60 seconds, but that doesn't really limit anything when you can get a new one with a single request.

## Uploading HTML instead of an image

The URL says `X-Amz-SignedHeaders=host`. `Content-Type` isn't signed, so S3 will store whatever value I send. And the `contentType` parameter from the JS is never checked on the server.

So I sent an HTML file with `Content-Type: text/html`:

```bash
curl -s -X PUT "$SIGNED_URL" \
  -H "Content-Type: text/html" \
  --data-binary @poc.html
```

```html
<h1>Halo dari [redacted]!</h1>
<p>Halaman ini diupload tanpa authentication.</p>
<a href="https://evil.com" style="font-size:20px;">Click Me</a>
```

S3 accepted it:

<figure><img src="/assets/images/posts/s3-presigned-upload/03.png" alt="Burp Repeater: PUT to the signed URL with Content-Type text/html succeeds" loading="lazy"><figcaption>The HTML file goes in with <code>Content-Type: text/html</code>.</figcaption></figure>

Then I opened `https://images.redacted.com/<uuid>` in the browser, and there was my page, rendered on the company's own domain:

<figure><img src="/assets/images/posts/s3-presigned-upload/04.png" alt="The uploaded HTML page rendered on images.redacted.com" loading="lazy"><figcaption>My HTML, served from the company's image domain.</figcaption></figure>

I kept the PoC to plain HTML and a link. Since the file is served as a normal `text/html` page, a `<script>` tag would run on `images.redacted.com` too.

## Why it matters

- Someone could put a fake login or OTP page on `images.redacted.com`. It has a valid certificate and the company's name in the URL, so people have little reason to doubt it.
- Any script on that subdomain is a starting point for more, especially if cookies or CORS rules trust `*.redacted.com`.
- The bucket can be used to host malware or scam pages for free, and the company pays for the storage and bandwidth.

## How to fix it

1. Require login on `/pre-signed-url`, and add rate limiting.
2. Put `ContentType` into the signature, and only allow `image/png` and `image/jpeg` on the server.
3. Serve uploaded files with `X-Content-Type-Options: nosniff`, ideally from a separate domain just for user content.

## Wrapping up

Pre-signed URLs take the upload load off the backend, but the backend still has to decide who gets one and what they're allowed to upload. Here anyone could get one and upload anything, so a screenshot upload for support tickets turned into HTML hosting on the company's domain.

If you run into a similar flow, try two things: ask for a signed URL without logging in, and look at `X-Amz-SignedHeaders`. If `Content-Type` isn't there, try uploading HTML.
{% endraw %}
