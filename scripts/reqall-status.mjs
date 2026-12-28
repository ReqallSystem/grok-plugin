#!/usr/bin/env node
/** Prints Reqall status for a session: reqall-status.mjs SESSION_ID PLUGIN_DATA_DIR */
import { status } from './lib/hooks.mjs';

const [, , id = '', data = ''] = process.argv;
const env = { ...process.env, ...(data && !data.startsWith('$') ? { GROK_PLUGIN_DATA: data } : {}) };
const report = await status(id.startsWith('$') ? process.env.GROK_SESSION_ID ?? '' : id, { env });
process.stdout.write(`${report}\n`);
