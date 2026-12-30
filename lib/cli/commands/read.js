'use strict';

/** Reading one session: summary, search, read, peek. */

const { usage } = require('../../util/errors');
const { emit } = require('../output');
const { findTarget, onTarget, wholeNumber } = require('../target');
const json = require('../../output/json');
const view = require('../../output/text');

async function peek(parsed, deps) {
  const lines = wholeNumber(parsed.opts.lines, '--lines');
  if (lines === 0) throw usage('--lines takes a positive number');
  const t = await findTarget(parsed.positional[0], parsed.opts, deps);
  const r = await onTarget(t, { op: 'peek', lines }, deps);
  emit(parsed.opts, view.peekView(r, { full: parsed.opts.full }), json.peekJson(r));
  return 0;
}

async function summary(parsed, deps) {
  const prompts = wholeNumber(parsed.opts.prompts, '--prompts');
  const t = await findTarget(parsed.positional[0], parsed.opts, deps);
  const r = await onTarget(t, { op: 'summary', prompts }, deps);
  emit(parsed.opts, view.summaryView(r, { full: parsed.opts.full }), json.summaryJson(r));
  return 0;
}

async function search(parsed, deps) {
  const [name, ...words] = parsed.positional;
  const all = [...words, ...parsed.after];
  if (!name || !all.length) throw usage('agents search <name|id> <words...>');
  const limit = wholeNumber(parsed.opts.limit, '--limit');
  if (limit === 0) throw usage('--limit takes a positive number');
  const offset = wholeNumber(parsed.opts.offset, '--offset');
  const t = await findTarget(name, parsed.opts, deps);
  const r = await onTarget(t, { op: 'search', words: all, limit, offset, tools: Boolean(parsed.opts.tools) }, deps);
  emit(parsed.opts, view.searchView(r), json.searchJson(r));
  return 0;
}

async function read(parsed, deps) {
  const name = parsed.positional[0];
  const turns = parsed.opts.turns !== undefined ? parsed.opts.turns : parsed.positional[1];
  if (!name || turns === undefined) throw usage('agents read <name|id> --turns A-B (or one turn, or A- to the end)');
  const t = await findTarget(name, parsed.opts, deps);
  const r = await onTarget(t, { op: 'read', turns: String(turns), tools: Boolean(parsed.opts.tools) }, deps);
  emit(parsed.opts, view.readView(r), json.readJson(r));
  return 0;
}

module.exports = { peek, summary, search, read };
