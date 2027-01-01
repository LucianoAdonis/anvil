import { describe, expect, it } from "vitest";
import { documentKind, joinPages, keepRelevant, keepStart, pageCount, pagesLabel, pageText, readDocument, xmlText } from "./documents";

/** A zip with stored (not compressed) files: enough to read an Office document's parts. */
function zip(files: Record<string, string>): File {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const dir: Uint8Array[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const [n, d] = [enc.encode(name), enc.encode(text)];
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint32(18, d.length, true);
    local.setUint32(22, d.length, true);
    local.setUint16(26, n.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint32(20, d.length, true);
    central.setUint32(24, d.length, true);
    central.setUint16(28, n.length, true);
    central.setUint32(42, at, true);
    parts.push(new Uint8Array(local.buffer), n, d);
    dir.push(new Uint8Array(central.buffer), n);
    at += 30 + n.length + d.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(10, Object.keys(files).length, true);
  end.setUint32(16, at, true);
  const all = [...parts, ...dir, new Uint8Array(end.buffer)];
  const bytes = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of all) { bytes.set(p, o); o += p.length; }
  return Object.assign(new File([bytes], "a.zip"), { arrayBuffer: async () => bytes.buffer });
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';

describe("documents", () => {
  it("knows its formats by name, and a PDF by type", () => {
    expect(documentKind({ name: "Contrato.PDF", type: "" })).toBe("pdf");
    expect(documentKind({ name: "download", type: "application/pdf" })).toBe("pdf");
    expect(documentKind({ name: "a.docx", type: "" })).toBe("docx");
    expect(documentKind({ name: "Budget.XLSM", type: "" })).toBe("xlsx");
    expect(documentKind({ name: "a.md", type: "text/markdown" })).toBeNull();
  });

  it("names pages, leaves out empty ones, and counts them", () => {
    const text = joinPages(["one", " ", "three"]);
    expect(text).toBe("[Page 1]\none\n\n[Page 3]\nthree");
    expect(pageCount(text)).toBe(2);
    expect(pagesLabel(text)).toBe("2 pages");
    expect(pagesLabel(joinPages(["a"], "Slide"))).toBe("1 slide");
    expect(pageCount("see [Page 3] there")).toBe(0);
  });

  it("keeps whole pages, else whole paragraphs", () => {
    const pages = joinPages(["a".repeat(50), "b".repeat(50), "c".repeat(50)]);
    expect(pageCount(keepStart(pages, 130))).toBe(2);
    expect(keepStart("first\n\nsecond\n\nthird", 16)).toBe("first\n\nsecond");
    expect(keepStart("short", 100)).toBe("short");
    // Not even one page fits: the start of it, not nothing.
    expect(keepStart(pages, 40).length).toBeGreaterThan(0);
  });

  it("keeps the pages about a question, in order, and marks what it left out", () => {
    const filler = (i: number) => `Clause ${i}. The parties agree on general terms and nothing else. `.repeat(4);
    const text = joinPages(Array.from({ length: 30 }, (_, i) => i === 11 ? `${filler(i)}Late payments accrue interest of 2% a month.` : i === 20 ? `${filler(i)}El depósito de garantía se devuelve.` : filler(i)));
    const part = keepRelevant(text, "What is the interest on a late payment?", 1200) ?? "";
    expect(part).toContain("[Page 12]");
    expect(part).toContain("interest of 2%");
    expect(part.length).toBeLessThanOrEqual(1200);
    expect(part).toContain("[...]");
    const numbers = [...part.matchAll(/Page (\d+)/g)].map((m) => Number(m[1]));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(keepRelevant(text, "¿Cuándo se devuelven los depositos?", 1200)).toContain("[Page 21]");
    expect(keepRelevant(text, "zebra", 1200)).toBeNull();
    expect(keepRelevant(text, "  ?", 1200)).toBeNull();
    expect(keepRelevant(text, "interest", 100)).toBeNull();
  });
  it("finds the paragraphs of a text without pages", () => {
    const text = Array.from({ length: 60 }, (_, i) => i === 40 ? "The warranty lasts three years." : `Paragraph ${i} about shipping and handling. `.repeat(8)).join("\n\n");
    const part = keepRelevant(text, "how long is the warranty", 4000) ?? "";
    expect(part).toContain("three years");
    expect(part.length).toBeLessThanOrEqual(4000);
  });
  it("puts an empty line where the gap between lines is a paragraph's", () => {
    const item = (str: string, y: number) => ({ str, hasEOL: true, height: 10, transform: [1, 0, 0, 1, 0, y] });
    expect(pageText([item("one", 100), item("two", 88), item("three", 60)])).toBe("one\ntwo\n\nthree\n");
  });

  it("reads Word text with tabs and tables, without deleted text", () => {
    const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
    expect(xmlText(`<w:document ${W}><w:body>${p("Hello")}
      <w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>
      <w:tbl><w:tr><w:tc>${p("Month")}</w:tc><w:tc>${p("Rent")}</w:tc></w:tr></w:tbl></w:body></w:document>`)).toBe("Hello\na\tb\nMonth\tRent");
  });

  it("reads slides in their order", async () => {
    const slide = (t: string) => `<p ${A}><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p>`;
    const file = zip({ "ppt/slides/slide10.xml": slide("ten"), "ppt/slides/slide2.xml": slide("two"), "ppt/notes.xml": "<x/>" });
    expect(await readDocument("pptx", file)).toBe("[Slide 1]\ntwo\n\n[Slide 2]\nten");
  });

  it("reads a spreadsheet, and says when it is empty", async () => {
    const book = (rows: string) => zip({
      "xl/workbook.xml": '<workbook xmlns:r="urn:r"><sheets><sheet name="A" r:id="r1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
    });
    expect(await readDocument("xlsx", book("<row><c><v>7</v></c></row>"))).toBe("[Sheet: A]\n7");
    await expect(readDocument("xlsx", book(""))).rejects.toThrow("nothing written in its cells");
  });

  it("keeps the original failure out of the message but available as the cause", async () => {
    const cause = new Error("internal read failure");
    const file = Object.assign(new File([], "notes.docx"), { arrayBuffer: async () => { throw cause; } });
    await expect(readDocument("docx", file)).rejects.toMatchObject({
      message: "notes.docx could not be read. It may be damaged or locked with a password",
      cause,
    });
  });

  it("says what is wrong with a file it cannot read", async () => {
    const bad = Object.assign(new File(["PK nonsense, long enough to look for an end"], "x.docx"), { arrayBuffer: async () => new TextEncoder().encode("PK nonsense, long enough to look for an end").buffer });
    await expect(readDocument("docx", bad)).rejects.toThrow("x.docx could not be read");
    await expect(readDocument("docx", zip({ "word/document.xml": `<w:document ${W}/>` }))).rejects.toThrow("has no text in it");
  });
});
