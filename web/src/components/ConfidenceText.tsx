import type { ReactNode } from "react";
import styles from "./ConfidenceText.module.css";

export type Confidence = "verified" | "estimated" | "unknown";

export interface ConfidenceTextProps {
  state: Confidence;
  /** The fact itself, without the "≈" prefix: the component adds it for estimates. */
  children: ReactNode;
  /** Show the "est." tag: on the first estimate on a screen only. */
  firstUse?: boolean;
}

/**
 * A travel, parking or price fact in one of the three confidence states (DESIGN_SYSTEM §8).
 * The meaning is carried by text ("≈", "est.", wording), never by colour alone.
 */
export function ConfidenceText({ state, children, firstUse = false }: ConfidenceTextProps) {
  if (state === "estimated") {
    return (
      <span className={styles.estimated} data-confidence="estimated">
        ≈ {children}
        {firstUse ? <span className={styles.tag}>est.</span> : null}
      </span>
    );
  }
  return (
    <span className={styles[state]} data-confidence={state}>
      {children}
    </span>
  );
}
