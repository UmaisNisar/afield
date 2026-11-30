import type { ButtonHTMLAttributes, ReactNode } from "react";
import styles from "./Chip.module.css";

export interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> {
  children: ReactNode;
  /** Toggle chips set this (aria-pressed); action chips such as "More" leave it out. */
  pressed?: boolean;
}

/** A 32 px pill inside a 44 px hit area. Selected chips use ink, never the accent. */
export function Chip({ children, pressed, className, ...rest }: ChipProps) {
  return (
    <button type="button" aria-pressed={pressed} className={`${styles.chip} ${className ?? ""}`} {...rest}>
      <span className={styles.pill}>{children}</span>
    </button>
  );
}
