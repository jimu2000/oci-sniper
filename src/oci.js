/**
 * OCI request signing using only the Web Crypto API.
 *
 * Implements Oracle Cloud Infrastructure's HTTP Signature v1 scheme, which is
 * an RSA-SHA256 signature over a canonical request string. Runs unmodified in
 * Cloudflare Workers, Deno, Bun, and Node.js 18+ — no SDK, no dependencies.
 *
 * @see https://docs.oracle.com/en-us/iaas/Content/API/Concepts/signingrequests.htm
 */

const encoder = new TextEncoder();

/** How many times a transient failure is retried before giving up. */
const MAX_ATTEMPTS = 4;

/** Base delay in milliseconds for exponential backoff. */
const BASE_DELAY_MS = 400;

/** Cached imported key, keyed by PEM content so multiple identities can coexist. */
const keyCache = new Map();

/** Base64-encode raw bytes without Node's Buffer. */
function toBase64(bytes) {
  let binary = "";
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 1) {
    binary += String.fromCharCode(view[i]);
  }
  return btoa(binary);
}

/**
 * Strip PEM armour and normalize base64.
 * OCI issues PKCS#8 keys, but the OCI CLI also emits trailing markers such as
 * `OCI_API_KEY`, so those are removed as well.
 */
function pemToDer(pem) {
  const body = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/^OCI_API_KEY$/gm, "")
    .replace(/\s+/g, "");

  if (!body) {
    throw new Error("Private key is empty after removing PEM armour");
  }

  const binary = atob(body);
  const der = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    der[i] = binary.charCodeAt(i);
  }
  return der;
}

async function importPrivateKey(pem) {
  const cached = keyCache.get(pem);
  if (cached) return cached;

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(pem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  keyCache.set(pem, key);
  return key;
}

async function sha256Base64(text) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return toBase64(digest);
}

/**
 * Build the signed header set for an OCI API request.
 *
 * @param {object}        options
 * @param {string}        options.method  HTTP method, e.g. "GET".
 * @param {string}        options.host    Regional endpoint host.
 * @param {string}        options.path    Path including query string.
 * @param {string}        [options.body]  Raw JSON body for POST/PUT.
 * @param {object}        options.auth    { user, tenancy, fingerprint, privateKey }.
 * @param {Date}          [options.now]   Injectable clock, for tests.
 * @returns {Promise<Record<string, string>>} Headers to send with the request.
 */
export async function signedHeaders({ method, host, path, body, auth, now }) {
  const date = (now ?? new Date()).toUTCString();

  const headers = { host, date };
  const signedHeadersList = ["(request-target)", "host", "date"];

  if (body !== undefined && body !== null) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(encoder.encode(body).length);
    headers["x-content-sha256"] = await sha256Base64(body);
    signedHeadersList.push("content-type", "content-length", "x-content-sha256");
  }

  const signingLines = [
    `(request-target): ${method.toLowerCase()} ${path}`,
    ...signedHeadersList.slice(1).map((name) => `${name}: ${headers[name]}`),
  ];

  const key = await importPrivateKey(auth.privateKey);
  const signature = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    encoder.encode(signingLines.join("\n")),
  );

  const keyId = `${auth.tenancy}/${auth.user}/${auth.fingerprint}`;
  headers.authorization =
    `Signature version="1",keyId="${keyId}",` +
    `algorithm="rsa-sha256",headers="${signedHeadersList.join(" ")}",` +
    `signature="${toBase64(signature)}"`;

  return headers;
}

/**
 * Transient conditions worth retrying:
 *   - 429 TooManyRequests
 *   - 5xx server errors
 *   - 404 NotAuthorizedOrNotFound on a *read*, which OCI occasionally returns
 *     spuriously for a resource that exists (observed against live tenancies)
 *   - network failures
 *
 * A 404 on a write is NOT retried: that would risk a duplicate resource. The
 * launch path therefore opts out via `retryOn404: false`.
 */
function isTransient(status, json, retryOn404) {
  if (status === 429) return true;
  if (status >= 500) return true;
  if (status === 404 && retryOn404) {
    return json?.code === "NotAuthorizedOrNotFound";
  }
  return false;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Perform a signed request against an OCI regional endpoint, retrying
 * transient failures with exponential backoff and jitter.
 *
 * @returns {Promise<{status: number, json: any|null, text: string, attempts: number}>}
 */
export async function ociFetch({
  method,
  host,
  path,
  body,
  auth,
  now,
  retryOn404 = method === "GET",
  maxAttempts = MAX_ATTEMPTS,
}) {
  let lastResult;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const headers = await signedHeaders({ method, host, path, body, auth, now });

    let response;
    try {
      response = await fetch(`https://${host}${path}`, {
        method,
        headers,
        body: body ?? undefined,
      });
    } catch (error) {
      // Network-level failure: retry unless this was the final attempt.
      lastResult = { status: 0, json: null, text: String(error), attempts: attempt };
      if (attempt === maxAttempts) throw error;
      await sleep(BASE_DELAY_MS * 2 ** (attempt - 1) + Math.random() * 200);
      continue;
    }

    const text = await response.text();

    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // OCI can return HTML error pages; callers fall back to `text`.
    }

    lastResult = { status: response.status, json, text, attempts: attempt };

    if (!isTransient(response.status, json, retryOn404) || attempt === maxAttempts) {
      return lastResult;
    }

    // Honour Retry-After when OCI supplies it, otherwise back off exponentially.
    const retryAfter = Number(response.headers.get("retry-after"));
    const delay = Number.isFinite(retryAfter) && retryAfter > 0
      ? retryAfter * 1000
      : BASE_DELAY_MS * 2 ** (attempt - 1) + Math.random() * 200;

    await sleep(delay);
  }

  return lastResult;
}
