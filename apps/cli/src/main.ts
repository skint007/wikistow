#!/usr/bin/env node
// `wikistow`: the agent CLI. Runs on its own, with no desktop app, daemon or
// local server (wikistow.md, Architecture).
import { run } from './cli.ts';
import { nodeIo } from './node-io.ts';
import { updateLater } from './update.ts';

// Started first, so an MCP server running for days still updates.
updateLater(process.argv.slice(2), process.env);
process.exitCode = await run(process.argv.slice(2), nodeIo());
