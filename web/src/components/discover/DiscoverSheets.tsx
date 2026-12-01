"use client";

import Link from "next/link";
import { Icon } from "@/components/Icon";
import { Sheet } from "@/components/Sheet";
import type { CardEvent } from "@/components/feed/FeedActions";
import { CATEGORIES, type Category } from "@/lib/contracts";
import { categoryLabel } from "@/lib/format/labels";
import styles from "./DiscoverSheets.module.css";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface CategorySheetProps {
  open: boolean;
  onClose(): void;
  selected: readonly Category[];
  /** Events per category in this horizon (with the other filters applied). */
  counts: ReadonlyMap<Category, number>;
  onChange(categories: Category[]): void;
}

/** Multi-select over the eight families. Changes apply at once; the feed updates behind the sheet. */
export function CategorySheet({ open, onClose, selected, counts, onChange }: CategorySheetProps) {
  const toggle = (c: Category, on: boolean) =>
    onChange(on ? [...selected, c] : selected.filter((s) => s !== c));
  return (
    <Sheet open={open} onClose={onClose} title="Category" detent="medium">
      <div className={styles.toolbar}>
        <span className={styles.summary}>{selected.length === 0 ? "All categories" : `${selected.length} selected`}</span>
        {selected.length > 0 ? (
          <button type="button" className={styles.clear} onClick={() => onChange([])}>
            Clear
          </button>
        ) : null}
      </div>
      <fieldset className={styles.options}>
        <legend className="visually-hidden">Show these categories</legend>
        {CATEGORIES.map((c) => {
          const n = counts.get(c) ?? 0;
          return (
            <label key={c} className={styles.option}>
              <input
                type="checkbox"
                className={styles.input}
                checked={selected.includes(c)}
                onChange={(e) => toggle(c, e.target.checked)}
              />
              <span className={styles.label}>{categoryLabel(c)}</span>
              <span className={styles.count} aria-label={plural(n, "event")}>
                {n}
              </span>
            </label>
          );
        })}
      </fieldset>
    </Sheet>
  );
}

export interface NeighbourhoodSheetProps {
  open: boolean;
  onClose(): void;
  selected: string | null;
  /** Neighbourhoods present in this horizon's events, most events first. */
  options: ReadonlyArray<{ name: string; count: number }>;
  onChange(neighbourhood: string | null): void;
}

/** Single choice. A tap picks and closes; arrow keys move the choice and leave the sheet open. */
export function NeighbourhoodSheet({ open, onClose, selected, options, onChange }: NeighbourhoodSheetProps) {
  const list = selected && !options.some((o) => o.name === selected) ? [{ name: selected, count: 0 }, ...options] : options;
  const pick = (value: string | null, pointer: boolean) => {
    onChange(value);
    if (pointer) onClose();
  };
  return (
    <Sheet open={open} onClose={onClose} title="Neighbourhood" detent="large">
      <fieldset className={styles.options}>
        <legend className="visually-hidden">Show events in</legend>
        <label className={styles.option}>
          <input
            type="radio"
            name="neighbourhood"
            className={styles.input}
            checked={selected === null}
            onChange={() => onChange(null)}
            onClick={(e) => pick(null, e.detail > 0)}
          />
          <span className={styles.label}>Anywhere in Toronto</span>
        </label>
        {list.map((o) => (
          <label key={o.name} className={styles.option}>
            <input
              type="radio"
              name="neighbourhood"
              className={styles.input}
              checked={selected === o.name}
              onChange={() => onChange(o.name)}
              onClick={(e) => pick(o.name, e.detail > 0)}
            />
            <span className={styles.label}>{o.name}</span>
            <span className={styles.count} aria-label={plural(o.count, "event")}>
              {o.count}
            </span>
          </label>
        ))}
      </fieldset>
      {options.length === 0 ? <p className={styles.note}>No events in this horizon list a neighbourhood.</p> : null}
    </Sheet>
  );
}

export interface CardMenuSheetProps {
  target: CardEvent | null;
  open: boolean;
  onClose(): void;
  href: string;
  saved: boolean;
  onToggleSave(): void;
  onDismiss(): void;
}

/** The long-press / context menu for a card. */
export function CardMenuSheet({ target, open, onClose, href, saved, onToggleSave, onDismiss }: CardMenuSheetProps) {
  return (
    <Sheet open={open} onClose={onClose} title={target?.title ?? "Event"}>
      <ul className={styles.menu}>
        <li>
          <button type="button" className={styles.menuItem} onClick={onDismiss}>
            <Icon name="eye-off" size={20} />
            <span className={styles.menuText}>
              <span>Not for me</span>
              <span className={styles.menuHint}>Hide it from your feed</span>
            </span>
          </button>
        </li>
        <li>
          <button type="button" className={styles.menuItem} onClick={onToggleSave} aria-pressed={saved}>
            <Icon name="heart" size={20} filled={saved} />
            <span className={styles.menuText}>{saved ? "Saved" : "Save"}</span>
          </button>
        </li>
        <li>
          <Link href={href} className={styles.menuItem} onClick={onClose}>
            <Icon name="compass" size={20} />
            <span className={styles.menuText}>Open details</span>
          </Link>
        </li>
      </ul>
    </Sheet>
  );
}

export interface MoreSheetProps {
  open: boolean;
  onClose(): void;
  onRefresh(): void;
  onPrivacy(): void;
  /** Opens the LocationSheet: use my location, or pick a "Start from" point. */
  onLocation(): void;
  refreshing: boolean;
  /** Shown whenever the weather line is (its source's required credit). */
  weatherCredit: string | null;
}

/** Discover's ⋯: settings is not a destination (UX_DESIGN §2). */
export function MoreSheet({ open, onClose, onRefresh, onPrivacy, onLocation, refreshing, weatherCredit }: MoreSheetProps) {
  return (
    <Sheet open={open} onClose={onClose} title="More">
      <ul className={styles.menu}>
        <li>
          <button type="button" className={styles.menuItem} onClick={onRefresh} aria-disabled={refreshing || undefined}>
            <Icon name="refresh" size={20} />
            <span className={styles.menuText}>
              <span>Refresh</span>
              <span className={styles.menuHint}>Fetch the latest listings and reshuffle</span>
            </span>
          </button>
        </li>
        <li>
          <button type="button" className={styles.menuItem} onClick={onLocation} aria-haspopup="dialog">
            <Icon name="locate" size={20} />
            <span className={styles.menuText}>
              <span>Starting point</span>
              <span className={styles.menuHint}>Where walk times are measured from</span>
            </span>
          </button>
        </li>
        <li>
          <button type="button" className={styles.menuItem} onClick={onPrivacy} aria-haspopup="dialog">
            <Icon name="shield" size={20} />
            <span className={styles.menuText}>
              <span>Privacy</span>
              <span className={styles.menuHint}>Personalisation, reset and delete</span>
            </span>
          </button>
        </li>
      </ul>
      {weatherCredit ? <p className={styles.note}>Weather: {weatherCredit}</p> : null}
    </Sheet>
  );
}
