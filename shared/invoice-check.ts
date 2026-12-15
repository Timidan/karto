import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bech32m, hex } from "@scure/base";
import type { Hex } from "./contract.ts";

// fnn v0.10.1, fiber-types/src/invoice.rs: arcode 0.2.4, 48-bit interval,
// 256 adaptive byte counts plus EOF. JS numbers hold all 48 bits exactly.
function decompress(input: Uint8Array) {
  const counts = new Uint16Array(257).fill(1);
  const half = 2 ** 47, quarter = half / 2;
  let low = 0, high = 2 * half, code = 0, bit = 0;
  function nextBit() {
    if (bit >= input.length * 8 + 48) throw Error("Truncated Fiber invoice");
    const i = bit++;
    return ((input[i >> 3] ?? 0) >> (7 - i % 8)) & 1;
  }
  for (let i = 0; i < 48; i++) code = code * 2 + nextBit();
  const bytes: number[] = [];
  while (bytes.length <= 16_384) {
    const width = high - low, total = 257 + bytes.length;
    let symbol = 0, sum = 0, start = low;
    for (; symbol < 256; symbol++) {
      sum += counts[symbol]!;
      // Match arcode's floating-point rounding before truncation.
      const end = low + Math.floor(width * (sum / total));
      if (code < end) { low = start; high = end; break; }
      start = end;
    }
    if (symbol === 256) return Uint8Array.from(bytes);
    counts[symbol]!++;
    bytes.push(symbol);
    while (high < half || low > half || (low > quarter && high < 3 * quarter)) {
      const shift = high < half ? 0 : low > half ? half : quarter;
      low = 2 * (low - shift);
      high = 2 * (high - shift);
      code = 2 * (code - shift) + nextBit();
    }
  }
  throw Error("Fiber invoice too large");
}

// For amount-bearing invoices. Malformed encodings throw. Unsigned invoices
// and signatures that do not match the supplied node return signedBy=false.
export function checkInvoice(invoice_address: string, merchant_pubkey: string): {
  payment_hash: Hex; amount: Hex; currency: string; signedBy: boolean;
} {
  const { prefix, words } = bech32m.decode(invoice_address, 65_536);
  const match = /^(fibt|fibd|fibb)(0|[1-9]\d{0,38})$/.exec(prefix);
  if (!match || BigInt(match[2]!) >= (1n << 128n) || (words[0] !== 0 && words[0] !== 1)) {
    throw Error("Invalid Fiber invoice");
  }
  const signed = words[0] === 1;
  if (signed && words.length <= 105) throw Error("Truncated signed invoice");
  const data = words.slice(1, signed ? -104 : undefined);
  const compressed = bech32m.fromWords(data);
  const raw = decompress(compressed);
  // Molecule RawInvoiceData contains a 16-byte timestamp, 32-byte hash and attributes.
  const view = new DataView(raw.buffer);
  if (raw.length < 68 || view.getUint32(0, true) !== raw.length ||
      view.getUint32(4, true) !== 16 || view.getUint32(8, true) !== 32 ||
      view.getUint32(12, true) !== 64 || view.getUint32(64, true) !== raw.length - 64) {
    throw Error("Invalid Fiber invoice data");
  }
  let signedBy = false;
  if (signed) {
    // fnn signs the HRP and the compressed five-bit words padded to whole bytes.
    const message = new Uint8Array(prefix.length + Math.ceil(data.length * 5 / 8));
    message.set(new TextEncoder().encode(prefix));
    message.set(compressed, prefix.length);
    const signature = bech32m.fromWords(words.slice(-104));
    // Fiber appends the recovery id. Noble expects it first.
    const recoverable = Uint8Array.of(signature[64]!, ...signature.subarray(0, 64));
    try {
      const key = secp256k1.recoverPublicKey(recoverable, message);
      signedBy = hex.encode(key) === merchant_pubkey.toLowerCase().replace(/^0x/, "") &&
        secp256k1.verify(signature.subarray(0, 64), message, key, { format: "compact" });
    } catch { /* Invalid signature or recovery id. */ }
  }
  return {
    payment_hash: `0x${hex.encode(raw.subarray(32, 64))}`,
    amount: `0x${BigInt(match[2]!).toString(16)}`,
    currency: "F" + match[1]!.slice(1), signedBy,
  };
}
