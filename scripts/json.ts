export type JsonRecord = { [key: string]: unknown };

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getRecord(value: unknown, key: string): JsonRecord {
  if (!isRecord(value)) throw new Error(`Expected object while reading "${key}"`);
  const child = value[key];
  if (!isRecord(child)) throw new Error(`Expected "${key}" to be an object`);
  return child;
}

export function getArray(value: unknown, key: string): unknown[] {
  if (!isRecord(value)) throw new Error(`Expected object while reading "${key}"`);
  const child = value[key];
  if (!Array.isArray(child)) throw new Error(`Expected "${key}" to be an array`);
  return child;
}

export function getNumber(value: JsonRecord, key: string): number | undefined {
  const child = value[key];
  return typeof child === "number" ? child : undefined;
}

export function getString(value: JsonRecord, key: string): string | undefined {
  const child = value[key];
  return typeof child === "string" ? child : undefined;
}

export function records(values: unknown[]): JsonRecord[] {
  return values.filter(isRecord);
}
