#!/usr/bin/env node
/**
 * Request headers for the Reqall MCP server. With REQALL_API_KEY set, a bearer
 * header; otherwise none, and Grok uses its own browser sign-in.
 */
import { resolveApiKey } from './lib/reqall.mjs';

const key = resolveApiKey(process.env);
process.stdout.write(`${JSON.stringify(key ? { Authorization: `Bearer ${key}` } : {})}\n`);
