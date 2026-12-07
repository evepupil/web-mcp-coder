export type SqlParam = string | number | null;

export function isSqlRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function readSqlString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

export function readSqlNullableString(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' ? value : null;
}

export function readSqlNumber(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  return 0;
}

export function readSqlNullableNumber(row: Record<string, unknown>, key: string): number | null {
  const value = row[key];
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  return null;
}

export function readSqlFlag(row: Record<string, unknown>, key: string): boolean {
  const value = row[key];
  return value === 1 || value === 1n || value === true;
}

export function readSqlCount(raw: unknown): number {
  if (!isSqlRecord(raw)) {
    return 0;
  }
  return readSqlNumber(raw, 'count');
}
