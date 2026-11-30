"use client";

import { useState } from "react";
import { Icon } from "./Icon";
import styles from "./SaveButton.module.css";

export interface SaveButtonProps {
  /** The event title, for the accessible name ("Save Jazz at the Rex"). */
  title: string;
  defaultSaved?: boolean;
  onSavedChange?: (saved: boolean) => void;
  /** Glass when it floats over an image. */
  glass?: boolean;
}

/** The ♡ toggle. Saved state is the one place a heart uses the accent. */
export function SaveButton({ title, defaultSaved = false, onSavedChange, glass = false }: SaveButtonProps) {
  const [saved, setSaved] = useState(defaultSaved);
  const [popping, setPopping] = useState(false); // only a user's tap animates, never first render
  return (
    <button
      type="button"
      aria-pressed={saved}
      aria-label={`Save ${title}`}
      className={`${styles.save} ${glass ? `glass ${styles.glass}` : ""}`}
      data-pop={popping || undefined}
      onAnimationEnd={() => setPopping(false)}
      onClick={() => {
        setPopping(!saved);
        setSaved(!saved);
        onSavedChange?.(!saved);
      }}
    >
      <Icon name="heart" size={20} filled={saved} />
    </button>
  );
}
