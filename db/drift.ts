import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const vendoredDir = join(import.meta.dirname, "migrations");
const upstreamDir = process.argv[2] ?? join(import.meta.dirname, "../../soldi-web/crates/soldi-server/migrations");

const sqlFiles = async (dir: string) => (await readdir(dir)).filter((file) => file.endsWith(".sql")).sort();

const vendored = await sqlFiles(vendoredDir);
const upstream = await sqlFiles(upstreamDir);
const problems = [
  ...upstream.filter((file) => !vendored.includes(file)).map((file) => `missing in db/migrations: ${file}`),
  ...vendored.filter((file) => !upstream.includes(file)).map((file) => `not upstream: ${file}`),
];
for (const file of vendored.filter((name) => upstream.includes(name))) {
  const [vendoredBytes, upstreamBytes] = await Promise.all([
    readFile(join(vendoredDir, file)),
    readFile(join(upstreamDir, file)),
  ]);
  if (!vendoredBytes.equals(upstreamBytes)) problems.push(`changed upstream: ${file}`);
}

for (const problem of problems) console.error(problem);
process.exitCode = problems.length > 0 ? 1 : 0;
