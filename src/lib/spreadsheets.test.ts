import { describe, expect, it } from "vitest";
import { numberText, readOds, readXlsx, shownAs } from "./spreadsheets";
import { keepRelevant, keepStart } from "./documents";

const M = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const from = (files: Record<string, string>) => async (name: string) => {
  if (!(name in files)) throw new Error(`no ${name}`);
  return files[name];
};

/** A workbook with a visible sheet, a hidden one and a chart. */
const book = (rows: string, extra: Record<string, string> = {}, props = "") => from({
  "xl/workbook.xml": `<workbook ${M}>${props}<sheets><sheet name="Prices &amp; more" r:id="r1"/><sheet name="Secret" state="hidden" r:id="r2"/><sheet name="Chart" r:id="r3"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="/xl/worksheets/sheet2.xml"/><Relationship Id="r3" Target="chartsheets/sheet1.xml"/></Relationships>',
  "xl/worksheets/sheet1.xml": `<worksheet ${M}><sheetData>${rows}</sheetData></worksheet>`,
  "xl/worksheets/sheet2.xml": `<worksheet ${M}><sheetData><row><c><v>1</v></c></row></sheetData></worksheet>`,
  ...extra,
});

describe("spreadsheets", () => {
  it("reads the cells of the sheets that show, in their columns", async () => {
    const part = book(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"/>'
      + '<row r="3"><c r="A3" s="1"><v>46387.78125</v></c><c r="B3" s="2"><f>1/8</f><v>0.125</v></c><c r="C3"><v>0.30000000000000004</v></c><c r="D3" t="b"><v>1</v></c><c r="E3" t="inlineStr"><is><t>two\nlines</t></is></c></row>'
      + '<row r="4"><c r="AB4"><f>SUM(A1:A3)</f></c></row>',
      {
        "xl/sharedStrings.xml": `<sst ${M}><si><t>Day</t></si><si><r><t>Pri</t></r><r><t>ce</t></r><rPh><t>x</t></rPh></si></sst>`,
        "xl/styles.xml": `<styleSheet ${M}><numFmts><numFmt numFmtId="170" formatCode="dd/mm/yyyy hh:mm"/></numFmts><cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="170"/><xf numFmtId="10"/></cellXfs></styleSheet>`,
      },
    );
    expect(await readXlsx(part, 1e6)).toBe(`[Sheet: Prices & more]\nDay\t\tPrice\n2026-12-31 18:45\t12.5%\t0.3\tTRUE\ttwo lines\n${"\t".repeat(27)}=SUM(A1:A3)`);
  });

  it("counts from 1904 when the workbook does, and stops at the most text", async () => {
    const styles = { "xl/styles.xml": `<styleSheet ${M}><cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>` };
    expect(await readXlsx(book('<row><c><v>44925</v></c></row>', styles, '<workbookPr date1904="1"/>'), 1e6)).toContain("2026-12-31");
    expect((await readXlsx(book("<row><c><v>12345</v></c></row>".repeat(50)), 20)).split("\n")).toHaveLength(6);
    expect(await readXlsx(book(""), 20)).toBe("");
  });

  it("knows a date from a number by its format", () => {
    const codes = ["dd-mm-yyyy", "mmm yy", '"Paid "0.00', "[Red]#,##0;[Blue]-#,##0", "[$-C0A]d mmmm", "h:mm AM/PM", "[h]:mm", "0.0%", '#,##0 "days"', "\\d0"];
    expect(codes.map((c) => shownAs(164, c))).toEqual(["date", "date", null, null, "date", "time", "duration", "percent", null, null]);
    expect([0, 9, 14, 20, 22, 46].map((n) => shownAs(n, undefined))).toEqual([null, "percent", "date", "time", "date", "duration"]);
    expect([numberText(1, "date"), numberText(61, "date"), numberText(0.5, "date"), numberText(-3, "date"), numberText(1.5520833333, "duration"), numberText(0.07, "percent"), numberText(1e21, null)])
      .toEqual(["1900-01-01", "1900-03-01", "12:00", "-3", "37:15", "7%", "1e+21"]);
  });

  it("reads OpenDocument sheets without their endless empty cells", async () => {
    const O = 'xmlns:table="urn:t" xmlns:text="urn:x" xmlns:style="urn:s" xmlns:office="urn:o"';
    const cell = (s: string, times = 1) => `<table:table-cell table:number-columns-repeated="${times}">${s && `<text:p>${s}</text:p>`}</table:table-cell>`;
    const row = (s: string, times = 1) => `<table:table-row table:number-rows-repeated="${times}">${s}</table:table-row>`;
    const xml = `<d ${O}><style:style style:name="h"><style:table-properties table:display="false"/></style:style>`
      + `<table:table table:name="One">${row(cell("a") + cell("", 2) + cell("b", 2) + cell("", 16000))}${row(cell("same"), 2)}${row(cell("", 16384), 1048000)}`
      + `${row(`<table:table-cell><office:annotation><text:p>a note</text:p></office:annotation><text:p>31/12</text:p></table:table-cell>`)}</table:table>`
      + `<table:table table:name="Two" table:style-name="h">${row(cell("hidden"))}</table:table></d>`;
    expect(await readOds(from({ "content.xml": xml }))).toBe("[Sheet: One]\na\t\t\tb\tb\nsame\nsame\n31/12");
  });

  it("keeps the names of the columns with rows picked from further down", () => {
    const rows = Array.from({ length: 400 }, (_, i) => `${i}\t${i === 300 ? "red lamp" : "cup"}\t${i * 10}`);
    const text = `[Sheet: Notes]\nnothing here\n\n[Sheet: Sales]\nOur sales\nId\tProduct\tPrice\n${rows.join("\n")}`;
    const kept = keepRelevant(text, "What does the red lamp cost?", 700)!;
    expect(kept.length).toBeLessThanOrEqual(700);
    expect(kept).toMatch(/\[\.\.\.\]\n\n\[Sheet: Sales\]\nId\tProduct\tPrice\n\d+\tcup[^]*300\tred lamp\t3000\n/);
    // The start that fits ends at a row, not at the end of a small first sheet.
    expect(keepStart(text, 200).length).toBeGreaterThan(150);
    expect(keepStart(text, 200)).toMatch(/\t\d+$/);
  });
});
