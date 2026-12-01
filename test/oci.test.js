import { test } from "node:test";
import assert from "node:assert/strict";

import { signedHeaders } from "../src/oci.js";
import { redact } from "../src/notify.js";

// A throwaway RSA-2048 key generated for this test suite only. It is not
// associated with any OCI tenancy and exists purely to verify signing logic.
const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDi5imlhi0a3g2e
v7MuEG9V0keM6WTuLPsR6oPFDwe30d4Kkc1gZ3TmMamtZ1ndsJmApWAdj+DxWmx7
vghPAjymmEesapr6pVD8xL/M3tZd6rmt81VcR2VWP73qdSm6CQDMDWQW9FO6JQYu
7iGvcMIR3BMTGY0nhtrM/66dVWwA4IVIRn8PIFb6pCBbM2dfo/9q2hMYFyZsVPLo
Ioqca6HT43lLT5lZ4YlzQD5+yzPTQy6JkORXhbtycl5xH7LdTB3pf6mYg+UQlPwL
k547o1dopk/Xt37AfnUeyAOtLzpPk/6C34XAXqOrIiQ8XR5b2gSFCLKALYpzILT/
yVPnRoFBAgMBAAECggEAIc1Gkodi5FAEyOvHknr1zxv4t0wU0mumipR8hWiYDoEo
Gjx+01gOQPXQkInnSCC1OYZJg5Xp3aLKKwQUIksTxIDGmq+1/1WN814PMcLXvh2I
BFtOEeV7+gWcchd6vCF3ui5bhRTofUBjQ64LnCKI8tati8igb+1F3sjPV1aAtL92
EKiDqQJCyKQFiP7otq9PUvZGAyJNbsdiJogiEh4VjtBb47sbg8o19yJ+dOvehXzy
m/ojUqq/1gIwadBAgbGtG+XcZ5m6WNFPrft4u0unOK7u07nQB6zDDySoDS68dyGe
+BllaXp0ui4uje2Jlni4lvd3/hhp+snzpBQqt+Y0HQKBgQD8c7GY4OtyjGYQQ0v/
VqdC5Aubd0fP4UiN50S4p/tGU4iChTMcvgyOjxKzPPuisU7PHUGLvQmNfM5N8Q7p
CTmeXJcuSSJr/Zo12NFyMqQ3O9DooENWP+tcpPR8aTh2HQ5FbRvkWjYW63O08FqV
Zk6ovRIJRyXuvnAEMilwkF+iRQKBgQDmFogHjWjmbQ3zHnQ7kZp6+wponoOO6msP
WVCZUWTf60J2PL2evorXNXn7UFQdTK6hJb5MSpamOjvYcK7JUYpaHko+lXIchSkN
0AiF9ySsY3KLRcecu5Oo5wRdtAYkGMVzMBEw9F0anNl2pHTsN7lce/D/l6MA8grE
dHPmxcxQzQKBgQDmKAAhNeXSQCgI6aHOv8ysEkZ2zW+eGXDRVqhzhUpz2lJZVGC9
8pJ2IgBVguKTd/02nCCW6phb8w4PRxdl4/Aw7Y8zNp/4PnQqZWrGJ19Jr/INM5dQ
eeP1SbpP9onwPRs2tnu4W3p2uOB7dKnRDT3nXsCjzsbJe7uaR7U6F5Xo1QKBgEQX
mOw7QjcnQQCZG6bhYUlR7/OkLaTm5QYm1X56IxNNaV7afPd0xlwIPHBOhoYhQnD4
XYfwbwMEqt9UAbYchohC/I/m5F1iXxLyZQNYb6cAy05COV+992X98EHW3BZkqlJ7
gCrvtnoAvy6oXt3lY9rl5x2M/7Vw7BTVrdM26E9lAoGBAJgumx+TAfMFy2bJ9jAw
qBjAsKmqk7FXAd2KDcPlGEkNT8ri6Zc6CuvDd+4Go3VUxGROpwPTPiS0SJp40Ncb
3h4ZVeWJSPFEb2FPQqIFfCSi4wz2B4Jvi/DEPeaF1BI3OKD+ZJQzv1gvsnqD9RSC
G83XogRozlyFkaNeM3Zh9J7M
-----END PRIVATE KEY-----`;

const auth = {
  user: "ocid1.user.oc1..example",
  tenancy: "ocid1.tenancy.oc1..example",
  fingerprint: "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99",
  privateKey: TEST_KEY,
};

const FIXED_CLOCK = new Date("2026-01-01T00:00:00Z");

test("signs a GET without a body", async () => {
  const headers = await signedHeaders({
    method: "GET",
    host: "iaas.example.oraclecloud.com",
    path: "/20160918/instances",
    auth,
    now: FIXED_CLOCK,
  });

  assert.equal(headers.host, "iaas.example.oraclecloud.com");
  assert.equal(headers.date, "Thu, 01 Jan 2026 00:00:00 GMT");

  // A GET signs (request-target), host and date only.
  assert.match(headers.authorization, /headers="\(request-target\) host date"/);
  assert.match(headers.authorization, /algorithm="rsa-sha256"/);
  assert.match(headers.authorization, /version="1"/);
  assert.match(
    headers.authorization,
    /keyId="ocid1\.tenancy\.oc1\.\.example\/ocid1\.user\.oc1\.\.example\/aa:bb/,
  );
  assert.match(headers.authorization, /signature="[A-Za-z0-9+/=]+"/);

  // Body-only headers must be absent.
  assert.equal(headers["content-type"], undefined);
  assert.equal(headers["x-content-sha256"], undefined);
});

test("signs a POST and adds body headers", async () => {
  const body = JSON.stringify({ hello: "world" });

  const headers = await signedHeaders({
    method: "POST",
    host: "iaas.example.oraclecloud.com",
    path: "/20160918/instances",
    body,
    auth,
    now: FIXED_CLOCK,
  });

  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers["content-length"], String(body.length));
  assert.match(headers["x-content-sha256"], /^[A-Za-z0-9+/=]+$/);

  // The body digest is part of the signed header list.
  assert.match(
    headers.authorization,
    /headers="\(request-target\) host date content-type content-length x-content-sha256"/,
  );
});

test("signature changes when the body changes", async () => {
  const base = {
    method: "POST",
    host: "iaas.example.oraclecloud.com",
    path: "/20160918/instances",
    auth,
    now: FIXED_CLOCK,
  };

  const first = await signedHeaders({ ...base, body: JSON.stringify({ a: 1 }) });
  const second = await signedHeaders({ ...base, body: JSON.stringify({ a: 2 }) });

  assert.notEqual(first.authorization, second.authorization);
  assert.notEqual(first["x-content-sha256"], second["x-content-sha256"]);
});

test("body digest matches a known SHA-256", async () => {
  const body = "{}";
  const headers = await signedHeaders({
    method: "POST",
    host: "h",
    path: "/p",
    body,
    auth,
    now: FIXED_CLOCK,
  });

  // SHA-256("{}") is well known; guards against a broken digest implementation.
  assert.equal(headers["x-content-sha256"], "RBNvo1WzZ4oRRq0W9+hknpT7T8If536DEMBg9hyq/4o=");
});

test("redaction removes OCIDs, IPv4 addresses and emails", () => {
  const input =
    "instance ocid1.instance.oc1.ap-mumbai-1.aaaa at 130.210.1.24 contact me@example.com";

  const output = redact(input);

  assert.ok(!output.includes("130.210.1.24"));
  assert.ok(!output.includes("me@example.com"));
  assert.ok(!output.includes("aaaa"));
  assert.match(output, /ocid1\.\*\*\*/);
  assert.match(output, /x\.x\.x\.x/);
});
