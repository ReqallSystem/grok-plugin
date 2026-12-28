/**
 * Reqall lifecycle hooks for Grok Build.
 *
 * Grok starts one process per hook, so what a session owes lives in a small
 * file (lib/file-state.mjs). Two facts shape this file:
 *
 * - Grok drops the output of UserPromptSubmit and SessionStart hooks. Context
 *   for a prompt is looked up there, kept, and handed over with the first tool
 *   call that follows.
 * - A subagent has its own session id, which its parent's SubagentStart names.
 *   Its work counts for the session that started it.
 */
import { join } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { extractProjectHint, resolveProjectBinding } from './project-policy.mjs';
import { ReqallClient, endSubscription, readSettings, resolveApiUrl, sessionLabel } from './reqall.mjs';
import {
  beginTurn, bindProject, carryOver, delegateNote, fileNote, mergeTurn, noteReqall, noteWork, reqallCall, saveRequest,
  selectionText, statusText, toolClass, toolPath, turnContext,
} from './session.mjs';
import { openStore } from './file-state.mjs';
import { httpFetch } from './http-fetch.mjs';

const HOST = 'Grok Build';
const LIMIT = 9_900; // Grok clips what a hook tells the model at 10,000 characters
const skills = (name) => `reqall:${name}`;
const labelOf = (id) => sessionLabel('grok', id);
const text = (value) => (typeof value === 'string' ? value : '');

export function stateDir(env = process.env) {
  const data = env.GROK_PLUGIN_DATA || env.CLAUDE_PLUGIN_DATA;
  return data?.trim() ? join(data, 'sessions') : join(tmpdir(), `reqall-grok-${userInfo().username}`);
}

function open(env, fetch) {
  const store = openStore(stateDir(env));
  return { store, client: new ReqallClient({ env, fetch, cache: store.toolCache(resolveApiUrl(env)) }), settings: readSettings(env) };
}

const tell = (event, additionalContext) => (additionalContext
  ? { hookSpecificOutput: { hookEventName: event, additionalContext: additionalContext.slice(0, LIMIT) } } : undefined);

/** Handle one hook event. Returns the JSON reply, or undefined for none. */
export async function handle(input = {}, { env = process.env, fetch = httpFetch } = {}) {
  const event = text(input.hook_event_name);
  const id = text(input.sessionId) || text(input.session_id);
  if (!id) return undefined;
  const { store, client, settings } = open(env, fetch);
  const cwd = text(input.cwd) || text(input.workspaceRoot) || process.cwd();
  const isChild = Boolean(input.subagentType ?? input.agent_type) && event !== 'SubagentStart';
  const root = isChild ? store.read(id).parent : id;

  function bind(state, prompt = '') {
    const chosen = selectionText(prompt);
    state.selected = extractProjectHint(chosen) || state.selected;
    bindProject(state, resolveProjectBinding(cwd, env, chosen, state.selected).name);
  }

  switch (event) {
    case 'SessionStart':
      store.prune();
      return undefined;

    case 'UserPromptSubmit': {
      const prompt = text(input.prompt).trim();
      // Grok also submits prompts of its own when background work reports back.
      if (isChild || !prompt || /^<(system-reminder|task-notification|agent-notification|subagent-notification)\b/i.test(prompt)) return undefined;
      const turn = await store.update(id, (state) => {
        beginTurn(state);
        bind(state, prompt);
        return structuredClone(state);
      });
      if (!turn) return undefined;
      // The lookups run on a copy, so that no other hook waits for them.
      const note = await turnContext(client, turn, {
        prompt, label: labelOf(id), host: HOST, settings, skills, signal: AbortSignal.timeout(12_000),
      });
      await store.update(id, (state) => {
        if (!mergeTurn(state, turn)) return;
        // A turn without tool calls never collected its context: keep it for the next.
        state.pending = [note, state.pending].filter(Boolean).join('\n\n').slice(0, LIMIT);
      });
      return undefined;
    }

    case 'PreToolUse': {
      if (!root) return undefined;
      const tool = text(input.toolName) || text(input.tool_name);
      const args = input.toolInput ?? input.tool_input ?? {};
      const path = ['read', 'edit'].includes(toolClass(tool)) ? toolPath(args) : '';
      let note = Promise.resolve('');
      const pending = await store.update(root, (state) => {
        if (!state.project) bind(state);
        // Marks the file as looked up before its first await, so inside the lock; the request itself runs outside it.
        note = fileNote(client, state, path, { cwd, settings, signal: AbortSignal.timeout(6_000) });
        if (isChild) return '';
        const waiting = state.pending;
        state.pending = '';
        return waiting;
      });
      return tell(event, [await note.catch(() => ''), pending].filter(Boolean).join('\n\n'));
    }

    case 'PostToolUse': {
      if (!root) return undefined;
      const tool = text(input.toolName) || text(input.tool_name);
      const args = input.toolInput ?? input.tool_input ?? {};
      const call = reqallCall(tool, args);
      await store.update(root, (state) => {
        if (!state.project) bind(state);
        if (call) noteReqall(state, call, input.toolResult ?? input.tool_response, { foreign: isChild });
        else noteWork(state, tool, args);
      });
      return undefined;
    }

    case 'SubagentStart': {
      const child = text(input.subagentId) || text(input.agent_id);
      if (!child) return undefined;
      const parent = store.read(id).parent ?? id; // a subagent may start its own
      await store.update(child, (state) => { state.parent = parent; });
      const state = store.read(parent);
      if (!state.project) bind(state);
      return tell(event, delegateNote(state, labelOf(parent), HOST));
    }

    case 'Stop': {
      if (isChild || (input.reason && input.reason !== 'end_turn') || settings.autoPersist === 'off' || !store.has(id)) return undefined;
      // A running subagent wakes the session again, and its work belongs in the same save.
      if ((input.backgroundTasks ?? []).some((task) => task?.type === 'subagent')) return undefined;
      const reason = await store.update(id, (state) => (state.project
        ? saveRequest(state, { label: labelOf(id), intervalMin: settings.persistInterval, skills }) : ''));
      return reason ? { decision: 'block', reason } : undefined;
    }

    case 'PostCompact':
      if (isChild || !store.has(id)) return undefined;
      await store.update(id, (state) => {
        state.pending = carryOver(state, labelOf(id)); // for the rest of this turn
        state.restore = true; // and the full context with the next prompt
      });
      return undefined;

    case 'SessionEnd': {
      const { sub } = store.read(id);
      store.remove(id);
      if (sub) await endSubscription(client, { sub, label: labelOf(id), signal: AbortSignal.timeout(1_000) });
      return undefined;
    }

    default:
      return undefined;
  }
}

/** Status for /reqall-status (F3). */
export async function status(id, { env = process.env, fetch = httpFetch } = {}) {
  const { store, client, settings } = open(env, fetch);
  const reachable = await client.check({ signal: AbortSignal.timeout(5_000) });
  return statusText(store.read(id), {
    host: HOST, label: labelOf(id), configured: client.configured, reachable, settings, url: resolveApiUrl(env),
  });
}
