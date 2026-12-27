// Steady Trend Perps — sandbox entrypoint (Node 22, stdlib only).
//
// This sandbox is offline and holds no secrets, so the entrypoint's whole
// job is to surface the signed receipt binding this repo to our agent on
// predicted.gg. It parses PREDICTED.json from the repository root, checks
// the handle, resting bind order and signed receipt are all present, and
// writes the receipt to the output directory. The perpetuals bot trades
// live from node/bot.mjs on our own machine; nothing here opens a socket.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const repoDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const source = join(repoDir, 'PREDICTED.json');

let parsed: { handle?: unknown; order?: unknown; receipt?: unknown };
try {
  parsed = JSON.parse(readFileSync(source, 'utf8'));
} catch (err) {
  console.error(`could not parse ${source}: ${(err as Error).message}`);
  process.exit(1);
}

const problems: string[] = [];
if (typeof parsed.handle !== 'string' || parsed.handle.length === 0) problems.push('handle');
if (!parsed.order) problems.push('bind order');
if (!parsed.receipt) problems.push('signed receipt');
if (problems.length > 0) {
  console.error(`binding receipt incomplete, missing: ${problems.join(', ')}`);
  process.exit(1);
}

// Emit pretty-printed JSON so a human judge can eyeball the binding
// without tooling; the checker parses it either way.
mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, 'PREDICTED.json'), JSON.stringify(parsed, null, 2) + '\n');
console.log(`binding receipt for @${parsed.handle as string} copied to ${outputDir}`);
