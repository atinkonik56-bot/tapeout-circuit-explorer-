/* TapeOut Circuit Explorer & Verifier — X Layer (chain 196)
   Read-only. No wallet, no signing, no transactions.
   All data comes live from the X Layer public RPC via eth_call. */

"use strict";

const FACTORY = "0x1f09daefa827f02cbb40967cc91b259763760761";
const MARKET = "0xd89f358c48a7B632c9845af2a02A32eB90DD75DB";
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const RPCS = ["https://rpc.xlayer.tech", "https://xlayerrpc.okx.com"];

const SEL = {
  cpuCount: "0xa94da8a7", cpuAt: "0x4bc7cbbd",
  deployFee: "0xeb2a5d2c", protocolFee: "0xb0e21e8a",
  isSealed: "0x631f9852", owner: "0x8da5cb5b",
  nextId: "0x61b8ce8c", tapeoutFee: "0xadfb2b69", transistors: "0x6fbd1719",
  name: "0x06fdde03", symbol: "0x95d89b41",
  mintPrice: "0x6817c76c", minted: "0x4f02c420",
  supplyCap: "0x8f770ad0", creator: "0x02d05d3f",
  eval: "0x934d06ea", step: "0xe8281a1a",
  circuitInfo: "0x084d60f1", netlist: "0x3fc4be56",
  tokenURI: "0xc87b56dd", ownerOf: "0x6352211e",
  feeBps: "0x24a9d853", nextListingId: "0xaaccf1ec",
};

const state = {
  rpcUrl: RPCS[0],
  processor: null,      // selected processor address
  procIndex: null,
  procName: "",
  circuitId: null,
  info: null,           // {nIn, nOut, nState, gates}
  netlist: null,        // Uint8Array
  gates: null,          // decoded gates
  procCursor: 0,        // next processor index to load
};

/* ---------------- RPC layer ---------------- */

let rpcSeq = 0;
async function rpc(method, params) {
  const urls = [state.rpcUrl, ...RPCS.filter(u => u !== state.rpcUrl)];
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcSeq, method, params }),
      });
      if (!res.ok) throw new Error("HTTP " + res.status + " from " + url);
      const j = await res.json();
      if (j.error) throw new Error("RPC: " + (j.error.message || JSON.stringify(j.error)));
      state.rpcUrl = url;
      return j.result;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
async function ethCall(to, data, block = "latest") {
  return rpc("eth_call", [{ to, data }, block]);
}
async function ethGetStorageAt(addr, slot, block = "latest") {
  return rpc("eth_getStorageAt", [addr, slot, block]);
}

/* ---------------- ABI helpers ---------------- */

function hexToBytes(hex) {
  hex = String(hex).replace(/^0x/, "");
  if (hex.length % 2) hex = "0" + hex;
  const b = new Uint8Array(hex.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.substr(i * 2, 2), 16);
  return b;
}
function bytesToHex(b) {
  return "0x" + [...b].map(x => x.toString(16).padStart(2, "0")).join("");
}
function encUint256(n) { return BigInt(n).toString(16).padStart(64, "0"); }
function wordToBigInt(res) { return BigInt(res); }
function wordToAddr(res) { return "0x" + res.slice(-40).toLowerCase(); }
function wordToBool(res) { return BigInt(res) === 1n; }
function decodeStringReturn(res) {
  const len = Number(BigInt("0x" + res.slice(66, 130)));
  return new TextDecoder().decode(hexToBytes("0x" + res.slice(130, 130 + len * 2)));
}
function decodeBytesReturn(res) {
  const len = Number(BigInt("0x" + res.slice(66, 130)));
  return hexToBytes("0x" + res.slice(130, 130 + len * 2));
}
function decodeRevert(err) {
  const m = String(err && err.message || err);
  const i = m.indexOf("0x08c379a0");
  if (i >= 0) {
    try {
      const hex = m.slice(i);
      const len = parseInt(hex.slice(74, 138), 16);
      const txt = new TextDecoder().decode(hexToBytes("0x" + hex.slice(138, 138 + len * 2)));
      return "reverted: " + txt;
    } catch (_) { /* fall through */ }
  }
  return m;
}
function encBytesArg(b) {
  const pad = (32 - (b.length % 32)) % 32;
  return "0000000000000000000000000000000000000000000000000000000000000040"
    + b.length.toString(16).padStart(64, "0")
    + [...b].map(x => x.toString(16).padStart(2, "0")).join("")
    + "00".repeat(pad);
}
function evalCalldata(id, inputBytes) {
  return SEL.eval + encUint256(id) + encBytesArg(inputBytes);
}
function stepCalldata(id, stateBytes, inputBytes) {
  const sPad = (32 - (stateBytes.length % 32)) % 32;
  const off2 = 0x60 + 32 + stateBytes.length + sPad;
  const sHex = [...stateBytes].map(x => x.toString(16).padStart(2, "0")).join("") + "00".repeat(sPad);
  const iPad = (32 - (inputBytes.length % 32)) % 32;
  const iHex = [...inputBytes].map(x => x.toString(16).padStart(2, "0")).join("") + "00".repeat(iPad);
  return SEL.step + encUint256(id) + encUint256(0x60) + encUint256(off2)
    + encUint256(stateBytes.length) + sHex + encUint256(inputBytes.length) + iHex;
}
function formatOKB(wei) {
  const w = BigInt(wei);
  if (w === 0n) return "0 OKB";
  const whole = w / 10n ** 18n;
  const frac = (w % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  const okb = whole.toString() + (frac ? "." + frac : "");
  // Never round a non-zero fee down to 0: tiny fees show full precision
  // plus the raw wei value.
  if (whole === 0n) return okb + " OKB (" + Number(w).toLocaleString("en-US") + " wei)";
  return okb + " OKB";
}
function shortAddr(a) { return a ? a.slice(0, 6) + "…" + a.slice(-4) : "—"; }
function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

/* ---------------- Netlist: parse + simulate ----------------
   On-chain netlist layout (reverse-engineered from processor #0 circuit #1,
   a 4-gate XOR, and cross-checked against live eval() results):
   - 7 bytes per NAND gate: [opcode:1][in1: 3 bytes BE][in2: 3 bytes BE]
     opcode 0 = NAND. (Other opcodes, if any, are reported, not guessed.)
   - Wire 0 = constant 0, wire 1 = constant 1.
   - Input wires start at 2: input i lives on wire 2+i.
   - Gate k outputs wire 2 + nIn + k.
   - Circuit outputs are the last nOut gates' outputs, in order.
   Input bytes pack LSB-first: bit 0 of byte 0 = first input wire.
   Output bytes pack the same way. */

function parseNetlist(bytes) {
  if (bytes.length % 7 !== 0) throw new Error("netlist length " + bytes.length + " is not a multiple of 7");
  const gates = [];
  for (let i = 0; i < bytes.length; i += 7) {
    const op = bytes[i];
    const in1 = (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3];
    const in2 = (bytes[i + 4] << 16) | (bytes[i + 5] << 8) | bytes[i + 6];
    gates.push({ op, in1, in2 });
  }
  return gates;
}
function inputBitsFromBytes(bytes, nIn) {
  const bits = [];
  for (let i = 0; i < nIn; i++) {
    const byte = bytes[Math.floor(i / 8)] || 0;
    bits.push((byte >> (i % 8)) & 1);
  }
  return bits;
}
function bitsToBytes(bits) {
  const b = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, i) => { if (bit) b[Math.floor(i / 8)] |= (1 << (i % 8)); });
  return b;
}
function simulate(gates, nIn, nOut, inputBits) {
  const wires = new Map([[0, false], [1, true]]);
  for (let i = 0; i < nIn; i++) wires.set(2 + i, !!inputBits[i]);
  for (let k = 0; k < gates.length; k++) {
    const g = gates[k];
    if (g.op !== 0) throw new Error("unsupported opcode " + g.op + " at gate " + k + " (only NAND=0 is simulated)");
    const a = wires.get(g.in1), b = wires.get(g.in2);
    if (a === undefined || b === undefined) throw new Error("gate " + k + " references unknown wire");
    wires.set(2 + nIn + k, !(a && b));
  }
  const out = [];
  const start = 2 + nIn + gates.length - nOut;
  for (let i = 0; i < nOut; i++) {
    const v = wires.get(start + i);
    if (v === undefined) throw new Error("output wire " + (start + i) + " is undefined");
    out.push(v ? 1 : 0);
  }
  return out;
}
function bitsToString(bits) { return bits.map(b => b ? "1" : "0").join(""); }

/* ---------------- UI helpers ---------------- */

function $(id) { return document.getElementById(id); }
function showErr(id, err) {
  const el = $(id);
  if (!err) { el.hidden = true; el.textContent = ""; return; }
  el.hidden = false;
  el.textContent = "Error: " + decodeRevert(err);
}
function setNet(ok, label) {
  $("netdot").className = "dot" + (ok === true ? " ok" : ok === false ? " bad" : "");
  $("netlabel").textContent = label;
}

/* ---------------- Network status ---------------- */

async function refreshNet() {
  try {
    const chain = await rpc("eth_chainId", []);
    const block = await rpc("eth_blockNumber", []);
    const n = Number(BigInt(chain));
    if (n !== 196) { setNet(false, "Wrong chain: " + n); return; }
    setNet(true, "X Layer · chain 196 · " + state.rpcUrl.replace("https://", ""));
    $("blockpill").textContent = "block " + Number(BigInt(block)).toLocaleString("en-US");
  } catch (e) {
    setNet(false, "RPC unreachable");
  }
}

/* ---------------- Factory ---------------- */

async function loadFactory() {
  showErr("factory-err", null);
  $("factory-warn").hidden = true;
  try {
    const [count, deployFee, protoFee, sealed, owner, impl, feeBps] = await Promise.all([
      ethCall(FACTORY, SEL.cpuCount).then(wordToBigInt),
      ethCall(FACTORY, SEL.deployFee).then(wordToBigInt),
      ethCall(FACTORY, SEL.protocolFee).then(wordToBigInt),
      ethCall(FACTORY, SEL.isSealed).then(wordToBool),
      ethCall(FACTORY, SEL.owner).then(wordToAddr),
      ethGetStorageAt(FACTORY, IMPL_SLOT).then(r => "0x" + r.slice(-40)),
      ethCall(MARKET, SEL.feeBps).then(wordToBigInt),
    ]);
    $("f-count").textContent = Number(count).toLocaleString("en-US");
    $("f-deployfee").textContent = formatOKB(deployFee);
    $("f-protofee").textContent = formatOKB(protoFee);
    $("f-sealed").textContent = sealed ? "Yes — sealed" : "No — still upgradeable";
    $("f-owner").textContent = owner;
    $("f-impl").textContent = impl;
    $("f-marketfee").textContent = (Number(feeBps) / 100).toFixed(2) + "%";
    if (!sealed) {
      const w = $("factory-warn");
      w.hidden = false;
      w.textContent = "Note: the factory is NOT sealed — the owner (multisig) can still upgrade it. Verify the implementation yourself before trusting results for real money.";
    }
  } catch (e) { showErr("factory-err", e); }
}

/* ---------------- Processors ---------------- */

async function readProcessor(index) {
  const addr = wordToAddr(await ethCall(FACTORY, SEL.cpuAt + encUint256(index)));
  const [name, nextId, tapeoutFee, trAddr] = await Promise.all([
    ethCall(addr, SEL.name).then(decodeStringReturn).catch(() => ""),
    ethCall(addr, SEL.nextId).then(wordToBigInt),
    ethCall(addr, SEL.tapeoutFee).then(wordToBigInt),
    ethCall(addr, SEL.transistors).then(wordToAddr),
  ]);
  const [mintPrice, minted, supplyCap, creator] = await Promise.all([
    ethCall(trAddr, SEL.mintPrice).then(wordToBigInt),
    ethCall(trAddr, SEL.minted).then(wordToBigInt),
    ethCall(trAddr, SEL.supplyCap).then(wordToBigInt),
    ethCall(trAddr, SEL.creator).then(wordToAddr),
  ]);
  return { index, addr, name, nextId, tapeoutFee, trAddr, mintPrice, minted, supplyCap, creator };
}

function procRow(p) {
  const tr = document.createElement("tr");
  const free = p.mintPrice === 0n;
  const left = p.supplyCap - p.minted;
  tr.innerHTML =
    "<td>" + p.index + "</td>" +
    "<td>" + esc(p.name || "—") + "</td>" +
    "<td class=\"mono\">" + esc(shortAddr(p.addr)) + "</td>" +
    "<td>" + Number(p.nextId).toLocaleString("en-US") + "</td>" +
    "<td>" + esc(formatOKB(p.tapeoutFee)) + "</td>" +
    "<td class=\"" + (free ? "free" : "") + "\">" + (free ? "FREE" : formatOKB(p.mintPrice)) + "</td>" +
    "<td>" + Number(p.minted).toLocaleString("en-US") + " / " + Number(p.supplyCap).toLocaleString("en-US") +
    (free && left > 0n ? " · <span class=\"free\">" + Number(left).toLocaleString("en-US") + " left</span>" : "") + "</td>" +
    "<td class=\"mono\">" + esc(shortAddr(p.creator)) + "</td>";
  tr.title = p.addr;
  tr.addEventListener("click", () => {
    document.querySelectorAll("#proc-body tr").forEach(r => r.classList.remove("sel"));
    tr.classList.add("sel");
    state.processor = p.addr; state.procIndex = p.index; state.procName = p.name;
    $("ci-proc").value = p.addr;
    $("ci-id").value = 1;
    loadCircuit();
    $("circuit-card").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  return tr;
}

async function loadProcessors(count) {
  showErr("proc-err", null);
  const btn = $("proc-load"), more = $("proc-more");
  btn.disabled = true; more.disabled = true;
  const start = state.procCursor;
  const body = $("proc-body");
  if (start === 0) body.innerHTML = "";
  $("proc-status").textContent = "Loading processors " + start + "–" + (start + count - 1) + "…";
  let loaded = 0;
  const queue = [];
  for (let i = 0; i < count; i++) queue.push(start + i);
  // bounded concurrency, progressive rendering
  const CONC = 6;
  let next = 0;
  async function worker() {
    while (next < queue.length) {
      const idx = queue[next++];
      try {
        const p = await readProcessor(idx);
        body.appendChild(procRow(p));
        loaded++;
        $("proc-status").textContent = "Loaded " + loaded + " / " + count + " (processors " + start + "–" + (start + count - 1) + ")";
      } catch (e) {
        const tr = document.createElement("tr");
        tr.innerHTML = "<td>" + idx + "</td><td colspan=\"7\" class=\"muted\">failed to read: " + esc(decodeRevert(e)) + "</td>";
        body.appendChild(tr);
      }
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  state.procCursor = start + count;
  $("proc-status").textContent = "Showing processors up to #" + (state.procCursor - 1) + ". Click a row to inspect its circuits.";
  btn.disabled = false; more.disabled = false;
}

/* ---------------- Circuit inspector ---------------- */

async function loadCircuit() {
  showErr("ci-err", null);
  const proc = $("ci-proc").value.trim();
  const cid = Number($("ci-id").value);
  if (!/^0x[0-9a-fA-F]{40}$/.test(proc)) { showErr("ci-err", "Processor address is not a valid 0x address."); return; }
  if (!Number.isInteger(cid) || cid < 0) { showErr("ci-err", "Circuit ID must be a non-negative integer."); return; }
  try {
    const [infoRaw, netlistRaw, owner, uri, pname] = await Promise.all([
      ethCall(proc, SEL.circuitInfo + encUint256(cid)),
      ethCall(proc, SEL.netlist + encUint256(cid)),
      ethCall(proc, SEL.ownerOf + encUint256(cid)).then(wordToAddr).catch(() => "—"),
      ethCall(proc, SEL.tokenURI + encUint256(cid)).then(decodeStringReturn).catch(() => ""),
      ethCall(proc, SEL.name).then(decodeStringReturn).catch(() => ""),
    ]);
    const nIn = Number(BigInt("0x" + infoRaw.slice(2, 66)));
    const nOut = Number(BigInt("0x" + infoRaw.slice(66, 130)));
    const nState = Number(BigInt("0x" + infoRaw.slice(130, 194)));
    const gateCount = Number(BigInt("0x" + infoRaw.slice(194, 258)));
    const netlist = decodeBytesReturn(netlistRaw);
    let gates = null, gateErr = null;
    try { gates = parseNetlist(netlist); }
    catch (e) { gateErr = e.message; }
    state.processor = proc; state.circuitId = cid;
    state.info = { nIn, nOut, nState, gateCount };
    state.netlist = netlist; state.gates = gates; state.procName = pname;
    $("ci-grid").hidden = false;
    $("ci-pname").textContent = (pname || "—") + "  ·  " + proc;
    $("ci-owner").textContent = owner;
    $("ci-nin").textContent = nIn;
    $("ci-nout").textContent = nOut;
    $("ci-nstate").textContent = nState;
    $("ci-gates").textContent = gateCount + (gates ? " (netlist has " + gates.length + " decoded gates)" : " (netlist uses the sequential/latch encoding — see below)");
    $("ci-nlbytes").textContent = netlist.length + " bytes";
    $("ci-uri").textContent = uri || "(empty)";
    $("ci-netlist-hex").textContent = bytesToHex(netlist);
    if (gates) {
      const lines = gates.map((g, k) => {
        const out = 2 + nIn + k;
        return "gate " + String(k).padStart(3, " ") + ": NAND( wire " + g.in1 + ", wire " + g.in2 + " )  ->  wire " + out + (g.op !== 0 ? "   [opcode " + g.op + " — not NAND, simulation will refuse]" : "");
      });
      lines.push("inputs: wires 2.." + (2 + nIn - 1) + "  ·  outputs: wires " + (2 + nIn + gates.length - nOut) + ".." + (2 + nIn + gates.length - 1) + " (last " + nOut + " gate output" + (nOut === 1 ? "" : "s") + ")");
      $("ci-gates-pre").textContent = lines.join("\n");
    } else {
      $("ci-gates-pre").textContent =
        "This circuit contains latches (nState = " + nState + "). Its on-chain netlist is " + netlist.length +
        " bytes (" + gateErr + ") — sequential circuits use a different netlist encoding than the 7-bytes-per-NAND layout, so no gate-by-gate decode is shown.\n" +
        "Use step() in the Evaluator below to run it (eval() will revert with “has latch: use step”). Full-space verification covers combinational circuits only.";
    }
    $("ci-gatelist").hidden = false;
  } catch (e) { showErr("ci-err", e); }
}

/* ---------------- Evaluator ---------------- */

function parseHexInput(str) {
  const s = str.trim().replace(/^0x/, "").replace(/\s+/g, "");
  if (s === "") return new Uint8Array(0);
  if (!/^[0-9a-fA-F]+$/.test(s) || s.length % 2) throw new Error("input is not valid hex (use an even number of hex digits, e.g. 01 or 0503)");
  return hexToBytes("0x" + s);
}

async function runEval(isStep) {
  showErr("ev-err", null);
  if (!state.processor || state.circuitId === null || !state.info) {
    showErr("ev-err", "Load a circuit first (Circuit inspector above).");
    return;
  }
  let inputBytes, stateBytes;
  try {
    inputBytes = parseHexInput($("ev-input").value);
    stateBytes = parseHexInput($("ev-state").value);
  } catch (e) { showErr("ev-err", e.message); return; }
  const to = state.processor, id = state.circuitId;
  const data = isStep ? stepCalldata(id, stateBytes, inputBytes) : evalCalldata(id, inputBytes);
  try {
    const block = await rpc("eth_blockNumber", []);
    const res = await ethCall(to, data, block);
    $("ev-out").hidden = false;
    $("ev-call").textContent = "eth_call  to " + to + "  data " + data + "  @ block " + Number(BigInt(block)).toLocaleString("en-US");
    $("ev-block").textContent = Number(BigInt(block)).toLocaleString("en-US");
    if (isStep) {
      // step returns (bytes newState, bytes outputs): two dynamic values
      const off1 = Number(BigInt("0x" + res.slice(2, 66)));
      const off2 = Number(BigInt("0x" + res.slice(66, 130)));
      const len1 = Number(BigInt("0x" + res.slice(2 + off1 * 2, 2 + off1 * 2 + 64)));
      const st = hexToBytes("0x" + res.slice(2 + off1 * 2 + 64, 2 + off1 * 2 + 64 + len1 * 2));
      const len2 = Number(BigInt("0x" + res.slice(2 + off2 * 2, 2 + off2 * 2 + 64)));
      const out = hexToBytes("0x" + res.slice(2 + off2 * 2 + 64, 2 + off2 * 2 + 64 + len2 * 2));
      $("ev-newstate").textContent = bytesToHex(st) + "  (" + inputBitsFromBytes(st, state.info.nState).map(b => b ? "1" : "0").join("") + ")";
      showOutput(out);
    } else {
      $("ev-newstate").textContent = "— (eval has no state)";
      showOutput(decodeBytesReturn(res));
    }
  } catch (e) { showErr("ev-err", e); }
}

function showOutput(outBytes) {
  $("ev-hex").textContent = bytesToHex(outBytes) + "  (" + outBytes.length + " byte" + (outBytes.length === 1 ? "" : "s") + ")";
  const bits = inputBitsFromBytes(outBytes, state.info ? state.info.nOut : outBytes.length * 8);
  $("ev-bits").textContent = bitsToString(bits);
  let val = 0n;
  for (let i = outBytes.length - 1; i >= 0; i--) val = (val << 8n) | BigInt(outBytes[i]);
  $("ev-int").textContent = val.toString() + "  (little-endian over the output bytes)";
}

/* ---------------- Verifier: full input space ---------------- */

function inputBytesForIndex(idx, nIn) {
  const bits = [];
  for (let i = 0; i < nIn; i++) bits.push((idx >> i) & 1);
  return bitsToBytes(bits);
}

async function runVerifier() {
  showErr("vf-err", null);
  if (!state.processor || state.circuitId === null || !state.info) {
    showErr("vf-err", "Load a circuit first (Circuit inspector above).");
    return;
  }
  if (!state.gates) {
    showErr("vf-err", "This circuit's netlist uses the sequential/latch encoding and cannot be simulated gate-by-gate. Full-space verification covers combinational circuits only.");
    return;
  }
  const { nIn, nOut, nState } = state.info;
  if (nState > 0) {
    showErr("vf-err", "This circuit has " + nState + " state bit(s) — it is sequential. Full-space verification covers combinational circuits only; use step() in the Evaluator instead.");
    return;
  }
  const mode = $("vf-mode").value;
  const conc = Math.max(1, Math.min(20, Number($("vf-conc").value) || 10));
  let indices;
  if (mode === "full") {
    if (nIn > 10) {
      showErr("vf-err", "nIn = " + nIn + " means " + (2 ** nIn).toLocaleString("en-US") + " inputs — too many for a browser full check. Use “Sampled” mode, or pick a smaller circuit.");
      return;
    }
    indices = Array.from({ length: 2 ** nIn }, (_, i) => i);
  } else {
    const seen = new Set();
    while (seen.size < Math.min(1000, 2 ** nIn)) seen.add(Math.floor(Math.random() * 2 ** nIn));
    indices = [...seen].sort((a, b) => a - b);
  }
  const btn = $("vf-run"); btn.disabled = true;
  $("vf-result").hidden = true; $("vf-truth").hidden = true;
  $("vf-progress").hidden = false;
  $("vf-total").textContent = indices.length.toLocaleString("en-US");
  $("vf-count").textContent = "0"; $("vf-pass").textContent = "0"; $("vf-fail").textContent = "0";
  $("vf-bar").style.width = "0%"; $("vf-bar").className = "";
  const started = Date.now();
  let done = 0, pass = 0, fail = 0;
  const mismatches = [];
  const timer = setInterval(() => {
    $("vf-elapsed").textContent = Math.round((Date.now() - started) / 1000) + "s";
  }, 500);
  const block = await rpc("eth_blockNumber", []);
  let next = 0;
  async function worker() {
    while (next < indices.length) {
      const idx = indices[next++];
      try {
        const inBytes = inputBytesForIndex(idx, nIn);
        const inBits = inputBitsFromBytes(inBytes, nIn);
        const expected = simulate(state.gates, nIn, nOut, inBits);
        const res = await ethCall(state.processor, evalCalldata(state.circuitId, inBytes), block);
        const outBytes = decodeBytesReturn(res);
        const actual = inputBitsFromBytes(outBytes, nOut);
        const ok = expected.every((b, i) => b === actual[i]);
        if (ok) pass++;
        else {
          fail++;
          if (mismatches.length < 20) mismatches.push({ idx, inBits: bitsToString(inBits), expected: bitsToString(expected), actual: bitsToString(actual) });
        }
      } catch (e) {
        fail++;
        if (mismatches.length < 20) mismatches.push({ idx, inBits: "?", expected: "?", actual: "RPC error: " + decodeRevert(e) });
      }
      done++;
      $("vf-count").textContent = done.toLocaleString("en-US");
      $("vf-pass").textContent = pass.toLocaleString("en-US");
      $("vf-fail").textContent = fail.toLocaleString("en-US");
      $("vf-bar").style.width = Math.round((done / indices.length) * 100) + "%";
    }
  }
  try {
    await Promise.all(Array.from({ length: conc }, worker));
  } finally {
    clearInterval(timer);
    btn.disabled = false;
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  $("vf-result").hidden = false;
  const verdict = $("vf-verdict");
  if (fail === 0) {
    verdict.textContent = "✓ VERIFIED — " + indices.length.toLocaleString("en-US") + " / " + indices.length.toLocaleString("en-US") + " inputs match the on-chain result";
    verdict.style.color = "var(--accent2)";
    $("vf-bar").className = "";
  } else {
    verdict.textContent = "✗ MISMATCH — " + fail.toLocaleString("en-US") + " of " + indices.length.toLocaleString("en-US") + " inputs disagree with the chain";
    verdict.style.color = "var(--err)";
    $("vf-bar").className = "bad";
  }
  $("vf-summary").textContent =
    (mode === "full" ? "Full input space" : "Random sample") + " · nIn=" + nIn + ", nOut=" + nOut +
    ", " + state.gates.length + " NAND gates · processor " + (state.procName || state.processor) +
    " circuit #" + state.circuitId + " · " + secs + "s · block " + Number(BigInt(block)).toLocaleString("en-US") +
    " · local simulation from the on-chain netlist (" + state.netlist.length + " bytes) vs on-chain eval().";
  $("vf-mismatch").textContent = mismatches.length
    ? "First mismatches (input bits -> expected local / actual on-chain):\n" +
      mismatches.map(m => "  input " + m.inBits.padStart(nIn, "0") + "  ->  " + m.expected + "  /  " + m.actual).join("\n")
    : "";
}

/* ---------------- Truth table ---------------- */

async function showTruthTable() {
  showErr("vf-err", null);
  if (!state.processor || state.circuitId === null || !state.info) {
    showErr("vf-err", "Load a circuit first (Circuit inspector above).");
    return;
  }
  if (!state.gates) {
    showErr("vf-err", "This circuit's netlist uses the sequential/latch encoding and cannot be simulated gate-by-gate. Truth tables cover combinational circuits only.");
    return;
  }
  const { nIn, nOut, nState } = state.info;
  if (nState > 0) { showErr("vf-err", "Sequential circuit — truth table needs eval(); use the Evaluator."); return; }
  if (nIn > 6) { showErr("vf-err", "nIn = " + nIn + " is too wide for a truth table (max 6 inputs, 64 rows). Use the Verifier instead."); return; }
  const btn = $("vf-table"); btn.disabled = true;
  try {
    const block = await rpc("eth_blockNumber", []);
    const rows = [];
    for (let idx = 0; idx < 2 ** nIn; idx++) {
      const inBytes = inputBytesForIndex(idx, nIn);
      const inBits = inputBitsFromBytes(inBytes, nIn);
      const expected = simulate(state.gates, nIn, nOut, inBits);
      const res = await ethCall(state.processor, evalCalldata(state.circuitId, inBytes), block);
      const actual = inputBitsFromBytes(decodeBytesReturn(res), nOut);
      rows.push("  " + bitsToString(inBits) + "  ->  " + bitsToString(actual) + "   (local sim: " + bitsToString(expected) + (expected.join("") === actual.join("") ? ")" : "  ← MISMATCH)"));
    }
    $("vf-truth").hidden = false;
    $("vf-truth-pre").textContent =
      "in (" + nIn + " bits, LSB-first)  ->  out (" + nOut + " bits)\n" + rows.join("\n");
  } catch (e) { showErr("vf-err", e); }
  finally { btn.disabled = false; }
}

/* ---------------- Init ---------------- */

$("rpcsel").addEventListener("change", e => {
  state.rpcUrl = e.target.value;
  refreshNet();
  loadFactory();
});
$("refresh-factory").addEventListener("click", loadFactory);
$("proc-load").addEventListener("click", () => {
  const jump = Number($("proc-jump").value);
  if (Number.isInteger(jump) && jump >= 0 && jump !== state.procCursor) {
    state.procCursor = jump;
    $("proc-body").innerHTML = "";
  }
  loadProcessors(25);
});
$("proc-more").addEventListener("click", () => loadProcessors(25));
$("ci-load").addEventListener("click", loadCircuit);
$("ev-run").addEventListener("click", () => runEval(false));
$("ev-step").addEventListener("click", () => runEval(true));
$("vf-run").addEventListener("click", runVerifier);
$("vf-table").addEventListener("click", showTruthTable);

// Boot: network status + factory + default circuit (processor #0, circuit #1).
refreshNet();
loadFactory();
loadCircuit();
setInterval(refreshNet, 30000);
