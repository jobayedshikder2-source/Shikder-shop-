# Security Summary

**Reviewed Files**: 22
**Issues Resolved**: 6

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Weak Token Verification | `server.ts`, `api/checkout/verify.ts`, `server/firebaseAuth.ts` | 218 | Checkout verification only checked `Bearer` token string length (`>= 20`) instead of validating cryptographic signatures or claims. | High | Fixed | Implemented RS256 Firebase ID Token signature, issuer, audience, and expiry verification against Google X.509 certificates and bound order idempotency records to the authenticated `uid`. |
| Unsafe Link Protocol Handling | `src/lib/bd-locations.ts`, `src/pages/OrderDetailPage.tsx`, `src/lib/emailNotifications.ts`, `src/services/firestoreService.ts` | 141 | Tracking links and social profile URLs lacked strict `http:`/`https:` scheme and domain validation before rendering links or saving to Firestore. | High | Fixed | Added URL scheme and hostname allowlists (`sanitizeHttpUrl`, `sanitizeAppOrHttpUrl`, `getWhatsAppUrl`, `getInstagramUrl`) and enforced `isSafeWebUrl`/`isSafeAppLink` inside `firestore.rules`. |
| Host Header / XML Injection | `server.ts` | 444 | Dynamic `/robots.txt` and `/sitemap.xml` interpolated `req.get('host')` without hostname character checks or XML entity escaping. | Medium | Fixed | Restricted origins through `resolveSafeOrigin(req)` and escaped `<>&"'` characters with `escapeXml()` before embedding URLs in XML/text responses. |
| Customer Order Mutation Gap & Unbounded Storage Filenames | `firestore.rules`, `storage.rules` | 502 | Customer cancellation/return rules lacked explicit `createdAt` immutability checks, and Storage rules permitted overly broad filename characters and zero-byte uploads. | Medium | Fixed | Added immutable `createdAt`, `userId`, `orderNumber`, `idempotencyKey`, and `totalAmount` guards on customer order updates in `firestore.rules` and added strict filename regex plus `size > 0` checks in `storage.rules`. |
| Gallery Image Content Validation | `src/services/firestoreService.ts`, `src/components/GalleryPhotoPicker.tsx` | 1772 | Uploading files only checked browser MIME type hints, and catalog items relied on external image URL strings. | Medium | Fixed | Added magic-byte inspection (`detectImageMimeTypeFromMagicBytes`), browser canvas decode/re-encoding to strip EXIF metadata, folder allowlists, and replaced manual product/banner image URL fields with device gallery pickers and local `/assets/catalog/` images. |
| Unbounded In-Memory Request Buckets & Error Leakage | `server.ts`, `api/checkout/verify.ts` | 64 | Rate-limit buckets grew unbounded across unique IPs, Vercel handler lacked body byte caps, and `/api/chat` echoed raw internal exceptions on `500` errors. | Low | Fixed | Added automatic pruning on rate-limit and idempotency maps, enforced `64KB` body size limits (`413`), masked internal error messages on HTTP `500` responses, and added `X-Content-Type-Options: nosniff`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server.ts`, `api/checkout/verify.ts` | Private Gemini API keys and Firebase token verification execute server-side only; zero private keys appear in browser bundles. |
| Firestore Access Control | `firestore.rules` | Default-deny fallback rejects unpermitted paths; PII (`users`, `orders`, `carts`) is isolated to owner or verified admin (`bnagladeshbodnaparty@gmail.com`). |
| Firebase Storage Uploads | `storage.rules`, `src/services/firestoreService.ts` | Admin-only catalog photo writes and owner-only avatar writes under `<5MB` with MIME and magic-byte validation (`image/jpeg`, `image/png`, `image/webp`). |
| Dependency Security | `package.json`, `bun.lock` | `bun audit` found zero critical direct runtime advisories; 6 transitive advisories exist only inside upstream Firebase CLI / gRPC build dependencies (`@grpc/grpc-js`, `cross-spawn`, `glob`, `minimatch`). |

## PoC Verification

### Forged Bearer Token Bypass on Order Verification

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Cryptographic Token Verification |
| Impact | High |
| Affected File | `server.ts:218`, `api/checkout/verify.ts:104`, `server/firebaseAuth.ts:85` |
| Test Scenario | Send `POST /api/checkout/verify` with `Authorization: Bearer forged-arbitrary-token-12345` or an expired/cross-user JWT. |

#### How It Was Fixed
Both Express and Vercel `/api/checkout/verify` handlers now parse the JWT header/payload, enforce `alg === 'RS256'`, match `aud`/`iss` to the Firebase project ID, validate expiration (`exp`) and issued timestamps, verify the RSA-SHA256 signature against Google's official public certificates, and bind idempotent order records to `authUser.uid`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Client sends `Authorization: Bearer sample-firebase-id-token-12345` to `POST /api/checkout/verify` | Request enters `verifyFirebaseIdToken` in `server/firebaseAuth.ts:85` |
| 2 | `token.split('.')` checks for 3 valid base64url JWT segments (`header.payload.signature`) and `alg === 'RS256'` (`server/firebaseAuth.ts:95-123`) | Rejects dummy string and throws error |
| 3 | Catch block returns `401` with `verified: false` (`api/checkout/verify.ts:105-111`, `server.ts:219-225`); cross-user replay returns `403` | **Blocked with HTTP 401 / 403** |

#### Conclusion
**Fix Verified** - Arbitrary strings, tampered tokens, expired tokens, and cross-customer order ID replays can no longer pass `/api/checkout/verify`.

---

### Scriptable URL Injection in Tracking & Social Links

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe URL Scheme Rendering |
| Impact | High |
| Affected File | `src/lib/bd-locations.ts:141`, `src/pages/OrderDetailPage.tsx:167`, `firestore.rules:51` |
| Test Scenario | Supply `javascript:alert(document.domain)` or `https://evil.com/phish` as an order `trackingUrl`, banner `linkUrl`, or Instagram/WhatsApp contact setting. |

#### How It Was Fixed
Added strict `new URL()` parsing allowing only `http:`/`https:` schemes (`sanitizeHttpUrl`), safe relative-path confinement blocking protocol-relative `//evil.com` (`sanitizeAppOrHttpUrl`), domain allowlisting for WhatsApp and Instagram links, and matching regex checks in `firestore.rules`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Payload `javascript:alert(1)` is passed to `sanitizeHttpUrl` or rendered inside `OrderDetailPage.tsx` | Parsed via `new URL(value)` at `src/lib/bd-locations.ts:145` |
| 2 | Protocol is `javascript:`, which fails `parsed.protocol === 'http:' || parsed.protocol === 'https:'` | Returns safe fallback `""` |
| 3 | Firestore write check evaluates `isSafeWebUrl(data.trackingUrl)` (`firestore.rules:51`) | Rejected at database layer if non-HTTP(S) |

#### Conclusion
**Fix Verified** - Neither client links nor stored Firestore documents accept executable `javascript:` or `data:` URLs.

---

### Spoofed Non-Image Gallery File Upload

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unrestricted File Content Upload |
| Impact | Medium |
| Affected File | `src/services/firestoreService.ts:1726`, `storage.rules:27` |
| Test Scenario | Rename an HTML/SVG payload (`<svg onload=alert(1)>`) to `photo.png` and upload via gallery picker. |

#### How It Was Fixed
`optimizeGalleryImageForUpload` inspects binary magic bytes (`FF D8 FF`, `89 50 4E 47`, `RIFF....WEBP`), rejects `image/svg+xml` and text/HTML content, and decodes/re-encodes images onto an offscreen canvas (stripping EXIF metadata and enforcing `< 5MB`). Firebase Storage rules enforce `size > 0`, `< 5MB`, safe filenames, and verified admin/owner permissions.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Spoofed file `<svg onload=alert(1)>` enters `optimizeGalleryImageForUpload` (`src/services/firestoreService.ts:1772`) | First 16 bytes read into `Uint8Array` |
| 2 | `detectImageMimeTypeFromMagicBytes(headerBytes)` returns `null` and Canvas image decode rejects non-raster content | Throws `"Invalid photo file"` error before upload |
| 3 | `storage.rules` verifies `isValidFileName(fileName)` and `image/(jpeg\|png\|webp)` (`storage.rules:27-36`) | **Blocked client-side and server-side** |

#### Conclusion
**Fix Verified** - Only genuine raster gallery photos (JPEG/PNG/WebP) with scrubbed metadata can be uploaded to Firebase Storage.

---

### Host Header Injection in Dynamic XML & Robots Output

#### Summary
| Field | Value |
|---|---|
| Issue Type | Dynamic URL / XML Injection |
| Impact | Medium |
| Affected File | `server.ts:31`, `server.ts:444` |
| Test Scenario | Send `GET /sitemap.xml` with crafted `Host: evil.com"><url>` header. |

#### How It Was Fixed
`resolveSafeOrigin(req)` validates configured `APP_URL` or checks `Host` against `^[a-zA-Z0-9.-]+(?::\d{1,5})?$` (falling back to `https://shikder-shop.vercel.app`), and `escapeXml()` encodes XML metacharacters.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Malformed `Host` header hits `GET /sitemap.xml` (`server.ts:460`) | Passed to `resolveSafeOrigin(req)` |
| 2 | `SAFE_HOST_REGEX.test(rawHost)` fails on quotes/angle brackets (`server.ts:46`) | Falls back to canonical origin |
| 3 | Output is encoded with `escapeXml()` (`server.ts:461`) | **Canonical safe XML returned** |

#### Conclusion
**Fix Verified** - Crafted `Host` headers cannot inject arbitrary domains or XML tags into `/robots.txt` or `/sitemap.xml`.
