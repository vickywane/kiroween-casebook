/** Splits one CSV line (RFC 4180 quoting; police.uk rows never span lines). */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  if (q) throw new Error(`unterminated quote in CSV line: ${line.slice(0, 80)}`);
  out.push(cur);
  return out;
}
