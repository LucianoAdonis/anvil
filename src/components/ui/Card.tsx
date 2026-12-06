import type { HTMLAttributes, ReactNode } from "react";

type CardProps = HTMLAttributes<HTMLElement> & {
  as?: "div" | "article" | "section";
  flush?: boolean;
  selected?: boolean;
  interactive?: boolean;
};

export function Card({ as: Tag = "div", flush, selected, interactive, className, children, ...rest }: CardProps) {
  const cls = ["card", flush && "flush", selected && "selected", interactive && "interactive", className].filter(Boolean).join(" ");
  return (
    <Tag className={cls} {...rest}>
      {children}
    </Tag>
  );
}

/** A card heading row: the title on the left, actions on the right. `level` 2 is for a card that
 *  sits straight under the page title, so headings never skip a level. */
export function CardHeader({ title, actions, icon, level = 3 }: { title: ReactNode; actions?: ReactNode; icon?: ReactNode; level?: 2 | 3 }) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div className="card-head">
      {icon}
      <H className="card-title-sm">{title}</H>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}
