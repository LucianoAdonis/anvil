import type { ReactNode } from "react";

/** Wraps a table in the bordered, scrollable frame. */
export function TableWrap({ children, maxHeight }: { children: ReactNode; maxHeight?: number }) {
  return (
    <div className="table-wrap" style={maxHeight ? { maxHeight } : undefined}>
      {children}
    </div>
  );
}
