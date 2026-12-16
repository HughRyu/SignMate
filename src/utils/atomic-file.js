import { randomBytes } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, open, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

function existingModeSync(path) {
  try {
    return statSync(path).mode & 0o777;
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

async function existingMode(path) {
  try {
    return (await stat(path)).mode & 0o777;
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

function temporaryPath(path) {
  return join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
}

function syncDirectory(directory) {
  let fd;
  try {
    fd = openSync(directory, "r");
    fsyncSync(fd);
  } catch {
    // Directory fsync is unavailable on some platforms/filesystems.
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* best effort */ }
    }
  }
}

export function atomicWriteFileSync(path, data, { encoding = "utf-8", mode } = {}) {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const finalMode = mode === undefined ? (existingModeSync(path) ?? 0o600) : mode;
  const temp = temporaryPath(path);
  let fd;
  let renamed = false;
  try {
    fd = openSync(temp, "wx", finalMode);
    fchmodSync(fd, finalMode);
    writeFileSync(fd, data, typeof data === "string" ? { encoding } : undefined);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temp, path);
    renamed = true;
    syncDirectory(directory);
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* already closing */ }
    }
    if (!renamed) {
      try { unlinkSync(temp); } catch { /* temp may not exist */ }
    }
  }
}

export async function atomicWriteFile(path, data, { encoding = "utf-8", mode } = {}) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const finalMode = mode === undefined ? ((await existingMode(path)) ?? 0o600) : mode;
  const temp = temporaryPath(path);
  let handle;
  let renamed = false;
  try {
    handle = await open(temp, "wx", finalMode);
    await handle.chmod(finalMode);
    await handle.writeFile(data, typeof data === "string" ? { encoding } : undefined);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temp, path);
    renamed = true;
    syncDirectory(directory);
  } finally {
    if (handle) {
      try { await handle.close(); } catch { /* already closing */ }
    }
    if (!renamed) {
      try { await unlink(temp); } catch { /* temp may not exist */ }
    }
  }
}
