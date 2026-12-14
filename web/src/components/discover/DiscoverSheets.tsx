"use client";

import Link from "next/link";
import { Icon } from "@/components/Icon";
import { Sheet } from "@/components/Sheet";
import type { CardEvent } from "@/components/feed/FeedActions";
import { CATEGORIES, type Category } from "@/lib/contracts";
import { PRICE_CHOICES, WALK_THRESHOLDS, type PriceChoice, type WalkThreshold } from "@/lib/discovery-context";
import { categoryLabel } from "@/lib/format/labels";
import styles from "./DiscoverSheets.module.css";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const WALK_CHOICES: ReadonlyArray<{ value: WalkThreshold | null; label: string }> = [
  { value: null, label: "Off" },
  ...WALK_THRESHOLDS.map((value) => ({ value, label: `${value} min` })),
];
const PRICE_LABELS: Record<PriceChoice, string> = { any: "Any", free: "Free", under25: "Under $25" };

export interface FilterSheetProps {
  open: boolean;
  onClose(): void;
  /** The walk threshold that narrows the feed now; null = off (also while there is no origin). */
  walk: WalkThreshold | null;
  /** Choosing a walk asks for a starting point first (no origin yet). */
  walkAsks: boolean;
  /** One line under the walk choices: where walks are measured from. */
  walkHint: string;
  onWalk(minutes: WalkThreshold | null): void;
  price: PriceChoice;
  onPrice(price: PriceChoice): void;
  categories: readonly Category[];
  /** Events per category in this horizon (with the other filters applied). */
  counts: ReadonlyMap<Category, number>;
  onCategories(categories: Category[]): void;
  neighbourhood: string | null;
  /** Opens the neighbourhood picker. */
  onNeighbourhood(): void;
  /** Active groups (sheetFilterCount): Clear is inert at 0. */
  active: number;
  onClear(): void;
}

/**
 * The filters behind the "More" chip (UX_DESIGN §1 rule 4, M8 S2). Fixed height with internal
 * scroll; every choice applies at once and the feed cross-fades behind the sheet.
 */
export function FilterSheet(props: FilterSheetProps) {
  const { open, onClose, walk, walkAsks, walkHint, onWalk, price, onPrice, categories, counts, onCategories } = props;
  const toggle = (c: Category, on: boolean) => onCategories(on ? [...categories, c] : categories.filter((s) => s !== c));
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Filters"
      detent="large"
      action={
        <button
          type="button"
          className={styles.clear}
          aria-disabled={props.active === 0 || undefined}
          onClick={() => props.active > 0 && props.onClear()}
        >
          Clear
        </button>
      }
    >
      <fieldset className={styles.group}>
        <legend className={styles.groupTitle}>Walking distance</legend>
        <div className={styles.segments}>
          {WALK_CHOICES.map((o) => (
            <button
              key={o.label}
              type="button"
              className={styles.segment}
              aria-pressed={walk === o.value}
              aria-haspopup={walkAsks && o.value !== null ? "dialog" : undefined}
              onClick={() => onWalk(o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
        <p className={styles.groupHint}>{walkHint}</p>
      </fieldset>
      <fieldset className={styles.group}>
        <legend className={styles.groupTitle}>Price</legend>
        <div className={styles.segments}>
          {PRICE_CHOICES.map((p) => (
            <button key={p} type="button" className={styles.segment} aria-pressed={price === p} onClick={() => onPrice(p)}>
              {PRICE_LABELS[p]}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className={`${styles.group} ${styles.options}`}>
        <legend className={styles.groupTitle}>Categories</legend>
        {CATEGORIES.map((c) => {
          const n = counts.get(c) ?? 0;
          return (
            <label key={c} className={styles.option}>
              <input
                type="checkbox"
                className={styles.input}
                checked={categories.includes(c)}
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
      <div className={styles.group}>
        <button type="button" className={styles.pick} aria-haspopup="dialog" onClick={props.onNeighbourhood}>
          <span className={styles.groupTitle}>Neighbourhood</span>
          <span className={styles.label}>{props.neighbourhood ?? "Anywhere in Toronto"}</span>
          <Icon name="chevron-down" size={16} />
        </button>
      </div>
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
    <Sheet open={open} onClose={onClose} title="More" detent="medium">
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
        <li>
          <Link href="/privacy" className={styles.menuItem} onClick={onClose}>
            <Icon name="file-text" size={20} />
            <span className={styles.menuText}>
              <span>Privacy notice</span>
              <span className={styles.menuHint}>What leaves this phone, and credits</span>
            </span>
          </Link>
        </li>
      </ul>
      {weatherCredit ? <p className={styles.note}>Weather: {weatherCredit}</p> : null}
    </Sheet>
  );
}
