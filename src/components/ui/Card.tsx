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

/** A small card heading row: an uppercase title on the left, actions on the right. */
export function CardHeader({ title, actions, icon }: { title: ReactNode; actions?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="card-head">
      {icon}
      <h3 className="card-title-sm">{title}</h3>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}
