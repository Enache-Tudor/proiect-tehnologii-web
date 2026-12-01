const UNITS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

// "2h" | "30m" | "45s" | "7d" | "3600" (seconds) -> milliseconds
export function parseDurationMs(value) {
  const match = /^(\d+)\s*([smhd])?$/.exec(String(value).trim());
  if (!match) throw new Error(`Invalid duration: ${value}`);
  return Number(match[1]) * (match[2] ? UNITS[match[2]] : 1000);
}
