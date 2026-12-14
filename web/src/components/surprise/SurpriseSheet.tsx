"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/Button";
import { SaveButton } from "@/components/SaveButton";
import { Sheet } from "@/components/Sheet";
import { PriceText, WalkText, cardEvent } from "@/components/feed/EventCards";
import { eventPath } from "@/components/feed/FeedActions";
import { useCandidates } from "@/lib/client/candidates";
import { useImpressions } from "@/lib/client/impressions";
import { addShown, clearShown, readShown, surpriseResets } from "@/lib/client/surprise-session";
import { formatSlot } from "@/lib/format/time";
import { useWeatherForecast } from "@/components/discover/useWeather";
import { useOrigin, walkFrom, type Origin } from "@/lib/geo/origin";
import { NO_FILTERS, rankingConfig, windowEnded, type RankingInput } from "@/lib/ranking";
import { SURPRISE_KINDS, surprise, type SurpriseSlot } from "@/lib/ranking/surprise";
import { useSaves } from "@/lib/store/saves";
import { useDeviceSeed, usePrivacy } from "@/lib/store/settings";
import { useSignalSummary, useSignalsReady } from "@/lib/store/signals";
import { DAY_BOUNDARY_HOUR } from "@/lib/time/horizon";
import { torontoParts } from "@/lib/time/toronto";
import { emptyText, slotLabel } from "./labels";
import styles from "./Surprise.module.css";

/*
 * "Surprise me" (UX_DESIGN §3.5, M6 plan D6): three slots from this week's listings, ranked on the
 * device with the same inputs as Discover (signals, saves, the personalisation setting, the origin).
 * A slot with nothing honest to offer says so in a quiet line of the same height as a card, so
 * nothing moves. Shuffle draws a new set that skips every event shown this session; when none is
 * left it says so and keeps the cards on screen. M7: the forecast feeds weather_fit (indoor events
 * rank higher in bad weather); nothing on the cards says indoor/outdoor from it.
 */

/** A set dealt longer ago than this is replaced the next time the sheet opens. */
const STALE_MS = 30 * 60 * 1000;

interface Deal {
  /** Bumped per deal: re-keys the list so the cards deal in again. */
  id: number;
  /** Epoch ms the set was drawn (and ranked) at. */
  at: number;
  slots: SurpriseSlot[];
  /** Per slot: empty only because its pick was already shown this session. */
  seen: boolean[];
  night: boolean;
  /** Drawn with an origin: the first slot is "Close by"; without one it is "Downtown". */
  hasOrigin: boolean;
  /** `surpriseResets` at draw time: a Reset personalisation since then drops the set. */
  epoch: number;
}

function lateNight(at: Date): boolean {
  const hour = torontoParts(at).hour;
  return hour >= rankingConfig.surprise.nightFromHour || hour < DAY_BOUNDARY_HOUR;
}

function draw(input: RankingInput, exclude: ReadonlySet<string>, id: number, epoch: number): Deal {
  const slots = surprise(input, { exclude });
  // An empty slot names the reason truthfully: nothing qualifies, or only what was shown already.
  const unfiltered = exclude.size > 0 ? surprise(input) : slots;
  return {
    id,
    at: input.now.getTime(),
    slots,
    seen: slots.map((s, i) => s.item === null && (unfiltered[i]?.item ?? null) !== null),
    night: lateNight(input.now),
    hasOrigin: (input.origin ?? null) !== null,
    epoch,
  };
}

const dealtIds = (deal: Deal) => deal.slots.flatMap((s) => (s.item ? [s.item.candidate.id] : []));

export interface SurpriseSheetProps {
  /** When the sheet was last opened (epoch ms), or null while it is closed. */
  openedAt: number | null;
  onClose(): void;
}

/**
 * The ✦ sheet. Nothing (not even the Week listings) loads until the first open; from then on it
 * stays mounted, so reopening shows the same set and closing keeps its contents during the slide.
 */
export function SurpriseSheet({ openedAt, onClose }: SurpriseSheetProps) {
  const [lastOpened, setLastOpened] = useState<number | null>(openedAt);
  if (openedAt !== null && openedAt !== lastOpened) setLastOpened(openedAt);
  return lastOpened === null ? null : <SurpriseBody openedAt={lastOpened} open={openedAt !== null} onClose={onClose} />;
}

function SurpriseBody({ openedAt, open, onClose }: { openedAt: number; open: boolean; onClose(): void }) {
  const candidates = useCandidates("week");
  const privacy = usePrivacy();
  const device = useDeviceSeed();
  const signalsReady = useSignalsReady();
  const summary = useSignalSummary();
  const saves = useSaves();
  const location = useOrigin();
  const track = useImpressions();
  const forecast = useWeatherForecast();

  const data = candidates.data;
  const expired = candidates.expired || (data !== null && windowEnded(data.window, new Date(openedAt)));
  // M7: whatever forecast is known (fetched, or primed from Discover's page); the deal never waits for it.
  const deviceReady = privacy.ready && device.ready && signalsReady && saves.ready && location.ready;
  const savedIds = useMemo(() => new Set(saves.saved.map((s) => s.id)), [saves.saved]);
  const originPoint = location.origin?.point ?? null;
  const input = useMemo<RankingInput | null>(
    () =>
      data && !expired && deviceReady
        ? {
            candidates: data.candidates,
            window: data.window,
            now: new Date(openedAt),
            filters: NO_FILTERS,
            signals: summary,
            saved: savedIds,
            seed: device.seed,
            personalisation: privacy.personalisation,
            origin: originPoint,
            weather: forecast,
          }
        : null,
    [data, expired, deviceReady, openedAt, summary, savedIds, device.seed, privacy.personalisation, originPoint, forecast],
  );

  const [deal, setDeal] = useState<Deal | null>(null);
  const [noneLeft, setNoneLeft] = useState(false);
  const epoch = useSyncExternalStore(surpriseResets.subscribe, surpriseResets.get, () => 0);
  // Deal on the first open, and again on an open after the set has gone stale or the profile reset.
  if (open && input && (deal === null || openedAt - deal.at > STALE_MS || deal.epoch !== epoch)) {
    setDeal(draw(input, readShown(), (deal?.id ?? 0) + 1, epoch));
    setNoneLeft(false);
  }

  useEffect(() => {
    if (deal) addShown(dealtIds(deal));
  }, [deal]);

  const allSeen = deal !== null && deal.slots.every((s) => s.item === null) && deal.seen.some(Boolean);
  const exhausted = noneLeft || allSeen;

  const shuffle = () => {
    if (!input || !deal) return;
    const now = new Date();
    if (exhausted) {
      clearShown();
      setDeal(draw({ ...input, now }, new Set(), deal.id + 1, epoch));
      setNoneLeft(false);
      return;
    }
    const shown = readShown();
    for (const id of dealtIds(deal)) shown.add(id); // in case storage is unavailable
    const next = draw({ ...input, now }, shown, deal.id + 1, epoch);
    if (next.slots.every((s) => s.item === null)) {
      setNoneLeft(true); // keep the current cards: nothing new to swap in
      return;
    }
    setDeal(next);
    setNoneLeft(false);
  };

  const failed = !input && !deal && (candidates.state === "error" || (expired && candidates.offline));
  // In the header, so it is always in view: the three cards fill the sheet.
  const action = failed ? undefined : (
    <Button variant="quiet" className={styles.shuffle} disabled={!input || !deal} onClick={shuffle}>
      {exhausted ? "Start again" : "Shuffle"}
    </Button>
  );
  return (
    <Sheet open={open} onClose={onClose} title="Surprise me" detent="medium" action={action}>
      {failed ? (
        <Failed expired={expired} offline={candidates.offline} retry={candidates.retry} />
      ) : (
        <Dealt
          deal={deal}
          openedAt={openedAt}
          status={exhausted ? "No new picks left this session." : deal && candidates.offline ? "Offline: picked from the listings saved on this phone." : ""}
          origin={location.origin}
          isSaved={saves.isSaved}
          onToggleSave={saves.toggle}
          track={track}
          onNavigate={onClose}
        />
      )}
    </Sheet>
  );
}

function Failed({ expired, offline, retry }: { expired: boolean; offline: boolean; retry(): void }) {
  return (
    <div className={styles.failed} data-testid="surprise-error">
      <p className={styles.failedText}>
        {expired && offline
          ? "You’re offline, and the listings saved on this phone have ended."
          : offline
            ? "You’re offline, with no saved listings to pick from."
            : "Couldn’t load this week’s listings."}
      </p>
      <Button variant="secondary" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

interface DealtProps {
  deal: Deal | null;
  openedAt: number;
  status: string;
  origin: Origin | null;
  isSaved(id: string): boolean;
  onToggleSave: ReturnType<typeof useSaves>["toggle"];
  track: ReturnType<typeof useImpressions>;
  onNavigate(): void;
}

function Dealt({ deal, openedAt, status, origin, isSaved, onToggleSave, track, onNavigate }: DealtProps) {
  return (
    <div className={styles.body}>
      {deal ? (
        <ol key={`${deal.id}:${openedAt}`} className={styles.list} data-testid="surprise-cards" data-deal-id={deal.id}>
          {deal.slots.map((slot, i) => (
            <SlotCard
              key={slot.kind}
              slot={slot}
              label={slotLabel(slot.kind, deal.hasOrigin)}
              quiet={emptyText(slot.kind, { hasOrigin: deal.hasOrigin, night: deal.night, seen: deal.seen[i] ?? false })}
              now={new Date(deal.at)}
              origin={origin}
              saved={isSaved(slot.item?.candidate.id ?? "")}
              onToggleSave={onToggleSave}
              track={track}
              onNavigate={onNavigate}
            />
          ))}
        </ol>
      ) : (
        <SurpriseSkeleton />
      )}
      <p className={styles.status} role="status" data-testid="surprise-status">
        {status}
      </p>
    </div>
  );
}

interface SlotCardProps {
  slot: SurpriseSlot;
  label: string;
  /** The line an empty slot shows. */
  quiet: string;
  now: Date;
  origin: Origin | null;
  saved: boolean;
  onToggleSave: ReturnType<typeof useSaves>["toggle"];
  track: ReturnType<typeof useImpressions>;
  onNavigate(): void;
}

function SlotCard({ slot, label, quiet, now, origin, saved, onToggleSave, track, onNavigate }: SlotCardProps) {
  const item = slot.item;
  if (!item) {
    return (
      <li className={styles.slot} data-slot={slot.kind}>
        <article className={`${styles.card} ${styles.empty}`}>
          <h3 className={styles.kind}>{label}</h3>
          <p className={styles.emptyText}>{quiet}</p>
        </article>
      </li>
    );
  }
  const c = item.candidate;
  const event = cardEvent(c, item.slot, item.bucket);
  const where = c.venue ?? c.neighbourhood;
  const walk = walkFrom(origin, c);
  return (
    <li className={styles.slot} data-slot={slot.kind}>
      <article
        className={styles.card}
        data-event-id={c.id}
        ref={(el) => track(el, { eventId: c.id, category: c.category, venue: c.venue, fields: event.fields })}
      >
        <h3 className={styles.kind}>{label}</h3>
        <p className={styles.title}>
          <Link href={eventPath(c.id, c.slug)} className={styles.stretched} onClick={onNavigate}>
            {c.title}
          </Link>
        </p>
        <p className={styles.meta}>{[formatSlot(item.slot, now), where].filter(Boolean).join(" · ")}</p>
        <p className={styles.meta}>
          <PriceText price={c.price} />
          {walk ? (
            <>
              {" · "}
              <WalkText estimate={walk} />
            </>
          ) : null}
        </p>
        <span className={styles.save}>
          <SaveButton title={c.title} saved={saved} onSavedChange={() => void onToggleSave(event.snapshot, event.fields)} />
        </span>
      </article>
    </li>
  );
}

/** Same boxes as the dealt cards: nothing moves when they arrive. */
function SurpriseSkeleton() {
  return (
    <div data-testid="surprise-skeleton">
      <p role="status" className="visually-hidden">
        Finding picks
      </p>
      <ol className={styles.list} aria-hidden="true">
        {SURPRISE_KINDS.map((kind) => (
          <li key={kind} className={styles.slot} data-slot={kind}>
            <div className={`${styles.card} ${styles.skeleton}`}>
              <span className={styles.skLine} style={{ width: "32%" }} />
              <span className={styles.skLine} style={{ width: "84%" }} />
              <span className={styles.skLine} style={{ width: "60%" }} />
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
