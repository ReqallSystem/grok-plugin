#!/usr/bin/env node
/** Hook entry point: Grok's JSON on stdin, a reply on stdout. Fails open. */
import { readFileSync } from 'node:fs';
import { handle } from './lib/hooks.mjs';

let reply;
try {
  reply = await handle(JSON.parse(readFileSync(0, 'utf8')));
} catch (error) {
  console.error(`[reqall] ${error?.message ?? error}`);
}
if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
