import type { ReactNode } from "react";
import styles from "./EmptyState.module.css";

/** One plain line (and maybe an action). No illustrations, per UX_DESIGN §3.1. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={styles.empty}>
      <p className={styles.title}>{title}</p>
      {children ? <p className={styles.body}>{children}</p> : null}
      {action ? <div className={styles.action}>{action}</div> : null}
    </div>
  );
}
