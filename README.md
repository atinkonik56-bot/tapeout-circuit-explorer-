# TapeOut Circuit Explorer & Verifier

A free, read-only developer tool for [TapeOut](https://tapeout.net) on X Layer (chain 196).
It reads circuits straight from the chain and proves they do what they claim — no wallet,
no gas, no sign-up.

**Live demo:** https://tapeout-circuit-explorer.netlify.app

Built for the **X Layer TapeOut Accelerate** (100,000 USDT prize pool, deadline 7 Dec 2026).

![TapeOut Circuit Explorer logo](tapeout-logo-256.png)

## What it does

1. **Explorer** — reads the TapeOut factory (`0x1f09daefa827f02cbb40967cc91b259763760761`):
   processor count, deploy/protocol fees, sealed status, owner, EIP-1967 implementation,
   market fee. Lists all processors (name, circuit count, tape-out fee, NAND mint price,
   minted/supply, creator); click a row to inspect.
2. **Circuit inspector** — for any processor + circuit ID: `circuitInfo` (nIn, nOut, nState,
   gate count), owner, tokenURI, and the raw on-chain netlist (hex) with a gate-by-gate
   decode for combinational circuits.
3. **Evaluator** — runs `eval(circuitId, inputs)` / `step(circuitId, state, inputs)` as
   read-only `eth_call`s and shows output hex, bits, integer, the exact RPC call, and the
   block number.
4. **Full input-space verifier (the differentiator, ala ViperX)** — fetches the circuit's
   on-chain netlist, simulates it locally in the browser, and checks *every possible
   input* against the on-chain `eval()` result (full space for nIn ≤ 10; sampled 1,000
   random inputs for larger). Pass/fail per input, first mismatches listed, honest verdict.
   Also a truth-table view (nIn ≤ 6).

## Verified on-chain facts (all read live, 2026-11-26)

- Factory: **454 processors**; `isSealed = false` (still upgradeable — the app warns about
  this); owner `0xb3d85b42a045c1a88d800cad0f55d2566a4d3138`; implementation (EIP-1967)
  `0x336e9f0f4c3fee7c8c803377e4dea00293f4ae2a`; deployFee 0.00000001 OKB; protocolFee
  0.000000001 OKB; market fee 1.00%.
- Netlist format reverse-engineered and proven: **7 bytes per NAND gate**
  `[opcode:1][in1: 3 bytes BE][in2: 3 bytes BE]`, opcode 0 = NAND. Wire 0 = constant 0,
  wire 1 = constant 1; input wires start at 2; gate *k* outputs wire `2 + nIn + k`;
  outputs are the last `nOut` gates' outputs, in order. Input/output bytes pack LSB-first.
- Proof: processor #0 ("OnlyTestXLayer") circuit #1 decodes to the classic 4-NAND XOR.
  **Local simulator matched on-chain `eval()` on 39/39 probe inputs.** `step()` 3-arg
  encoding confirmed working on latch circuit #4.
- Live end-to-end test: evaluator `eval(03) → 0x00`, `eval(01) → 0x01` on the XOR circuit;
  **full-space verifier: "✓ VERIFIED — 4 / 4 inputs match the on-chain result" in 0.6s**;
  truth table 00→0, 10→1, 01→1, 11→0 (correct XOR). Zero page errors.

## How to use

No build step, no dependencies, no CDN. Just open `index.html` in a browser (or visit the
live demo above). Every number comes live from the X Layer public RPC
(`https://rpc.xlayer.tech`, fallback `https://xlayerrpc.okx.com`).

1. The factory card and the default circuit (processor #0 "OnlyTestXLayer", circuit #1,
   a 4-gate XOR) load automatically.
2. Pick any processor/circuit, run **eval**, then click **Verify full input space**.

## Cost

**$0.** Static files only, read-only RPC calls, no wallet, no transactions.

## Known limitation

Sequential (latch) circuits (nState > 0) use a different, undocumented 31-byte netlist
encoding the tool does not decode yet. The app shows their info + raw hex, refuses
gate-level simulation with a clear message, and directs users to `step()` — which works
(`eval()` on them reverts with "has latch: use step").

## Why it matters

TapeOut circuits are assembled in a browser canvas and verified by simulation only.
This tool gives builders and auditors on-chain proof instead: the netlist as deployed,
the contract's own `eval()` result, and an exhaustive check of every input — the same
full-space verification pattern ViperX used for its risk circuits on X Layer.
