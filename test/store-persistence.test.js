import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("concurrent history writes are serialized without losing entries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "signmate-store-"));
  process.env.SIGNMATE_DATA_DIR = dir;
  try {
    const store = await import("../src/store.js?concurrent");
    await Promise.all(Array.from({ length: 25 }, (_, index) => store.addEntry(`site-${index}`, {
      success: true,
      message: `ok-${index}`,
    })));
    const history = await store.getHistory(null, 100);
    assert.equal(history.length, 25);
    assert.equal(JSON.parse(readFileSync(join(dir, "history.json"), "utf-8")).length, 25);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a corrupt history file is reported as empty but never overwritten", async () => {
  const dir = mkdtempSync(join(tmpdir(), "signmate-store-corrupt-"));
  process.env.SIGNMATE_DATA_DIR = dir;
  const file = join(dir, "history.json");
  const corrupt = "{ this is not valid json";
  writeFileSync(file, corrupt);
  try {
    const store = await import("../src/store.js?corrupt");
    assert.deepEqual(await store.getHistory(), []);
    await assert.rejects(
      store.addEntry("site", { success: true, message: "should not overwrite" }),
      /无法安全写入/,
    );
    await assert.rejects(store.clearHistory(), /无法安全写入/);
    assert.equal(readFileSync(file, "utf-8"), corrupt);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
