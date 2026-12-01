type Num = string | number | null | undefined;

function toNumber(value: Num): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export const EMPTY = "—";

export function usd(value: Num, digits = 2): string {
  const n = toNumber(value);
  if (n === null) {
    return EMPTY;
  }
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function signedUsd(value: Num): string {
  const n = toNumber(value);
  if (n === null) {
    return EMPTY;
  }
  const text = usd(Math.abs(n));
  return n > 0 ? `+${text}` : n < 0 ? `−${text}` : text;
}

/** Compact USD for liquidity, volume, and market cap. */
export function compactUsd(value: Num): string {
  const n = toNumber(value);
  if (n === null) {
    return EMPTY;
  }
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
  });
}

/** Token prices span many orders of magnitude. */
export function price(value: Num): string {
  const n = toNumber(value);
  if (n === null) {
    return EMPTY;
  }
  if (n === 0) {
    return "$0";
  }
  if (Math.abs(n) >= 1) {
    return usd(n, 4);
  }
  return `$${n.toPrecision(4)}`;
}

/** `value` is a fraction (0.01 = 1%). */
export function pct(value: Num, digits = 2): string {
  const n = toNumber(value);
  if (n === null) {
    return EMPTY;
  }
  return `${(n * 100).toFixed(digits)}%`;
}

/** `value` is already in percent (5 = 5%). */
export function pctPoints(value: Num, digits = 2): string {
  const n = toNumber(value);
  if (n === null) {
    return EMPTY;
  }
  return `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

export function num(value: Num, digits = 2): string {
  const n = toNumber(value);
  if (n === null) {
    return EMPTY;
  }
  return n.toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function sign(value: Num): "gain" | "loss" | "flat" {
  const n = toNumber(value);
  if (n === null || n === 0) {
    return "flat";
  }
  return n > 0 ? "gain" : "loss";
}

export function short(address: string | null | undefined, keep = 4): string {
  if (!address) {
    return EMPTY;
  }
  if (address.length <= keep * 2 + 1) {
    return address;
  }
  return `${address.slice(0, keep)}…${address.slice(-keep)}`;
}

export function time(value: string | null | undefined): string {
  if (!value) {
    return EMPTY;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return EMPTY;
  }
  return date.toLocaleString("en-GB", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function ago(value: string | null | undefined, now = Date.now()): string {
  if (!value) {
    return EMPTY;
  }
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) {
    return EMPTY;
  }
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  if (seconds < 3600) {
    return `${Math.round(seconds / 60)}m ago`;
  }
  if (seconds < 86400) {
    return `${Math.round(seconds / 3600)}h ago`;
  }
  return `${Math.round(seconds / 86400)}d ago`;
}

export function toNum(value: Num): number | null {
  return toNumber(value);
}
