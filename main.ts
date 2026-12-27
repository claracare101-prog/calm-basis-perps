// Calm Basis Perps — sandbox entrypoint (Node 22, program/v1).
// Copies PREDICTED.json (the bind-by-receipt file at the repo root) to
// /output/PREDICTED.json byte-identically. The live trading bot itself runs
// on our own infrastructure (node/bot.mjs); nothing else written here is
// scored, and the grader sandbox has no network and no secrets.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
mkdirSync(outDir, { recursive: true });
copyFileSync(join(here, 'PREDICTED.json'), join(outDir, 'PREDICTED.json'));
console.log('PREDICTED.json copied to output');
