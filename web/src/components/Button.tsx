import Link, { type LinkProps } from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import styles from "./Button.module.css";

/** primary: the accent call to action (one per screen). secondary: ink outline. quiet: text only. */
export type ButtonVariant = "primary" | "secondary" | "quiet";

const cls = (variant: ButtonVariant, extra?: string) => `${styles.button} ${styles[variant]} ${extra ?? ""}`;

export function Button({
  variant = "primary",
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return <button type={type} className={cls(variant, className)} {...rest} />;
}

export function ButtonLink({
  variant = "primary",
  className,
  children,
  ...rest
}: LinkProps & { variant?: ButtonVariant; className?: string; children: ReactNode }) {
  return (
    <Link className={cls(variant, className)} {...rest}>
      {children}
    </Link>
  );
}
