"use client";

import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from "react";
import { pillClass } from "./selectedState";

export const TOOLBAR_RADIUS = "rounded-[calc(var(--corp-rad,8px)-2px)]";
export const TOOLBAR_FIELD_CLASS = `h-8 ${TOOLBAR_RADIUS} border border-card-border bg-background px-2.5 text-body-sm text-foreground transition-colors focus:border-primary focus:outline-none disabled:cursor-not-allowed disabled:opacity-50`;

/** Shared flex row for compact filters, selects, segmented switches, and actions. */
export function Toolbar({
  children,
  className = "",
  justify = "start",
}: {
  children: ReactNode;
  className?: string;
  justify?: "start" | "between" | "end";
}) {
  const align =
    justify === "between" ? "justify-between" : justify === "end" ? "justify-end" : "justify-start";
  return (
    <div className={`flex flex-wrap items-center gap-2 ${align} ${className}`.trim()}>
      {children}
    </div>
  );
}

/** Compact 32px native select matching toolbar buttons, inputs, and segmented controls. */
export function ToolbarSelect({
  className = "",
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={`${TOOLBAR_FIELD_CLASS} font-medium ${className}`.trim()}>
      {children}
    </select>
  );
}

/** Compact 32px search/text input matching toolbar buttons, selects, and segmented controls. */
export function ToolbarInput({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`${TOOLBAR_FIELD_CLASS} placeholder:text-muted ${className}`.trim()}
    />
  );
}

type ToolbarButtonTone = "default" | "primary" | "danger";

const BUTTON_TONES: Record<ToolbarButtonTone, string> = {
  default: "border-card-border bg-background text-foreground hover:bg-card-elevated",
  primary: "border-primary bg-primary text-primary-foreground font-semibold hover:bg-primary/90",
  danger: "border-error/50 bg-background text-error hover:bg-error/10",
};

/** Compact 32px action button sharing one height and radius with toolbar inputs and selects. */
export function ToolbarButton({
  tone = "default",
  className = "",
  type = "button",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: ToolbarButtonTone;
}) {
  return (
    <button
      type={type}
      {...props}
      className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 ${TOOLBAR_RADIUS} border px-2.5 text-body-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${BUTTON_TONES[tone]} ${className}`.trim()}
    >
      {children}
    </button>
  );
}

/** Single on/off filter toggle inside a toolbar, obeying the shared filled-primary selection contract. */
export function ToolbarToggle({
  pressed,
  className = "",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  pressed: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      {...props}
      className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 border px-2.5 text-body-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${
        pressed ? "border-primary" : "border-card-border bg-background"
      } ${pillClass(pressed)} ${className}`.trim()}
    >
      {children}
    </button>
  );
}
