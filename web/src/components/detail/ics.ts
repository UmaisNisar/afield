import type { Slot } from "@/lib/contracts";
import { torontoParts } from "@/lib/time/toronto";

/**
 * Builds an iCalendar (RFC 5545) file for one slot, entirely on the device. Nothing is sent
 * anywhere. Only facts we hold go in: no end time is invented when the source gave none.
 */
export interface IcsInput {
  eventId: string;
  title: string;
  slot: Slot;
  /** Venue and address, already joined, or null. */
  location: string | null;
  /** The event page on Afield (absolute https URL), or null. */
  url: string | null;
  /** DTSTAMP: when the file was made. */
  now: Date;
}

const CRLF = "\r\n";

/** RFC 5545 §3.3.11: escape backslash, semicolon and comma; newlines become \n. */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** RFC 5545 §3.1: lines longer than 75 octets fold with CRLF + one space, never inside a character. */
export function foldLine(line: string): string {
  const encoder = new TextEncoder();
  const out: string[] = [];
  let current = "";
  let bytes = 0;
  let limit = 75;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > limit) {
      out.push(current);
      current = " ";
      bytes = 1;
      limit = 75;
    }
    current += char;
    bytes += size;
  }
  out.push(current);
  return out.join(CRLF);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 20261205T190000Z */
export function utcStamp(date: Date): string {
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

/** The Toronto calendar date of an instant, as YYYYMMDD, optionally shifted by whole days. */
function torontoDate(date: Date, addDays = 0): string {
  const p = torontoParts(date);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + addDays));
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

export function buildIcs(input: IcsInput): string {
  const start = new Date(input.slot.start);
  const end = input.slot.end ? new Date(input.slot.end) : null;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Afield//Toronto discovery//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${input.eventId}-${utcStamp(start)}@afield`,
    `DTSTAMP:${utcStamp(input.now)}`,
  ];
  if (input.slot.allDay) {
    // All-day slots run to the next Toronto midnight (contracts.ts), so DTEND is exclusive.
    lines.push(`DTSTART;VALUE=DATE:${torontoDate(start)}`);
    // An all-day end at the next midnight is exclusive: step back a minute to find the last day.
    const endDate = end && end > start ? torontoDate(new Date(end.getTime() - 60_000), 1) : torontoDate(start, 1);
    lines.push(`DTEND;VALUE=DATE:${endDate}`);
  } else {
    lines.push(`DTSTART:${utcStamp(start)}`);
    if (end && end > start) lines.push(`DTEND:${utcStamp(end)}`);
  }
  lines.push(`SUMMARY:${escapeText(input.title)}`);
  if (input.location) lines.push(`LOCATION:${escapeText(input.location)}`);
  if (input.url) lines.push(`URL:${input.url}`);
  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.map(foldLine).join(CRLF) + CRLF;
}

/** A safe, short file name: "jazz-at-the-rex.ics". */
export function icsFileName(title: string): string {
  const base = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return `${base || "event"}.ics`;
}
