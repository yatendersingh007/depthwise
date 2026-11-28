import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PROVIDERS } from "../../exchanges/registry.js";
import { isChartsOnly, isUnservedSymbol, parseMarketRef, qualify } from "../../exchanges/symbols.js";
import { DhanInstruments, filterMaster, nameOf, parseCsvLine, titleCase } from "./instruments.js";

const HEADER =
  "EXCH_ID,SEGMENT,SECURITY_ID,ISIN,INSTRUMENT,UNDERLYING_SECURITY_ID,UNDERLYING_SYMBOL,SYMBOL_NAME,DISPLAY_NAME,INSTRUMENT_TYPE,SERIES,LOT_SIZE,SM_EXPIRY_DATE,STRIKE_PRICE,OPTION_TYPE,TICK_SIZE,EXPIRY_FLAG,BRACKET_FLAG,";

// Real rows from the detailed master (trimmed after EXPIRY_FLAG), plus made-up expiries around "today" = 2026-11-23.
const ROWS = [
  "NSE,I,13,NA,INDEX,13,NIFTY,NIFTY,Nifty 50,INDEX,NA,1.0,0001-01-01,,XX,0.0500,N,",
  "NSE,I,25,NA,INDEX,25,BANKNIFTY,BANKNIFTY,Nifty Bank,INDEX,NA,1.0,0001-01-01,,XX,0.0500,N,",
  "NSE,I,21,NA,INDEX,21,INDIA VIX,INDIA VIX,India VIX,INDEX,NA,1.0,0001-01-01,,XX,0.0100,N,",
  "NSE,I,5024,NA,INDEX,5024,GIFTNIFTY,GIFTNIFTY,Gift Nifty,INDEX,NA,1.0,0001-01-01,,XX,0.0500,N,",
  "BSE,I,51,NA,INDEX,51,SENSEX,SENSEX,Sensex,INDEX,NA,1.0,0001-01-01,,XX,0.0100,N,",
  // A BSE index whose name an NSE index already has.
  "BSE,I,9001,NA,INDEX,9001,NIFTY,NIFTY,BSE copy,INDEX,NA,1.0,0001-01-01,,XX,0.0100,N,",
  "NSE,E,2885,INE002A01018,EQUITY,,RELIANCE,RELIANCE INDUSTRIES LTD,Reliance Industries,ES,EQ,1.0,,,,10.0000,NA,",
  "BSE,E,500325,INE002A01018,EQUITY,,RELIANCE,RELIANCE INDUSTRIES LTD.,Reliance Industries,ES,A,1.0,,,,5.0000,NA,",
  "NSE,E,2031,INE101A01026,EQUITY,,M&M,MAHINDRA & MAHINDRA LTD,Mahindra & Mahindra,ES,EQ,1.0,,,,10.0000,NA,",
  "NSE,E,16669,INE917I01010,EQUITY,,BAJAJ-AUTO,BAJAJ AUTO LIMITED,Bajaj Auto,ES,EQ,1.0,,,,100.0000,NA,",
  "NSE,E,10176,INF200KA1FS1,EQUITY,,SBINIFTY50,SBI NIFTY 50 ETF,SBI Nifty 50 ETF,ETF,EQ,1.0,,,,1.0000,NA,",
  "NSE,E,7777,INE000000001,EQUITY,,SOMEBOND,SOME BOND,Some Bond,DBT,SG,1.0,,,,1.0000,NA,",
  "NSE,E,7778,INE000000002,EQUITY,,SMEONE,SME ONE,Sme One,ES,SM,1.0,,,,5.0000,NA,",
  "BSE,E,9999,INE000000003,EQUITY,,DEBTX,DEBT X,Debt X,DEB,F,1.0,,,,1.0000,NA,",
  "NSE,D,61471,NA,FUTIDX,26000,NIFTY,NIFTY-Nov2026-FUT,NIFTY NOV FUT,FUT,NA,65.0,2026-11-23,-0.01000,XX,10.0000,M,",
  "NSE,D,61400,NA,FUTIDX,26000,NIFTY,NIFTY-Oct2026-FUT,NIFTY OCT FUT,FUT,NA,65.0,2026-10-27,-0.01000,XX,10.0000,M,",
  "NSE,D,58875,NA,FUTIDX,26000,NIFTY,NIFTY-Dec2026-FUT,NIFTY DEC FUT,FUT,NA,65.0,2026-12-29,-0.01000,XX,10.0000,M,",
  "NSE,D,54749,NA,FUTIDX,26000,NIFTY,NIFTY-Jan2027-FUT,NIFTY JAN FUT,FUT,NA,65.0,2027-01-25,-0.01000,XX,10.0000,M,",
  "NSE,D,54750,NA,FUTIDX,26000,NIFTY,NIFTY-Feb2027-FUT,NIFTY FEB FUT,FUT,NA,65.0,2027-02-22,-0.01000,XX,10.0000,M,",
  "NSE,D,60001,NA,FUTSTK,2885,RELIANCE,RELIANCE-Dec2026-FUT,RELIANCE DEC FUT,FUT,NA,500.0,2026-12-29,-0.01000,XX,10.0000,M,",
  "NSE,D,70001,NA,OPTIDX,26000,NIFTY,NIFTY-Dec2026-24000-CE,NIFTY 29 DEC 24000 CALL,OP,NA,65.0,2026-12-29,24000.00000,CE,5.0000,M,",
  "BSE,D,1145756,NA,FUTIDX,1,SENSEX,BSXFUT,SENSEX DEC  FUT,FUTIDX,NA,20.0,2026-12-31,0.00000,,5.0000,M,",
  "MCX,M,576264,NA,FUTCOM,294,CRUDEOIL,CRUDEOIL,CRUDEOIL DEC FUT,FUTCOM,2,1.0,2026-12-18,0.00000,XX,100.0000,M,",
  "MCX,M,580377,NA,FUTCOM,294,CRUDEOIL,CRUDEOIL,CRUDEOIL JAN FUT,FUTCOM,2,1.0,2027-01-19,0.00000,XX,100.0000,M,",
  "MCX,M,600001,NA,FUTCOM,300,GOLDPETAL,GOLDPETAL,GOLDPETAL DEC FUT,FUTCOM,2,1.0,2026-12-05,0.00000,XX,100.0000,M,",
  "MCX,M,600002,NA,FUTCOM,300,GOLDPETAL,GOLDPETAL,GOLDPETAL DEC FUT,FUTCOM,2,1.0,2026-12-31,0.00000,XX,100.0000,M,",
  "MCX,M,600003,NA,OPTFUT,294,CRUDEOIL,CRUDEOIL,CRUDEOIL DEC 6000 CALL,OPTFUT,2,1.0,2026-12-15,6000.00000,CE,10.0000,M,",
  "BSE,C,1026077,NA,FUTCUR,600,USDINR,USDINR,USDINR AUG FUT,FUTCUR,NA,1.0,2026-12-28,-0.01000,XX,0.2500,M,",
];

/** The CSV as a byte stream split at awkward places (mid-line, mid-character). */
async function* stream(text: string) {
  const bytes = Buffer.from(text, "utf8");
  for (let i = 0; i < bytes.length; i += 37) yield bytes.subarray(i, i + 37);
}

const csv = [HEADER, ...ROWS].join("\r\n") + "\r\n";

describe("Dhan instrument master", () => {
  it("keeps indices, equities and ETFs, and the next three futures expiries; drops options, debt and currency", async () => {
    const list = await filterMaster(stream(csv), "2026-11-23");
    const by = new Map(list.map((i) => [i.symbol, i]));
    expect([...by.keys()].sort()).toEqual(
      [
        "BAJAJ-AUTO",
        "BANKNIFTY",
        "CRUDEOIL-DEC26-FUT",
        "CRUDEOIL-JAN27-FUT",
        "GIFTNIFTY",
        "GOLDPETAL-31DEC26-FUT",
        "GOLDPETAL-DEC26-FUT",
        "INDIAVIX",
        "M&M",
        "NIFTY",
        "NIFTY-DEC26-FUT",
        "NIFTY-JAN27-FUT",
        "NIFTY-NOV26-FUT",
        "NIFTY.BSE",
        "RELIANCE",
        "RELIANCE-DEC26-FUT",
        "RELIANCE.BSE",
        "SBINIFTY50",
        "SENSEX",
        "SENSEX-DEC26-FUT",
      ].sort(),
    );
    // Expired (Oct) dropped; expiring today kept; only three expiries (Feb dropped).
    expect(by.has("NIFTY-FEB27-FUT")).toBe(false);
    expect(by.get("NIFTY")).toMatchObject({ segment: "IDX_I", securityId: "13", instrument: "INDEX", assetClass: "index", calendarId: "XNSE", tickSize: 0.05, name: "Nifty 50" });
    expect(by.get("GIFTNIFTY")).toMatchObject({ securityId: "5024", calendarId: "24x7" });
    expect(by.get("INDIAVIX")).toMatchObject({ securityId: "21", segment: "IDX_I" });
    expect(by.get("SENSEX")).toMatchObject({ securityId: "51", segment: "IDX_I", calendarId: "XBOM" });
    expect(by.get("RELIANCE")).toMatchObject({ segment: "NSE_EQ", securityId: "2885", instrument: "EQUITY", assetClass: "stock", tickSize: 0.1, name: "Reliance Industries" });
    expect(by.get("RELIANCE.BSE")).toMatchObject({ segment: "BSE_EQ", securityId: "500325", calendarId: "XBOM", tickSize: 0.05 });
    expect(by.get("SBINIFTY50")).toMatchObject({ assetClass: "etf", tickSize: 0.01 });
    expect(by.get("NIFTY-DEC26-FUT")).toMatchObject({ segment: "NSE_FNO", securityId: "58875", instrument: "FUTIDX", assetClass: "index", expiry: "2026-12-29", lotSize: 65, tickSize: 0.1, underlying: "NIFTY" });
    expect(by.get("RELIANCE-DEC26-FUT")).toMatchObject({ instrument: "FUTSTK", assetClass: "stock" });
    expect(by.get("SENSEX-DEC26-FUT")).toMatchObject({ segment: "BSE_FNO", calendarId: "XBOM" });
    expect(by.get("CRUDEOIL-DEC26-FUT")).toMatchObject({ segment: "MCX_COMM", instrument: "FUTCOM", assetClass: "commodity", tickSize: 1, calendarId: "24x7" });
    // Two expiries in one month: the later one carries its day.
    expect(by.get("GOLDPETAL-DEC26-FUT")?.expiry).toBe("2026-12-05");
    expect(by.get("GOLDPETAL-31DEC26-FUT")?.expiry).toBe("2026-12-31");
  });

  it("parses quoted CSV fields", () => {
    expect(parseCsvLine('NSE,"A, ""B""",C')).toEqual(["NSE", 'A, "B"', "C"]);
  });

  it("caches the filtered list on disk and serves it without downloading again", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dhan-master-"));
    try {
      let downloads = 0;
      const masterFetch = async () => {
        downloads++;
        return new Response(csv);
      };
      const now = () => Date.parse("2026-11-23T06:00:00Z"); // 11:30 IST
      const a = new DhanInstruments({ fetch: masterFetch, dataDir: dir, now });
      expect((await a.get("NIFTY"))?.securityId).toBe("13");
      const b = new DhanInstruments({ fetch: masterFetch, dataDir: dir, now });
      expect((await b.all()).length).toBe((await a.all()).length);
      expect(downloads).toBe(1);
      expect(b.peek("NSE_EQ", "2885")?.symbol).toBe("RELIANCE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("DHAN symbols", () => {
  it("parses DHAN: ids for every instrument type, keeping NSE:/BSE: unserved", () => {
    expect(parseMarketRef("DHAN:NIFTY")).toEqual({ exchange: "dhan", market: "spot", symbol: "NIFTY" });
    expect(parseMarketRef("dhan:reliance.bse")).toEqual({ exchange: "dhan", market: "spot", symbol: "RELIANCE.BSE" });
    expect(parseMarketRef("DHAN:M&M")?.symbol).toBe("M&M");
    expect(parseMarketRef("DHAN:BAJAJ-AUTO")?.symbol).toBe("BAJAJ-AUTO");
    expect(parseMarketRef("DHAN:NIFTY-DEC26-FUT")?.symbol).toBe("NIFTY-DEC26-FUT");
    expect(parseMarketRef("DHAN:CRUDEOIL-31DEC26-FUT.MCX")?.symbol).toBe("CRUDEOIL-31DEC26-FUT.MCX");
    expect(parseMarketRef("DHAN:NIFTY 50")).toBeNull();
    expect(parseMarketRef("DHAN:RELIANCE.NYSE")).toBeNull();
    expect(qualify({ exchange: "dhan", market: "spot", symbol: "RELIANCE.BSE" })).toBe("DHAN:RELIANCE.BSE");
    // Exchange prefixes of venues we do not serve stay unregistered.
    expect(parseMarketRef("NSE:NIFTY")).toBeNull();
    expect(isUnservedSymbol("NSE:NIFTY")).toBe(true);
    expect(isUnservedSymbol("BSE:SENSEX")).toBe(true);
    expect(isUnservedSymbol("DHAN:NIFTY")).toBe(false);
  });

  it("marks DHAN: symbols charts-only and the provider per-user, in INR on the NSE clock", () => {
    expect(isChartsOnly("DHAN:NIFTY")).toBe(true);
    expect(isChartsOnly("dhan:RELIANCE.BSE")).toBe(true);
    expect(isChartsOnly("BTCUSDT")).toBe(false);
    expect(isChartsOnly("NSE:NIFTY")).toBe(false);
    expect(PROVIDERS.dhan).toMatchObject({ prefix: "DHAN", perUser: true, chartsOnly: true, defaultQuote: "INR", timezone: "Asia/Kolkata", calendarId: "XNSE" });
  });
});

describe("instrument names", () => {
  // Real values from the detailed master: DISPLAY_NAME is only the ticker in another case for these.
  it("uses SYMBOL_NAME when the display name says nothing more (ITC, Lupin, UCO Bank), cleaned up", () => {
    expect(nameOf({ displayName: "ITC", symbolName: "ITC LTD", underlying: "ITC" }, "ITC", false)).toBe("ITC Ltd");
    expect(nameOf({ displayName: "Lupin", symbolName: "LUPIN LIMITED", underlying: "LUPIN" }, "LUPIN", false)).toBe("Lupin Limited");
    expect(nameOf({ displayName: "UCO Bank", symbolName: "UCO BANK", underlying: "UCOBANK" }, "UCOBANK", false)).toBe("UCO Bank");
    expect(nameOf({ displayName: "Biocon", symbolName: "BIOCON LIMITED.", underlying: "BIOCON" }, "BIOCON", false)).toBe("Biocon Limited");
  });

  it("keeps a display name that already says more than the ticker", () => {
    expect(nameOf({ displayName: "Reliance Industries", symbolName: "RELIANCE INDUSTRIES LTD", underlying: "RELIANCE" }, "RELIANCE", false)).toBe("Reliance Industries");
    expect(nameOf({ displayName: "Nifty 50", symbolName: "NIFTY", underlying: "NIFTY" }, "NIFTY", true)).toBe("Nifty 50");
    expect(nameOf({ displayName: "Mahindra & Mahindra", symbolName: "MAHINDRA & MAHINDRA LTD", underlying: "M&M" }, "M&M", false)).toBe("Mahindra & Mahindra");
    // A future's name is not its ticker either.
    expect(nameOf({ displayName: "NIFTY DEC FUT", symbolName: "NIFTY-Dec2026-FUT", underlying: "NIFTY" }, "NIFTY-DEC26-FUT", false)).toBe("NIFTY DEC FUT");
  });

  it("names the well-known indices whose master names are only the ticker (SENSEX, FINNIFTY)", () => {
    expect(nameOf({ displayName: "Sensex", symbolName: "SENSEX", underlying: "SENSEX" }, "SENSEX", true)).toBe("S&P BSE Sensex");
    expect(nameOf({ displayName: "Finnifty", symbolName: "FINNIFTY", underlying: "FINNIFTY" }, "FINNIFTY", true)).toBe("Nifty Financial Services");
  });

  it("falls back to what the master has when nothing says more (and to the symbol when it has nothing)", () => {
    expect(nameOf({ displayName: "BSELVI", symbolName: "BSELVI", underlying: "BSELVI" }, "BSELVI", true)).toBe("BSELVI");
    expect(nameOf({ displayName: "", symbolName: "", underlying: "" }, "XYZ", false)).toBe("XYZ");
    // The curated names belong to indices only: a stock called SENSEX would not get one.
    expect(nameOf({ displayName: "Sensex", symbolName: "SENSEX", underlying: "SENSEX" }, "SENSEX", false)).toBe("Sensex");
  });

  it("title-cases company names: acronyms stay, Ltd is cased, small words drop to lower case", () => {
    expect(titleCase("STATE BANK OF INDIA")).toBe("State Bank of India");
    expect(titleCase("ITC LTD")).toBe("ITC Ltd");
    expect(titleCase("S.A.L. STEEL LTD.")).toBe("S.A.L. Steel Ltd");
    expect(titleCase("AGRI-TECH (INDIA) LIMITED")).toBe("Agri-Tech (India) Limited");
  });

  it("applies when the master is filtered: the list rows carry the better names", async () => {
    const rows = [
      "NSE,E,1424,INE154A01025,EQUITY,,ITC,ITC LTD,ITC,ES,EQ,1.0,,,,5.0000,NA,",
      "BSE,I,51,NA,INDEX,51,SENSEX,SENSEX,Sensex,INDEX,NA,1.0,0001-01-01,,XX,0.0100,N,",
      "NSE,I,27,NA,INDEX,27,FINNIFTY,FINNIFTY,Finnifty,INDEX,NA,1.0,0001-01-01,,XX,0.0500,N,",
    ];
    const list = await filterMaster(stream([HEADER, ...rows].join("\r\n") + "\r\n"), "2026-11-23");
    const names = Object.fromEntries(list.map((i) => [i.symbol, i.name]));
    expect(names).toEqual({ ITC: "ITC Ltd", SENSEX: "S&P BSE Sensex", FINNIFTY: "Nifty Financial Services" });
  });
});
