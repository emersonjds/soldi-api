// SOL-220: read-only parity check between soldi-api and the Rust server on one database.
// Runs inside a staging container (`railway ssh --service soldi-api -- node --input-type=module - < scripts/parity-compare.mjs`):
// it mints a one-hour session per user, GETs the same paths from both servers, compares status and bytes, and
// deletes the sessions. Only paths, counts and the JSON location of a difference are printed, never values.
import { createHash, randomBytes } from "node:crypto";

import pg from "/app/node_modules/pg/lib/index.js";

const servers = {
  api: process.env.PARITY_API ?? "http://soldi-api.railway.internal:8080",
  rust: process.env.PARITY_RUST ?? "http://soldi-rust.railway.internal:8080",
};

const monthOf = (offset) => {
  const today = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  const day = new Date(today.getFullYear(), today.getMonth() + offset, 1);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}`;
};
const months = [-2, -1, 0, 1].map(monthOf);
const year = months[2].slice(0, 4);
const paths = [
  "/api/auth/me",
  "/api/settings",
  "/api/categories",
  "/api/categories/pins",
  "/api/bills",
  "/api/cofrinhos",
  "/api/forecast",
  "/api/transactions/count?period=all",
  `/api/transactions/count?period=${year}`,
  "/api/settings/daily-estimate-suggestion",
  `/api/reports/year?year=${year}`,
  `/api/reports/savings?year=${year}`,
  ...months.flatMap((month) => [
    `/api/months/${month}`,
    `/api/transactions?month=${month}`,
    `/api/transactions/count?period=${month}`,
    `/api/reports/categories?month=${month}`,
  ]),
];

/** The JSON location of the first difference, e.g. `$.days[3].balance`, without either value. */
const firstDifference = (left, right, location = "$") => {
  if (typeof left !== typeof right || Array.isArray(left) !== Array.isArray(right) || left === null || right === null)
    return left === right ? undefined : location;
  if (typeof left !== "object") return left === right ? undefined : location;
  if (Array.isArray(left) && left.length !== right.length) return `${location}.length`;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    const child = Array.isArray(left) ? `${location}[${key}]` : `${location}.${key}`;
    if (!(key in left) || !(key in right)) return `${child} (missing on one side)`;
    const found = firstDifference(left[key], right[key], child);
    if (found !== undefined) return found;
  }
  return undefined;
};

const describe = (apiText, rustText) => {
  try {
    return (
      firstDifference(JSON.parse(apiText), JSON.parse(rustText)) ?? "same JSON, different bytes (key order or spacing)"
    );
  } catch {
    return "not JSON on one side";
  }
};

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const { rows: users } = await client.query("SELECT id FROM users ORDER BY created_at");
const minted = [];
let compared = 0;
const differences = [];
try {
  for (const [index, user] of users.entries()) {
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest();
    await client.query(
      "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
      [user.id, tokenHash],
    );
    minted.push(tokenHash);
    for (const path of paths) {
      const [api, rust] = await Promise.all(
        [servers.api, servers.rust].map(async (base) => {
          const response = await fetch(`${base}${path}`, { headers: { cookie: `soldi_session=${token}` } });
          return { status: response.status, text: await response.text() };
        }),
      );
      compared += 1;
      if (api.status !== rust.status) differences.push(`user ${index} ${path}: status ${api.status} vs ${rust.status}`);
      else if (api.text !== rust.text) differences.push(`user ${index} ${path}: ${describe(api.text, rust.text)}`);
    }
  }
} finally {
  for (const tokenHash of minted) await client.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
  await client.end();
}

console.log(`users ${users.length}, paths ${paths.length}, compared ${compared}, differences ${differences.length}`);
for (const line of differences) console.log(line);
