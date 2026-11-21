/** Wire types of the backend /api/orderflow endpoints and WS channels (backend/src/orderflow). */

/** Average resting quantity per price bucket over one time bucket, from bucket `lo` upwards. */
export interface HeatmapColumn {
  /** Bucket start, ms. */
  t: number;
  lo: number;
  q: number[];
}

export interface HeatmapResponse {
  symbol: string;
  /** Price bucket size (0 until the first book arrives). */
  step: number;
  bucketMs: number;
  retentionMs: number;
  columns: HeatmapColumn[];
}

export interface HeatmapMessage {
  type: "heatmap";
  symbol: string;
  step: number;
  bucketMs: number;
  column: HeatmapColumn;
}

/** [price bucket index, volume sold into the bid, volume bought at the ask] */
export type FootprintLevel = [idx: number, bid: number, ask: number];

/** One 1-minute footprint bar. */
export interface FootprintBar {
  /** Open time, unix seconds. */
  t: number;
  lv: FootprintLevel[];
  /** Aggressive buy volume. */
  b: number;
  /** Aggressive sell volume. */
  s: number;
}

export interface LargeTrade {
  /** ms */
  t: number;
  p: number;
  q: number;
  /** The aggressor sold. */
  s: boolean;
}

export interface FootprintResponse {
  symbol: string;
  retentionMs: number;
  tick: number;
  /** ms of the oldest trade covered without gaps. */
  coverageStart: number | null;
  /** Quote notional above which a trade is "large". */
  threshold: number | null;
  bars: FootprintBar[];
  large: LargeTrade[];
}

export interface FootprintMessage {
  type: "footprint";
  symbol: string;
  tick: number;
  threshold: number | null;
  /** ms from which bars are complete; moves forward when the server lost trades it could not recover. */
  coverageStart: number | null;
  bars: FootprintBar[];
  large: LargeTrade[];
}

/** Taker buy / sell volume of one candle. */
export interface DeltaBar {
  /** Open time, unix seconds. */
  t: number;
  b: number;
  s: number;
}
