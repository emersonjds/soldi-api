import { spawnSync } from "node:child_process";
import { appendFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const driftScript = join(import.meta.dirname, "..", "..", "drift.ts");
const vendoredDir = join(import.meta.dirname, "..", "..", "migrations");

const runDrift = (upstreamDir: string) => spawnSync(process.execPath, [driftScript, upstreamDir], { encoding: "utf8" });

describe("db/drift.ts", () => {
  let upstreamDir = "";

  beforeEach(async () => {
    upstreamDir = await mkdtemp(join(tmpdir(), "soldi-drift-"));
    await cp(vendoredDir, upstreamDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(upstreamDir, { recursive: true, force: true });
  });

  it("exits 0 when upstream matches the vendored copy", () => {
    expect(runDrift(upstreamDir).status).toBe(0);
  });

  it("exits 1 and names a migration added upstream", async () => {
    await writeFile(join(upstreamDir, "0036_new.sql"), "SELECT 1;\n");

    const result = runDrift(upstreamDir);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("0036_new.sql");
  });

  it("exits 1 and names a migration changed upstream", async () => {
    await appendFile(join(upstreamDir, "0035_series_every_day.sql"), " ");

    const result = runDrift(upstreamDir);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("0035_series_every_day.sql");
  });

  it("exits 1 and names a migration removed upstream", async () => {
    await rm(join(upstreamDir, "0035_series_every_day.sql"));

    const result = runDrift(upstreamDir);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("0035_series_every_day.sql");
  });
});
