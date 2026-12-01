import type { ButtonHTMLAttributes, Ref } from "react";
import { Icon, type IconName } from "./Icon";
import styles from "./CircleButton.module.css";

export interface CircleButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> {
  icon: IconName;
  /** Icon-only button: the label is required and becomes its accessible name. */
  label: string;
  /** Glass only when it floats over images or the map (DESIGN_SYSTEM §5). Flat on paper otherwise. */
  glass?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** A 44 pt round icon button. */
export function CircleButton({ icon, label, glass = false, className, ...rest }: CircleButtonProps) {
  const look = glass ? `glass ${styles.glass}` : styles.flat;
  return (
    <button type="button" aria-label={label} className={`${styles.circle} ${look} ${className ?? ""}`} {...rest}>
      <Icon name={icon} size={20} />
    </button>
  );
}
