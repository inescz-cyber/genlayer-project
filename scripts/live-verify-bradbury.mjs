// Live verification of the fixed BountyJudge on Bradbury testnet.
//
// What it does (testnet only, no real funds):
//   1. create_bounty (poster = deployer, 0.1 GEN reward) on the new contract
//   2. submit_deliverable (hunter account) -> bounty becomes "submitted"
//   3. recover_bounty (poster, BEFORE the 7-day timeout) -> must FAIL with
//      "Recovery timeout has not elapsed" (proves the new code is live and
//      the timeout is enforced). The 7-day success path cannot be tested
//      live without waiting; it is proven by the Direct Mode tests
//      (vm.warp) instead.
//   4. (best effort) read get_bounty_count / get_bounty via gen_call —
//      currently blocked because the public Bradbury RPC
//      (rpc.testnet-chain.genlayer.com) does not expose gen_call.
//
// Secrets: keystores + password files are read from their standard paths
// and decrypted IN MEMORY ONLY. Nothing secret is ever printed or written.
// Keystore password files: ~/.config/genlayer-bountyjudge/password (deployer)
// and ~/.config/genlayer-bountyjudge/hunter-password (hunter).
//
// SDK note (2026-11-29): the frontend's genlayer-js 1.1.8 targets a STALE
// Bradbury consensus contract (0x0112...) and its writes never reach the
// live consensus. This script uses genlayer-js 2.2.0 (live consensus
// 0x0f4F..., same generation as CLI 0.40.1). After the frontend is upgraded
// to genlayer-js 2.x, repoint these imports at the frontend's node_modules.
//
// Usage (from the repo root):
//   node scripts/live-verify-bradbury.mjs [contractAddress]
import { readFileSync } from "node:fs";
import { scryptSync, createDecipheriv } from "node:crypto";
import { createClient, chains } from "/tmp/gljs2/package/dist/index.js";
import {
  keccak256,
  bytesToHex,
} from "/tmp/gljs2/package/node_modules/viem/_esm/index.js";
import { privateKeyToAccount } from "/tmp/gljs2/package/node_modules/viem/_esm/accounts/index.js";

const RPC = process.env.GL_RPC || "https://rpc.testnet-chain.genlayer.com";
const CHAIN = chains[process.env.GL_CHAIN || "testnetBradbury"];
const CONTRACT =
  process.argv[2] || "0x6C83dC7A10642Af8241E4Fd7520dD41B666Dd4dE";
const REWARD_WEI = 100000000000000000n; // 0.1 GEN (reward = gl.message.value)
const HOME = process.env.HOME;

function loadAccount(keystorePath, passwordPath, label) {
  const ks = JSON.parse(readFileSync(keystorePath, "utf8"));
  const password = readFileSync(passwordPath, "utf8").trim();
  const crypto = ks.Crypto || ks.crypto;
  const kp = crypto.kdfparams;
  const derived = scryptSync(
    Buffer.from(password),
    Buffer.from(kp.salt, "hex"),
    kp.dklen,
    { N: kp.n, r: kp.r, p: kp.p, maxmem: 512 * 1024 * 1024 },
  );
  const ciphertext = Buffer.from(crypto.ciphertext, "hex");
  const mac = keccak256(
    new Uint8Array(Buffer.concat([derived.subarray(16, 32), ciphertext])),
  );
  if (mac.toLowerCase() !== `0x${crypto.mac}`.toLowerCase()) {
    throw new Error(`keystore MAC mismatch for ${label}`);
  }
  const iv = Buffer.from(crypto.cipherparams.iv, "hex");
  const decipher = createDecipheriv("aes-128-ctr", derived.subarray(0, 16), iv);
  const pk = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const account = privateKeyToAccount(bytesToHex(new Uint8Array(pk)));
  console.log(`${label} unlocked: ${account.address}`);
  return account;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Best-effort read (works on Studionet; gen_call is missing on Bradbury's public RPC). */
async function tryRead(client, functionName, args = []) {
  try {
    const out = await client.readContract({ address: CONTRACT, functionName, args });
    console.log(`   read ${functionName} =>`, JSON.stringify(out, (k, v) => typeof v === "bigint" ? v.toString() + "n" : v).slice(0, 600));
    return out;
  } catch (e) {
    console.log(`   read ${functionName} unavailable: ${String(e?.message || e).slice(0, 100)}`);
    return null;
  }
}

const FEE_MULT = BigInt(process.env.FEE_MULT || "1");
const ONLY = (process.env.ONLY || "all").split(",");

/** Estimate fees for a write, then send it. Fees are mandatory on Bradbury. */
async function writeWithFees(client, account, call) {
  let fees;
  try {
    fees = await client.estimateTransactionFeesForWrite({
      account,
      address: call.address,
      functionName: call.functionName,
      args: call.args,
      value: call.value ?? 0n,
    });
  } catch (e) {
    // A reverting call (e.g. recover before timeout) can break the
    // method-specific simulation; fall back to the generic preset.
    console.log(
      `   (fee simulation for ${call.functionName} failed: ${String(e?.message || e).slice(0, 120)} — using generic preset)`,
    );
    fees = await client.estimateTransactionFees();
  }
  if (FEE_MULT !== 1n) {
    const d = fees.distribution;
    fees = {
      ...fees,
      distribution: {
        ...d,
        leaderTimeunitsAllocation: (BigInt(d.leaderTimeunitsAllocation) * FEE_MULT).toString(),
        validatorTimeunitsAllocation: (BigInt(d.validatorTimeunitsAllocation) * FEE_MULT).toString(),
      },
      feeValue: BigInt(fees.feeValue) * FEE_MULT,
    };
  }
  console.log(
    `   fees: distribution leader=${fees.distribution?.leaderTimeunitsAllocation} validator=${fees.distribution?.validatorTimeunitsAllocation} feeValue=${fees.feeValue}`,
  );
  return client.writeContract({ account, ...call, fees });
}

/** Poll getTransaction until the lifecycle reaches "decided" (or timeout). */
async function waitDecided(client, hash, label, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const tx = await client.getTransaction({ hash });
    const state = tx?.lifecycle?.state || tx?.statusName || "?";
    if (i % 4 === 0 || state === "decided") {
      console.log(
        `  [${label}] poll ${i}: state=${state} statusName=${tx?.statusName} outcome=${tx?.lifecycle?.outcome} result=${tx?.resultName} exec=${tx?.txExecutionResultName}`,
      );
    }
    if (state === "decided") return tx;
    await sleep(5000);
  }
  throw new Error(`${label}: transaction ${hash} not decided after ${tries} polls`);
}

const summary = { contract: CONTRACT, steps: {} };

const deployer = loadAccount(
  `${HOME}/.genlayer/keystores/bountyjudge-deployer.json`,
  `${HOME}/.config/genlayer-bountyjudge/password`,
  "deployer (poster)",
);
const hunter = loadAccount(
  `${HOME}/.genlayer/keystores/bountyjudge-hunter.json`,
  `${HOME}/.config/genlayer-bountyjudge/hunter-password`,
  "hunter",
);

const posterClient = createClient({
  chain: CHAIN,
  endpoint: RPC,
  account: deployer,
});
const hunterClient = createClient({
  chain: CHAIN,
  endpoint: RPC,
  account: hunter,
});

// 1. create_bounty (payable, value must equal reward_amount)
if (ONLY.includes("all") || ONLY.includes("create")) {
console.log("1. create_bounty (0.1 GEN) ...");
const createHash = await writeWithFees(posterClient, deployer, {
  address: CONTRACT,
  functionName: "create_bounty",
  args: [
    "Steward fix live test",
    "1) Test bounty is created. 2) Submission is recorded.",
  ],
  value: REWARD_WEI,
});
console.log(`   tx: ${createHash}`);
const createTx = await waitDecided(posterClient, createHash, "create_bounty");
summary.steps.create_bounty = {
  hash: createHash,
  statusName: createTx.statusName,
  outcome: createTx.lifecycle?.outcome,
  exec: createTx.txExecutionResultName,
};

  // Read-back (Studionet only).
  await tryRead(posterClient, "get_bounty_count");
  await tryRead(posterClient, "get_bounty", [0]);
} // end create
// Fresh contract -> first bounty id is 0.
const BOUNTY_ID = 0;

// 2. submit_deliverable as hunter
if (ONLY.includes("all") || ONLY.includes("submit")) {
console.log("2. submit_deliverable (hunter) ...");
const submitHash = await writeWithFees(hunterClient, hunter, {
  address: CONTRACT,
  functionName: "submit_deliverable",
  args: [BOUNTY_ID, "Test deliverable", "https://example.com/steward-fix-test"],
  value: 0n,
});
console.log(`   tx: ${submitHash}`);
const submitTx = await waitDecided(hunterClient, submitHash, "submit_deliverable");
summary.steps.submit_deliverable = {
  hash: submitHash,
  statusName: submitTx.statusName,
  outcome: submitTx.lifecycle?.outcome,
  exec: submitTx.txExecutionResultName,
};

  // Read-back (Studionet only).
  await tryRead(posterClient, "get_bounty", [0]);
} // end submit
// 3. Simulate recover_bounty before timeout (best effort; may fail on this RPC)
console.log("3. simulate recover_bounty (poster, before timeout) ...");
try {
  const sim = await posterClient.simulateWriteContract({
    account: deployer,
    address: CONTRACT,
    functionName: "recover_bounty",
    args: [BOUNTY_ID],
  });
  summary.steps.simulate_recover = { result: String(sim).slice(0, 500) };
  console.log(`   simulate returned: ${String(sim).slice(0, 300)}`);
} catch (e) {
  summary.steps.simulate_recover = {
    error: String(e?.message || e).slice(0, 500),
  };
  console.log(`   simulate error: ${String(e?.message || e).slice(0, 300)}`);
}

// 4. Real recover_bounty before timeout -> MUST fail/revert.
if (ONLY.includes("all") || ONLY.includes("recover")) {
console.log("4. recover_bounty (poster, before timeout) — expect failure ...");
try {
  const recoverHash = await writeWithFees(posterClient, deployer, {
    address: CONTRACT,
    functionName: "recover_bounty",
    args: [BOUNTY_ID],
    value: 0n,
  });
  console.log(`   tx: ${recoverHash}`);
  const recoverTx = await waitDecided(posterClient, recoverHash, "recover_bounty");
  summary.steps.recover_bounty = {
    hash: recoverHash,
    statusName: recoverTx.statusName,
    outcome: recoverTx.lifecycle?.outcome,
    exec: recoverTx.txExecutionResultName,
    resultName: recoverTx.resultName,
  };
  console.log(
    `   recover decided: status=${recoverTx.statusName} outcome=${recoverTx.lifecycle?.outcome} exec=${recoverTx.txExecutionResultName}`,
  );
} catch (e) {
  summary.steps.recover_bounty = {
    error: String(e?.message || e).slice(0, 800),
  };
  console.log(`   recover call error: ${String(e?.message || e).slice(0, 500)}`);
}

} // end recover
console.log("\n=== SUMMARY ===");
console.log(JSON.stringify(summary, null, 2));
