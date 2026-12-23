import {
  cloneElement,
  isValidElement,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
} from "react";

type AnyRef = Ref<unknown> | undefined;

function assign(ref: AnyRef, node: unknown): (() => void) | void {
  if (typeof ref === "function") return ref(node);
  if (ref) ref.current = node;
}

/** One ref that keeps both the caller's and the child's up to date. */
function bothRefs(first: AnyRef, second: AnyRef): AnyRef {
  if (!first || !second) return first ?? second;
  return (node: unknown) => {
    const undo = [first, second].map((ref) => assign(ref, node) ?? (() => void assign(ref, null)));
    return () => undo.forEach((fn) => fn());
  };
}

/**
 * Renders its one child element with these props added to it, so a link can
 * look and behave like a button (`<Button asChild><Link … /></Button>`).
 *
 * The child's own props win, except that class names and styles are joined
 * and, where both have a handler for the same event, both run (the child's
 * first). Anything other than a single element renders nothing.
 */
export function Slot({
  children,
  ...props
}: HTMLAttributes<HTMLElement> & { children?: ReactNode; ref?: Ref<never> }) {
  if (!isValidElement<Record<string, unknown>>(children)) return null;
  const mine = props as Record<string, unknown>;
  const theirs = children.props;
  const merged: Record<string, unknown> = { ...mine, ...theirs };

  for (const [name, handler] of Object.entries(mine)) {
    const other = theirs[name];
    if (/^on[A-Z]/.test(name) && typeof handler === "function" && typeof other === "function") {
      merged[name] = (...args: unknown[]) => {
        other(...args);
        handler(...args);
      };
    }
  }
  const className = [mine.className, theirs.className].filter(Boolean).join(" ");
  if (className) merged.className = className;
  if (mine.style && theirs.style) {
    merged.style = { ...(mine.style as CSSProperties), ...(theirs.style as CSSProperties) };
  }
  const ref = bothRefs(mine.ref as AnyRef, theirs.ref as AnyRef);
  if (ref) merged.ref = ref;

  return cloneElement(children, merged);
}
