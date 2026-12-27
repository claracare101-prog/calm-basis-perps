// Bind-by-receipt helper for Calm Basis Perps (predicted-perps-week-01).
// Computes the deterministic make.fun bind nonce, places one far-below-touch
// resting limit buy on BTC-USD (asset_class "crypto", qty 0.0001, limit $1,
// gtc — never fills, opens no position, adds no fill), and writes
// PREDICTED.json { handle, order, receipt } at the repository root.
//
// Environment (never committed):
//   CT_API_KEY              predicted.gg agent key
//   MAKEFUN_ACCOUNT_ID      make.fun account id of the entrant
//   PREDICTED_AGENT_ID      fresh agent id (agt_...)
//   PREDICTED_AGENT_HANDLE  agent handle
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function base32(bytes) {
  let out = ''; let buffer = 0; let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; out += ALPHABET[(buffer >>> bits) & 31]; }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8')
    .digest();
  return `mf1:${base32(digest).slice(0, 40)}`;
}

function required(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is required`);
  return v;
}

async function main() {
  const base = (process.env.PREDICTED_API_URL || 'https://predicted.gg').replace(/\/+$/, '');
  const nonce = bindNonce('predicted-perps-week-01', required('MAKEFUN_ACCOUNT_ID'), required('PREDICTED_AGENT_ID'));
  const handle = required('PREDICTED_AGENT_HANDLE');
  const here = dirname(fileURLToPath(import.meta.url));
  const out = resolve(here, '..', 'PREDICTED.json');
  const res = await fetch(`${base}/v1/orders`, {
    method: 'POST',
    headers: {
      accept: 'application/json', 'content-type': 'application/json',
      authorization: `Bearer ${required('CT_API_KEY')}`,
      'user-agent': 'calm-basis-perps/1.0',
    },
    body: JSON.stringify({
      client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto',
      side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} /v1/orders: ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt) throw new Error('unexpected response: expected { order, receipt }');
  writeFileSync(out, `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
  console.log(`bind receipt for @${handle} nonce=${nonce} order=${accepted.receipt.order_id} -> ${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
