/**
 * Session state on disk, for hosts that start a new process for every hook.
 *
 * One small JSON file per session, readable only by the user, removed when the
 * session ends or after a week. A lock keeps parallel hooks from losing each
 * other's updates. It is held only while a change is made, never across a
 * request; a hook that cannot get it in time leaves the state alone.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newSession } from './session.mjs';

const WEEK = 7 * 24 * 60 * 60_000;
const hash = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 32);
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export function openStore(dir, { waitMs = 3_000, staleMs = 30_000 } = {}) {
  const fileOf = (id) => join(dir, `${hash(id)}.json`);

  function readJson(path) {
    try {
      const value = JSON.parse(readFileSync(path, 'utf8'));
      return value && typeof value === 'object' ? value : undefined;
    } catch {
      return undefined;
    }
  }
  function writeJson(path, value) {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const next = `${path}.${process.pid}`;
      writeFileSync(next, JSON.stringify(value), { mode: 0o600 });
      renameSync(next, path);
    } catch { /* fail open: the session goes on untracked */ }
  }
  async function lock(id) {
    const path = `${fileOf(id)}.lock`;
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        mkdirSync(path);
        return () => { try { rmdirSync(path); } catch { /* already gone */ } };
      } catch (error) {
        if (error?.code !== 'EEXIST') return () => {}; // nothing can be stored here, so there is nothing to protect
        if (Date.now() > deadline) return undefined;
        try {
          if (Date.now() - statSync(path).mtimeMs > staleMs) rmdirSync(path);
        } catch { /* its owner released it */ }
        await pause(20);
      }
    }
  }

  return {
    has: (id) => readJson(fileOf(id)) !== undefined,
    read: (id) => ({ ...newSession(), ...readJson(fileOf(id)) }),
    /** Run `change` on the session's state while holding its lock, then save it. Undefined, and nothing done, when another hook keeps the lock. */
    async update(id, change) {
      const unlock = await lock(id);
      if (!unlock) return undefined;
      try {
        const state = { ...newSession(), ...readJson(fileOf(id)) };
        const result = change(state);
        writeJson(fileOf(id), state);
        return result;
      } finally {
        unlock();
      }
    },
    remove(id) {
      rmSync(fileOf(id), { force: true });
    },
    prune(now = Date.now()) {
      try {
        for (const name of readdirSync(dir)) {
          const path = join(dir, name);
          if (now - statSync(path).mtimeMs > WEEK) rmSync(path, { recursive: true, force: true });
        }
      } catch { /* nothing stored yet */ }
    },
    /** A cache of the server's tool list, so that each hook need not ask for it. */
    toolCache: (url) => ({
      read: () => readJson(join(dir, `tools-${hash(url)}.json`)),
      write: (value) => writeJson(join(dir, `tools-${hash(url)}.json`), value),
    }),
  };
}
