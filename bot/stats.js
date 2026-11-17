// Parsing helpers: turn "$1,478,100", "2.5k", "1.2M" into numbers, and pull money/shards out of server messages.
const MULT = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

function parseAmount(s) {
  const m = /^\s*\$?\s*([\d,]*\.?\d+)\s*([kmbt])?\s*$/i.exec(String(s));
  if (!m) return NaN;
  return parseFloat(m[1].replace(/,/g, '')) * (m[2] ? MULT[m[2].toLowerCase()] : 1);
}

const clean = (t) => String(t == null ? '' : t).replace(/§./g, '').replace(/\s+/g, ' ').trim().slice(0, 300);

// First capture group (or first non-empty one) of the regex, parsed as an amount. NaN when it doesn't match.
function extract(re, msg) {
  const m = re.exec(msg);
  if (!m) return NaN;
  for (let i = 1; i < m.length; i++) if (m[i]) return parseAmount(m[i]);
  return NaN;
}

const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '-');

module.exports = { parseAmount, clean, extract, fmt };
