// Spreadsheets as text: Excel (.xlsx, .xlsm) and OpenDocument (.ods). Each sheet goes under a
// line with its name, a row to a line and cells apart by tabs, with the values as the sheet
// shows them where that changes their meaning (dates, times, percentages). Formulas give their
// last result. Hidden sheets, comments and charts are left out.

/** One part of the zip as XML text. Rejects when there is none. */
type Part = (name: string) => Promise<string>;

const parse = (xml: string) => {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) throw new Error("not valid XML");
  return doc;
};
const all = (from: Document | Element, name: string) => Array.from(from.getElementsByTagNameNS("*", name));
const child = (el: Element, name: string) => Array.from(el.children).find((c) => c.localName === name);

/** Rows of cells as text: no empty rows, and no empty cells at the end of one. */
function sheetText(name: string, rows: string[][]): string {
  const lines = rows.map((r) => r.map((c) => c.replace(/\s+/g, " ").trim()).join("\t").trimEnd()).filter(Boolean);
  return lines.length > 0 ? `[Sheet: ${name}]\n${lines.join("\n")}` : "";
}

type Shown = "date" | "time" | "duration" | "percent" | null;

/** What a number format makes of a number, as far as it changes what the number says. */
export function shownAs(id: number, code: string | undefined): Shown {
  if (code === undefined) {
    if ((id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 31) || id === 36 || (id >= 50 && id <= 58)) return "date";
    if ((id >= 18 && id <= 21) || (id >= 32 && id <= 35) || id === 45 || id === 47) return "time";
    return id === 46 ? "duration" : id === 9 || id === 10 ? "percent" : null;
  }
  if (/\[(h+|m+|s+)\]/i.test(code)) return "duration";
  // Words in quotes, escaped letters, colours and currencies say nothing about dates.
  const bare = code.replace(/"[^"]*"|\\.|_.|\*.|\[[^\]]*\]/g, "").split(";")[0];
  if (/[yd]/i.test(bare) || /mmm/i.test(bare)) return "date";
  if (/[hs]/i.test(bare)) return "time";
  return bare.includes("%") ? "percent" : null;
}

const two = (n: number) => String(n).padStart(2, "0");

/** A stored number as text. Excel keeps dates as days since 1900 (or 1904, from old Macs). */
export function numberText(value: number, shown: Shown, from1904 = false): string {
  if (shown === "percent") return `${Number((value * 100).toPrecision(12))}%`;
  const seconds = Math.round(value * 86_400);
  if (shown === "duration") return `${value < 0 ? "-" : ""}${Math.floor(Math.abs(seconds) / 3600)}:${two(Math.floor(Math.abs(seconds) / 60) % 60)}`;
  if (shown === "time" || (shown === "date" && value >= 0 && value < 1)) return `${two(Math.floor(seconds / 3600) % 24)}:${two(Math.floor(seconds / 60) % 60)}`;
  if (shown === "date" && value > 0 && value < 2_958_466) {
    // Excel believes 1900 had a 29 February, so days before March 1900 are one off.
    const days = from1904 ? value + 1462 : value < 60 ? value + 1 : value;
    const at = new Date(Date.UTC(1899, 11, 30) + Math.round(days * 86_400) * 1000).toISOString();
    return at.endsWith("T00:00:00.000Z") ? at.slice(0, 10) : at.slice(0, 16).replace("T", " ");
  }
  // 0.1 + 0.2 is stored as 0.30000000000000004.
  return String(Number(value.toPrecision(15)));
}

/** The column of a cell named like "AB12", from 0. */
const columnOf = (ref: string) => [...(/^[A-Z]+/.exec(ref)?.[0] ?? "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** Text of a string item, without the reading aids (furigana) kept beside it. */
const stringText = (el: Element) => all(el, "t").filter((x) => x.parentElement?.localName !== "rPh").map((x) => x.textContent ?? "").join("");

export async function readXlsx(part: Part, most: number): Promise<string> {
  const book = parse(await part("xl/workbook.xml"));
  const targets = new Map(all(parse(await part("xl/_rels/workbook.xml.rels")), "Relationship").map((r) => [r.getAttribute("Id"), r.getAttribute("Target") ?? ""]));
  // A book of numbers has no strings, and one without formats no styles.
  const strings = await part("xl/sharedStrings.xml").then((x) => all(parse(x), "si").map(stringText), () => []);
  const styles = await part("xl/styles.xml").then((x) => {
    const doc = parse(x);
    const codes = new Map(all(doc, "numFmt").map((f) => [Number(f.getAttribute("numFmtId")), f.getAttribute("formatCode") ?? ""]));
    const used = all(doc, "cellXfs")[0];
    return used ? all(used, "xf").map((f) => { const id = Number(f.getAttribute("numFmtId")); return shownAs(id, codes.get(id)); }) : [];
  }, () => []);
  const from1904 = /^(1|true)$/.test(all(book, "workbookPr")[0]?.getAttribute("date1904") ?? "");

  const cellText = (c: Element): string => {
    const type = c.getAttribute("t");
    if (type === "inlineStr") return stringText(c);
    const v = child(c, "v")?.textContent ?? "";
    // Written by a program that did not work it out: the formula says more than nothing.
    if (!v) { const f = child(c, "f")?.textContent; return f ? `=${f}` : ""; }
    if (type === "s") return strings[Number(v)] ?? "";
    if (type === "b") return v === "1" ? "TRUE" : "FALSE";
    if (type === "str" || type === "e" || type === "d") return v;
    const n = Number(v);
    return Number.isFinite(n) ? numberText(n, styles[Number(c.getAttribute("s") ?? 0)] ?? null, from1904) : v;
  };

  const out: string[] = [];
  let size = 0;
  for (const s of all(book, "sheet")) {
    const id = Array.from(s.attributes).find((a) => a.localName === "id")?.value ?? "";
    const target = targets.get(id);
    // A sheet that is only a chart has no cells.
    if (!target || (s.getAttribute("state") ?? "visible") !== "visible" || !/worksheets\//.test(target)) continue;
    const sheet = parse(await part(target.startsWith("/") ? target.slice(1) : `xl/${target}`));
    const rows: string[][] = [];
    for (const r of all(sheet, "row")) {
      const row: string[] = [];
      for (const c of Array.from(r.children)) {
        if (c.localName !== "c") continue;
        const text = cellText(c);
        if (!text) continue;
        const ref = c.getAttribute("r");
        const at = ref ? columnOf(ref) : row.length;
        while (row.length < at) row.push("");
        row[at] = text;
        size += text.length;
      }
      rows.push(row);
      if (size > most) break;
    }
    out.push(sheetText(s.getAttribute("name") ?? "", rows));
    if (size > most) break;
  }
  return out.filter(Boolean).join("\n\n");
}

export async function readOds(part: Part): Promise<string> {
  const doc = parse(await part("content.xml"));
  const attr = (el: Element, name: string) => Array.from(el.attributes).find((a) => a.localName === name)?.value;
  const hidden = new Set(all(doc, "style").filter((s) => all(s, "table-properties").some((p) => attr(p, "display") === "false")).map((s) => attr(s, "name")));
  return all(doc, "table").filter((s) => !hidden.has(attr(s, "style-name"))).map((s) => {
    const rows = all(s, "table-row").flatMap((r) => {
      const row: string[] = [];
      for (const c of Array.from(r.children)) {
        if (!/^(covered-)?table-cell$/.test(c.localName)) continue;
        // Comments are kept inside the cell.
        const text = Array.from(c.children).filter((p) => p.localName === "p").map((p) => p.textContent ?? "").join(" ");
        // Empty cells to the end of the sheet are one cell repeated thousands of times.
        const times = Math.min(Number(attr(c, "number-columns-repeated") ?? 1), text ? 1000 : 100);
        for (let i = 0; i < times; i++) row.push(text);
      }
      const times = row.some(Boolean) ? Math.min(Number(attr(r, "number-rows-repeated") ?? 1), 1000) : 1;
      return Array.from({ length: times }, () => row);
    });
    return sheetText(attr(s, "name") ?? "", rows);
  }).filter(Boolean).join("\n\n");
}
