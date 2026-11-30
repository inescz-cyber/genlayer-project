# Internet Court — frontend

React + TypeScript + Vite app for the AppealableBountyJudge Intelligent
Contract on GenLayer Studionet (chain 61999).

AI jury first, human jury on appeal: a poster locks GEN in escrow with a
numbered rubric, a hunter submits a deliverable with an evidence URL,
GenLayer's AI jury judges it, and a disputed verdict escalates to a Kleros
human jury (Agentic Commerce Court, Arbitrum Sepolia) whose ruling executes
back on GenLayer via the relay in `../relay/`.

## Run

```sh
npm install
npm run dev      # local dev server
npm run build    # production build into dist/
```

## Configure

Copy `.env.example` to `.env`:

```sh
VITE_CONTRACT_ADDRESS=0x24Dac525620FEf55A65508B6F26Bf6B2DE03516b
VITE_GENLAYER_NETWORK=studio
```

`VITE_GENLAYER_NETWORK` is `studio` (Studionet, default) or `bradbury`.
`VITE_GENLAYER_RPC_URL` optionally overrides the chain's default RPC.

## Deploy

The production build is published on GitHub Pages at
https://inescz-cyber.github.io/genlayer-project/internet-court/
(`vite.config.ts` sets `base: '/genlayer-project/internet-court/'`).

## What the app does

- Connect MetaMask (Studionet is added/switched automatically).
- Create a bounty (payable, GEN locked in escrow).
- Submit a deliverable (anyone except the poster).
- Judge (AI jury — anyone can call it once a deliverable is submitted).
- Finalize a judged bounty with no appeal (pays per the GenLayer verdict).
- Cancel an open bounty (poster only, full refund).
- Shows the Kleros appeal state: dispute id links to the Kleros case,
  and the ruling once resolved.

Appeal and resolve are relay-only (see `../relay/relay.js`): the relay
creates the Kleros dispute, records its id on GenLayer, then reads the
ruling on-chain and executes it. The frontend displays that state; it
never calls `appeal_bounty` or `resolve_appeal` itself.

## Proven live

26 Nov 2026, end-to-end on testnet: bounty 1 judged, appealed, Kleros
dispute 220 ruled 0 (GenLayer verdict stands), bounty resolved 'accepted',
hunter paid 1 GEN. Case: https://v2.kleros.builders/#/cases/220

Testnet only — no real funds.
