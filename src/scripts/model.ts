import data from "../data/warriors.json";

export type Dataset = typeof data;
export type Tank = Dataset["tanks"][number];
const intFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
export const fmtInt = (n: number): string => intFmt.format(n);
export const fmtPct = (share: number, digits = 1): string => `${(share * 100).toFixed(digits)}%`;

export { data };
