"use client";

import { useState } from "react";
import { Icon } from "./Icon";
import styles from "./SaveButton.module.css";

export interface SaveButtonProps {
  /** The event title, for the accessible name ("Save Jazz at the Rex"). */
  title: string;
  defaultSaved?: boolean;
  /** Controlled state (e.g. from useSaves). When set, `defaultSaved` is ignored. */
  saved?: boolean;
  onSavedChange?: (saved: boolean) => void;
  /** Glass when it floats over an image. */
  glass?: boolean;
  /** Text over an image or poster: light glyph without glass (the Feature card's scrim). */
  onImage?: boolean;
}

/** The ♡ toggle. Saved state is the one place a heart uses the accent. */
export function SaveButton({
  title,
  defaultSaved = false,
  saved: controlled,
  onSavedChange,
  glass = false,
  onImage = false,
}: SaveButtonProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultSaved);
  const saved = controlled ?? uncontrolled;
  const [popping, setPopping] = useState(false); // only a user's tap animates, never first render
  return (
    <button
      type="button"
      aria-pressed={saved}
      aria-label={`Save ${title}`}
      className={`${styles.save} ${glass ? `glass ${styles.glass}` : ""} ${onImage ? styles.onImage : ""}`}
      data-pop={popping || undefined}
      onAnimationEnd={() => setPopping(false)}
      onClick={() => {
        setPopping(!saved);
        if (controlled === undefined) setUncontrolled(!saved);
        onSavedChange?.(!saved);
      }}
    >
      <Icon name="heart" size={20} filled={saved} />
    </button>
  );
}
