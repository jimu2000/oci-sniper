// End-to-end smoke test against a real tenancy.
//
// Reads credentials from ~/.oci/config by default, or from the paths below.
// Performs ONE launch attempt and reports the outcome. Safe to run: it either
// creates an instance (if capacity exists) or returns an OCI error.

import { readFileSync } from "node:fs";
import { run } from "../src/index.js";

const CONFIG_PATH = process.env.OCI_CONFIG_PATH || `${process.env.HOME || process.env.USERPROFILE}/.oci/config`;
const KEY_PATH = process.env.OCI_KEY_PATH;

function parseIni(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_]+)\s*=\s*(.+)$/);
    if (match) out[match[1]] = match[2].trim();
  }
  return out;
}

const ini = parseIni(readFileSync(CONFIG_PATH, "utf8"));
const keyPath = KEY_PATH || ini.key_file;

const env = {
  OCI_USER_OCID: ini.user,
  OCI_TENANCY_OCID: ini.tenancy,
  OCI_FINGERPRINT: ini.fingerprint,
  OCI_REGION: ini.region,
  OCI_PRIVATE_KEY: readFileSync(keyPath, "utf8"),
  SSH_PUBLIC_KEY: process.env.SSH_PUBLIC_KEY ?? "",
  DISPLAY_NAME: process.env.DISPLAY_NAME ?? "oci-sniper-smoke-test",
  OCI_SIZES: process.env.OCI_SIZES ?? "2:12,1:6",
};

if (!env.SSH_PUBLIC_KEY) {
  console.error("Set SSH_PUBLIC_KEY to the contents of a .pub file");
  process.exit(1);
}

console.log(`Region: ${env.OCI_REGION}`);
console.log("Running one attempt...\n");

const started = Date.now();
const result = await run(env, { now: new Date() });

console.log(`\nResult (${Date.now() - started}ms):`, JSON.stringify(result, null, 2));
