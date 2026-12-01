"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/Button";
import { Icon } from "@/components/Icon";
import { remainingClusterName } from "@/lib/ranking/cluster";
import type { FeedBlock, FeedItem } from "@/lib/ranking/types";
import { ClusterCard } from "./ClusterCard";
import { FeatureItem, RowItem, StandardItem, TicketItem } from "./EventCards";
import styles from "./feed.module.css";

/** The "More" list shows this many rows at a time: no infinite scroll, nothing loads on its own. */
export const LIST_PAGE = 20;

const headingId = (block: FeedBlock) => `block-${block.id.replace(/[^a-z0-9-]/gi, "-")}`;

function BlockHeading({ block, icon = false }: { block: FeedBlock; icon?: boolean }) {
  return (
    <h2 id={headingId(block)} className={styles.blockTitle}>
      {icon ? (
        <span className={styles.wildIcon} aria-hidden="true">
          <Icon name="sparkle" size={16} filled />
        </span>
      ) : null}
      {block.title}
    </h2>
  );
}

function Carousel({ items, render }: { items: FeedItem[]; render: (item: FeedItem) => ReactNode }) {
  return (
    <ul className={styles.carousel}>
      {items.map((item) => (
        <li key={item.candidate.id} className={styles.snapItem}>
          {render(item)}
        </li>
      ))}
    </ul>
  );
}

function Rows({ items }: { items: FeedItem[] }) {
  return (
    <ul className={styles.rows}>
      {items.map((item) => (
        <li key={item.candidate.id}>
          <RowItem item={item} />
        </li>
      ))}
    </ul>
  );
}

function ListBlock({ block, items }: { block: FeedBlock; items: FeedItem[] }) {
  const [shown, setShown] = useState(LIST_PAGE);
  const listRef = useRef<HTMLUListElement>(null);
  const focusFrom = useRef<number | null>(null);

  // After "Show more", keyboard focus moves to the first new row instead of staying on a button
  // that has just been pushed further down the page.
  useEffect(() => {
    const from = focusFrom.current;
    if (from === null) return;
    focusFrom.current = null;
    listRef.current?.querySelectorAll<HTMLAnchorElement>("li a")[from]?.focus();
  }, [shown]);

  const visible = items.slice(0, shown);
  const left = items.length - visible.length;
  return (
    <>
      <ul ref={listRef} className={styles.rows}>
        {visible.map((item) => (
          <li key={item.candidate.id}>
            <RowItem item={item} />
          </li>
        ))}
      </ul>
      {left > 0 ? (
        <Button
          variant="secondary"
          className={styles.showMore}
          aria-describedby={headingId(block)}
          onClick={(e) => {
            // Only a keyboard press (detail 0) moves focus; a tap leaves the page where it is.
            if (e.detail === 0) focusFrom.current = visible.length;
            setShown((n) => n + LIST_PAGE);
          }}
        >
          Show {Math.min(LIST_PAGE, left)} more
        </Button>
      ) : null}
    </>
  );
}

function Block({ block, items }: { block: FeedBlock; items: FeedItem[] }) {
  const first = items[0];
  if (!first) return null;
  switch (block.presentation) {
    case "cluster": {
      // Rows dismissed this session: what is left must still qualify (≥ 3 events, ≥ 2 venues,
      // library at most half, a majority name), or the block goes rather than misstate itself.
      const name = block.cluster ? remainingClusterName(items.map((i) => i.candidate)) : null;
      if (!block.cluster || name === null) return null;
      return (
        <section className={styles.block} aria-labelledby={headingId(block)} data-block={block.kind}>
          <BlockHeading block={block} />
          <ClusterCard cluster={{ ...block.cluster, neighbourhood: name }} items={items} ranked={block.items.length} />
        </section>
      );
    }
    case "feature":
      return (
        <section className={styles.block} aria-labelledby={headingId(block)} data-block={block.kind}>
          <h2 id={headingId(block)} className="visually-hidden">
            {block.title}
          </h2>
          <FeatureItem item={first} />
        </section>
      );
    case "tickets":
      return (
        <section className={styles.block} aria-labelledby={headingId(block)} data-block={block.kind}>
          <BlockHeading block={block} />
          <Carousel items={items} render={(item) => <TicketItem item={item} />} />
        </section>
      );
    case "carousel":
      return (
        <section className={styles.block} aria-labelledby={headingId(block)} data-block={block.kind}>
          <BlockHeading block={block} />
          <Carousel items={items} render={(item) => <StandardItem item={item} />} />
        </section>
      );
    case "wildcard":
      return (
        <section className={`${styles.block} ${styles.wildcard}`} aria-labelledby={headingId(block)} data-block={block.kind}>
          <BlockHeading block={block} icon />
          <ul className={styles.stack}>
            {items.map((item) => (
              <li key={item.candidate.id}>
                <StandardItem item={item} />
              </li>
            ))}
          </ul>
        </section>
      );
    case "list":
      return (
        <section className={styles.block} aria-labelledby={headingId(block)} data-block={block.kind}>
          <BlockHeading block={block} />
          <ListBlock block={block} items={items} />
        </section>
      );
    case "rows":
    default:
      return (
        <section className={styles.block} aria-labelledby={headingId(block)} data-block={block.kind}>
          <BlockHeading block={block} />
          <Rows items={items} />
        </section>
      );
  }
}

/** Renders the ranked blocks. Events dismissed this session are dropped in place (with undo). */
export function FeedBlocks({ blocks, hidden }: { blocks: readonly FeedBlock[]; hidden: ReadonlySet<string> }) {
  return (
    <>
      {blocks.map((block) => (
        <Block key={block.id} block={block} items={block.items.filter((i) => !hidden.has(i.candidate.id))} />
      ))}
    </>
  );
}

/* ---------------------------------------------------------------- skeletons */

function SkeletonLines({ widths }: { widths: string[] }) {
  return (
    <>
      {widths.map((w, i) => (
        <span key={i} className={styles.skLine} style={{ width: w }} />
      ))}
    </>
  );
}

function SkeletonRow() {
  return (
    <div className={styles.skRow}>
      <span className={styles.skThumb} />
      <span className={styles.skRowText}>
        <SkeletonLines widths={["72%", "54%", "30%"]} />
      </span>
    </div>
  );
}

export function RowsSkeleton({ count }: { count: number }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <SkeletonRow key={i} />
      ))}
    </div>
  );
}

/**
 * Loading placeholder built from the same boxes the real blocks use (4:5 feature, block heading,
 * a 72 % carousel of 3:2 cards, 64 px rows), so the feed fills in without moving.
 */
export function FeedSkeleton() {
  return (
    <div className={styles.skeleton} data-testid="feed-skeleton">
      <p role="status" className="visually-hidden">
        Loading events
      </p>
      <div aria-hidden="true">
        <div className={styles.block}>
          <div className={styles.skFeature} />
        </div>
        <div className={styles.block}>
          <span className={styles.skHeading} />
          <div className={styles.carousel}>
            {[0, 1].map((i) => (
              <div key={i} className={styles.snapItem}>
                <div className={styles.skCard} />
                <span className={styles.skCardText}>
                  <SkeletonLines widths={["88%", "64%", "40%"]} />
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className={styles.block}>
          <span className={styles.skHeading} />
          <RowsSkeleton count={4} />
        </div>
      </div>
    </div>
  );
}
