import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriteFile, atomicWriteFileSync } from "../src/utils/atomic-file.js";

test("atomic file writes preserve mode and leave no temporary files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "signmate-atomic-"));
  try {
    const file = join(dir, "settings.env");
    atomicWriteFileSync(file, "FIRST=1\n", { mode: 0o640 });
    atomicWriteFileSync(file, "SECOND=2\n");
    assert.equal(readFileSync(file, "utf-8"), "SECOND=2\n");
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o640);
    assert.deepEqual(readdirSync(dir), ["settings.env"]);

    await atomicWriteFile(file, "THIRD=3\n");
    assert.equal(readFileSync(file, "utf-8"), "THIRD=3\n");
    assert.deepEqual(readdirSync(dir), ["settings.env"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed atomic write removes its temporary file and keeps the original", () => {
  const dir = mkdtempSync(join(tmpdir(), "signmate-atomic-fail-"));
  try {
    const file = join(dir, "history.json");
    atomicWriteFileSync(file, "original");
    assert.throws(() => atomicWriteFileSync(file, Symbol("invalid")));
    assert.equal(readFileSync(file, "utf-8"), "original");
    assert.deepEqual(readdirSync(dir), ["history.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
