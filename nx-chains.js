/* ============================================================
   NFT NEXUS — BLOCKCHAIN VERIFICATION SERVICE
   TRC20 (TRON) + BEP20 (BNB Smart Chain)
   ============================================================ */

const TRONGRID_BASE = process.env.TRONGRID_BASE || "https://api.trongrid.io";
const TRONGRID_KEY  = process.env.TRONGRID_API_KEY || "";
const BSC_RPC       = process.env.BSC_RPC_URL || "https://bsc-dataseed.binance.org";

const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/* ---------------- helpers ---------------- */

function hexToAddress(topic) {
  return ("0x" + String(topic).slice(-40)).toLowerCase();
}

function hexToBigInt(hex) {
  if (!hex || hex === "0x") return 0n;
  return BigInt(hex);
}

function formatUnits(value, decimals) {
  const s = value.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals);
  return Number(whole + "." + frac);
}

/* ---------------- TRON ---------------- */

async function tronRequest(path, options = {}) {
  const headers = { "Content-Type": "application/json" };
  if (TRONGRID_KEY) headers["TRON-PRO-API-KEY"] = TRONGRID_KEY;

  const res = await fetch(`${TRONGRID_BASE}${path}`, { ...options, headers });
  if (!res.ok) throw new Error(`TronGrid HTTP ${res.status}`);
  return res.json();
}

async function verifyTrc20({
  txHash,
  treasuryAddress,
  tokenContract,
  minAmount,
  confirmationsRequired
}) {
  const info = await tronRequest("/wallet/gettransactioninfobyid", {
    method: "POST",
    body: JSON.stringify({ value: txHash })
  });

  if (!info || !info.id) {
    return { ok: false, reason: "Transaction not found on TRON" };
  }

  if (info.receipt && info.receipt.result && info.receipt.result !== "SUCCESS") {
    return { ok: false, reason: `Transaction failed: ${info.receipt.result}` };
  }

  const events = await tronRequest(
    `/v1/transactions/${txHash}/events?only_confirmed=false`
  );

  const list = Array.isArray(events.data) ? events.data : [];
  const matches = [];

  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    if (ev.event_name !== "Transfer") continue;

    if (
      String(ev.contract_address).toLowerCase() !==
      String(tokenContract).toLowerCase()
    ) continue;

    const to = ev.result && ev.result.to;
    const value = ev.result && ev.result.value;

    if (String(to).toLowerCase() !== String(treasuryAddress).toLowerCase()) continue;

    matches.push({
      index: i,
      amount: Number(value) / 1e6,
      from: ev.result.from,
      to
    });
  }

  if (!matches.length) {
    return {
      ok: false,
      reason: "No USDT transfer to the treasury address found in this transaction"
    };
  }

  const now = await tronRequest("/wallet/getnowblock");
  const currentBlock = Number(now?.block_header?.raw_data?.number || 0);
  const txBlock = Number(info.blockNumber || 0);
  const confirmations = Math.max(0, currentBlock - txBlock);

  if (confirmations < confirmationsRequired) {
    return {
      ok: false,
      retry: true,
      confirmations,
      reason: `Waiting for confirmations (${confirmations}/${confirmationsRequired})`
    };
  }

  const best = matches.reduce((a, b) => (b.amount > a.amount ? b : a));

  if (best.amount + 1e-9 < minAmount) {
    return {
      ok: false,
      review: true,
      received: best.amount,
      confirmations,
      reason: `Underpaid: received ${best.amount} USDT, expected ${minAmount} USDT`
    };
  }

  return {
    ok: true,
    amount: best.amount,
    eventIndex: best.index,
    from: best.from,
    confirmations
  };
}

/* ---------------- BNB SMART CHAIN ---------------- */

async function bscRpc(method, params) {
  const res = await fetch(BSC_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });

  if (!res.ok) throw new Error(`BSC RPC HTTP ${res.status}`);

  const json = await res.json();
  if (json.error) throw new Error(json.error.message || "BSC RPC error");
  return json.result;
}

async function verifyBep20({
  txHash,
  treasuryAddress,
  tokenContract,
  minAmount,
  confirmationsRequired
}) {
  const receipt = await bscRpc("eth_getTransactionReceipt", [txHash]);

  if (!receipt) {
    return { ok: false, reason: "Transaction not found on BNB Smart Chain" };
  }

  if (receipt.status !== "0x1") {
    return { ok: false, reason: "Transaction failed on chain" };
  }

  const token = String(tokenContract).toLowerCase();
  const treasury = String(treasuryAddress).toLowerCase();
  const matches = [];

  for (let i = 0; i < receipt.logs.length; i++) {
    const log = receipt.logs[i];

    if (String(log.address).toLowerCase() !== token) continue;
    if (!log.topics || log.topics.length < 3) continue;
    if (String(log.topics[0]).toLowerCase() !== TRANSFER_TOPIC) continue;

    const to = hexToAddress(log.topics[2]);
    if (to !== treasury) continue;

    const amount = formatUnits(hexToBigInt(log.data), 18);

    matches.push({
      index: i,
      amount,
      from: hexToAddress(log.topics[1]),
      to
    });
  }

  if (!matches.length) {
    return {
      ok: false,
      reason: "No USDT transfer to the treasury address found in this transaction"
    };
  }

  const currentHex = await bscRpc("eth_blockNumber", []);
  const currentBlock = Number(currentHex);
  const txBlock = Number(receipt.blockNumber);
  const confirmations = Math.max(0, currentBlock - txBlock);

  if (confirmations < confirmationsRequired) {
    return {
      ok: false,
      retry: true,
      confirmations,
      reason: `Waiting for confirmations (${confirmations}/${confirmationsRequired})`
    };
  }

  const best = matches.reduce((a, b) => (b.amount > a.amount ? b : a));

  if (best.amount + 1e-9 < minAmount) {
    return {
      ok: false,
      review: true,
      received: best.amount,
      confirmations,
      reason: `Underpaid: received ${best.amount} USDT, expected ${minAmount} USDT`
    };
  }

  return {
    ok: true,
    amount: best.amount,
    eventIndex: best.index,
    from: best.from,
    confirmations
  };
}

/* ---------------- dispatcher ---------------- */

async function verifyDeposit({
  network,
  txHash,
  treasuryAddress,
  tokenContract,
  minAmount,
  confirmationsRequired
}) {
  const code = String(network || "").toUpperCase();

  if (code === "TRC20") {
    return verifyTrc20({
      txHash, treasuryAddress, tokenContract, minAmount, confirmationsRequired
    });
  }

  if (code === "BEP20") {
    return verifyBep20({
      txHash, treasuryAddress, tokenContract, minAmount, confirmationsRequired
    });
  }

  return { ok: false, reason: `Unsupported network: ${network}` };
}

module.exports = { verifyDeposit, verifyTrc20, verifyBep20 };
