---
title: "Abusing an Unauthenticated S3 Pre-Signed URL Endpoint to Host Arbitrary HTML"
excerpt: "An upload endpoint handed out S3 pre-signed PUT URLs to anyone, and the signature did not cover Content-Type. The result: arbitrary HTML served from the company's own image subdomain, no account needed."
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
## TL;DR

An e-commerce platform (called **redacted.com** here) exposed a `/pre-signed-url` endpoint that returned an AWS S3 pre-signed `PUT` URL to **any caller, with no session or token**. The signature did not cover the `Content-Type` header, so the uploaded object could be stored as `text/html` instead of an image.

With two requests and no account, I uploaded an HTML page that was then served from the company's own image domain, `images.redacted.com`. That turns the image bucket into free, trusted hosting for phishing pages, spoofed content, or anything else an attacker wants to put under the company's name.

## 1. Understanding the App

The target is a large beauty e-commerce platform. After the usual recon (subdomains, tech stack, services in scope), I moved to manual testing and started reading the front-end JavaScript bundles served from the main site.

One bundle contained the logic for the help center's "contact us" form, which lets customers attach screenshots to a support ticket. The upload flow is easy to follow in the minified code:

<figure><img src="/assets/images/posts/s3-presigned-upload/01.png" alt="Minified JS showing the image upload flow calling /pre-signed-url" loading="lazy"><figcaption>Upload logic in the JS bundle (domains redacted).</figcaption></figure>

In plain terms, the client:

1. Validates the file **in the browser only**: size under 5 MB, type matching `png|jpg|jpeg`, then resizes it.
2. Calls `GET https://api.redacted.com/pre-signed-url` with a random `fileName` and the file's `contentType`.
3. Takes `data.signedUrl` from the response and sends the file straight to S3 with `axios.put(signedUrl, file, { headers: { "Content-Type": file.type } })`.
4. Uses `data.url` (on `images.redacted.com`) as the final link attached to the ticket.

### A quick note on S3 pre-signed URLs

Pre-signed URLs are a common pattern for uploads. Instead of streaming large files through the backend, the server uses its own AWS credentials to sign a URL for one specific operation (here `PutObject`) on one specific object key, valid for a short time. The browser then uploads directly to S3 using that URL.

The signature (`X-Amz-Signature`) covers the method, the object key, the expiry, and whatever headers are listed in `X-Amz-SignedHeaders`. Anything **not** in that list can be set freely by whoever holds the URL. So the security of the whole flow depends on two things:

- **Who is allowed to ask for a signed URL.**
- **What the signature actually locks down** (content type, size, key).

Both turned out to be weak here.

## 2. Vulnerability: Missing Authorization and Unsigned Content-Type

### No authentication on the signing endpoint

The first thing I tried was calling the endpoint with no cookies, no `Authorization` header, and no query parameters at all:

```http
GET /pre-signed-url HTTP/2
Host: api.redacted.com
Accept: application/json
```

It returned `200 OK` with a freshly signed upload URL:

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

<figure><img src="/assets/images/posts/s3-presigned-upload/02.png" alt="Burp Repeater: unauthenticated GET /pre-signed-url returns a signed S3 URL" loading="lazy"><figcaption>An unauthenticated request receives a valid pre-signed PUT URL.</figcaption></figure>

The endpoint signs URLs for anyone on the internet. The only limit is the 60-second expiry, and since a new URL is one request away, that is not a real limit.

### Content-Type is not part of the signature

Looking at the signed URL, `X-Amz-SignedHeaders=host`. The `Content-Type` header is not bound to the signature, so S3 accepts whatever value the uploader sends and stores it as the object's metadata. The `png|jpg|jpeg` check exists only in the browser, and the `contentType` query parameter is never enforced server-side.

So I sent an HTML body with `Content-Type: text/html` to the signed URL:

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

S3 answered `200 OK`:

<figure><img src="/assets/images/posts/s3-presigned-upload/03.png" alt="Burp Repeater: PUT to the signed URL with Content-Type text/html succeeds" loading="lazy"><figcaption>The HTML payload is accepted by S3 with <code>Content-Type: text/html</code>.</figcaption></figure>

Opening `https://images.redacted.com/<uuid>` in a browser rendered the page as HTML, on the company's own domain:

<figure><img src="/assets/images/posts/s3-presigned-upload/04.png" alt="The uploaded HTML page rendered on images.redacted.com" loading="lazy"><figcaption>Attacker-controlled HTML served from the first-party image domain.</figcaption></figure>

I kept the proof of concept to harmless HTML and a link. Because the object is served as a normal `text/html` document, a `<script>` tag would run in the `images.redacted.com` origin as well.

## 3. Security Impact

- **Phishing on a trusted domain.** A fake login or OTP page on `images.redacted.com` comes with a valid TLS certificate and the company's name in the URL.
- **Script execution on a company subdomain.** That script can be chained further if cookies or CORS rules trust `*.redacted.com`.
- **Free hosting for abuse.** The bucket can host malware or scam pages, and the company pays for the storage and bandwidth.

## 4. Remediation

1. Require authentication and rate limiting on `/pre-signed-url`.
2. Include `ContentType` in the signature and only allow `image/png` and `image/jpeg` on the server.
3. Serve user uploads with `X-Content-Type-Options: nosniff`, ideally from a separate sandbox domain.

## Conclusion

Pre-signed URLs move uploads off the backend, but they also move the trust decision. Here the server would sign an upload for anyone, and the signature left `Content-Type` open, so a feature meant for support-ticket screenshots became anonymous HTML hosting on the company's image domain.

When testing a similar flow, check two things: whether you can get a signed URL without being logged in, and what is listed in `X-Amz-SignedHeaders`. If `Content-Type` is missing, try uploading HTML.

Thanks for reading.
{% endraw %}
