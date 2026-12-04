import type { ReactNode } from "react";

/**
 * Scopes the casebook ("historical") theme to its children.
 * Use only for cases more than 100 years old; recent content must never be wrapped.
 */
export function HistoricThemeWrapper({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`theme-historical${className ? ` ${className}` : ""}`}>
      {children}
    </div>
  );
}
