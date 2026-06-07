import type { Instrument } from "./types";

function instrumentValues(instruments: Iterable<Instrument> | Map<string, Instrument>): Iterable<Instrument> {
  return instruments instanceof Map ? instruments.values() : instruments;
}

export function buildCalendar(instruments: Iterable<Instrument> | Map<string, Instrument>): string[] {
  const days = new Set<string>();
  for (const instrument of instrumentValues(instruments)) {
    for (const bar of instrument.bars) {
      days.add(bar.date);
    }
  }
  return [...days].sort((a, b) => a.localeCompare(b));
}

export function nextDay(calendar: string[], date: string): string | undefined {
  for (const day of calendar) {
    if (day > date) {
      return day;
    }
  }
  return undefined;
}

export function prevDay(calendar: string[], date: string): string | undefined {
  for (let index = calendar.length - 1; index >= 0; index -= 1) {
    const day = calendar[index]!;
    if (day < date) {
      return day;
    }
  }
  return undefined;
}

export function slice(calendar: string[], start?: string, end?: string): string[] {
  return calendar.filter((day) => {
    if (start && day < start) {
      return false;
    }
    if (end && day > end) {
      return false;
    }
    return true;
  });
}
