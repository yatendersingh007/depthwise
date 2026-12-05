import { describe, expect, it } from "vitest";
import { publicMessage } from "./publicMessage";

describe("publicMessage", () => {
  it("replaces a provider name in an upstream failure", () => {
    expect(publicMessage(503, "Binance is rate-limiting this server; try again in 5 s")).toBe("The data source is rate-limiting this server; try again in 5 s");
    expect(publicMessage(502, "GDELT returned data we could not read")).toBe("The data source returned data we could not read");
    expect(publicMessage(451, "Binance Futures is not available from this server's region (HTTP 451).")).toContain("The data source is not available");
  });

  it("names the data source mid-sentence in lower case", () => {
    expect(publicMessage(503, "Your request to CoinMarketCap failed")).toBe("Your request to the data source failed");
  });

  it("leaves other statuses and exchange-account paths alone", () => {
    expect(publicMessage(400, "Connect a Binance testnet API key first")).toBe("Connect a Binance testnet API key first");
    expect(publicMessage(502, "Binance -2010: insufficient balance", "/api/execution/order")).toBe("Binance -2010: insufficient balance");
  });

  it("does not touch words that only contain a name", () => {
    expect(publicMessage(503, "Dhanush is unavailable")).toBe("Dhanush is unavailable");
  });
});
