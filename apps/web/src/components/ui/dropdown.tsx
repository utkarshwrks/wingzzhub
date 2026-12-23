"use client";

import Link from "next/link";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { cn } from "@/lib/utils";

/**
 * A small menu that drops from a button, written by hand so that no menu
 * library is loaded with every page for the two items of the account menu.
 *
 * It follows the WAI-ARIA menu button pattern: the button says whether the
 * menu is open (`aria-expanded`); Enter, Space, a click or the down arrow
 * open it; the arrows, Home, End and typing a first letter move between
 * items; Escape closes it and gives focus back to the button; Tab and a click
 * anywhere else close it.
 */

interface MenuState {
  open: boolean;
  /** Which item gets focus on opening: none for a mouse or a finger. */
  focusOnOpen: "first" | "last" | null;
  setOpen: (open: boolean, focus?: "first" | "last" | null) => void;
  trigger: RefObject<HTMLButtonElement | null>;
  id: string;
}

const MenuContext = createContext<MenuState | null>(null);

function useMenu(): MenuState {
  const menu = useContext(MenuContext);
  if (!menu) throw new Error("Dropdown parts must be used inside Dropdown");
  return menu;
}

export function Dropdown({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ open: boolean; focus: "first" | "last" | null }>({
    open: false,
    focus: null,
  });
  const trigger = useRef<HTMLButtonElement | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const { open } = state;

  useEffect(() => {
    if (!open) return;
    // A press or a focus anywhere outside closes the menu and leaves focus
    // where the person put it.
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setState({ open: false, focus: null });
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  return (
    <MenuContext.Provider
      value={{
        open,
        focusOnOpen: state.focus,
        setOpen: (next, focus = null) => setState({ open: next, focus }),
        trigger,
        id,
      }}
    >
      <div ref={root} className="relative">
        {children}
      </div>
    </MenuContext.Provider>
  );
}

export function DropdownTrigger({
  className,
  children,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "onClick" | "onKeyDown">) {
  const { open, setOpen, trigger, id } = useMenu();
  return (
    <button
      {...props}
      ref={trigger}
      type="button"
      id={`${id}-trigger`}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? `${id}-menu` : undefined}
      className={className}
      // `detail` is 0 when the click came from Enter or Space: a keyboard
      // user lands on the first item, as with the arrow keys.
      onClick={(event) => setOpen(!open, event.detail === 0 ? "first" : null)}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setOpen(true, event.key === "ArrowDown" ? "first" : "last");
        }
      }}
    >
      {children}
    </button>
  );
}

const items = (menu: HTMLElement): HTMLElement[] =>
  Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])'));

export function DropdownContent({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const { open, focusOnOpen, setOpen, trigger, id } = useMenu();
  const menu = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || !menu.current) return;
    const all = items(menu.current);
    const target =
      focusOnOpen === "first" ? all[0] : focusOnOpen === "last" ? all[all.length - 1] : null;
    // With a mouse or a finger the menu itself takes focus, so the arrow keys
    // and Escape work at once and no item looks chosen.
    (target ?? menu.current).focus();
  }, [open, focusOnOpen]);

  if (!open) return null;

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const all = items(event.currentTarget);
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => {
      event.preventDefault();
      all[Math.max(0, Math.min(all.length - 1, index))]?.focus();
    };
    if (event.key === "ArrowDown") go(at + 1);
    else if (event.key === "ArrowUp") go(at < 0 ? all.length - 1 : at - 1);
    else if (event.key === "Home" || event.key === "PageUp") go(0);
    else if (event.key === "End" || event.key === "PageDown") go(all.length - 1);
    else if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") {
      // Focus goes back to the button first, so Tab carries on from there.
      close();
    } else if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey) {
      // Typing a letter moves to the next item that starts with it.
      const letter = event.key.toLowerCase();
      const after = [...all.slice(at + 1), ...all.slice(0, at + 1)];
      after.find((item) => item.textContent?.trim().toLowerCase().startsWith(letter))?.focus();
    }
  }

  return (
    <div
      ref={menu}
      id={`${id}-menu`}
      role="menu"
      aria-orientation="vertical"
      aria-labelledby={`${id}-trigger`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className={cn(
        "border-border bg-surface text-text shadow-lift absolute top-full right-0 z-50 mt-2 max-w-[calc(100vw-2rem)] min-w-56 rounded-xl border p-1.5 outline-none",
        className,
      )}
    >
      {children}
    </div>
  );
}

const itemClass =
  "focus:bg-surface-2 [&_svg]:text-muted flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-md px-3 text-left text-sm font-medium outline-none [&_svg]:size-4";

/**
 * One choice in the menu: a link when it has `href`, otherwise a button that
 * runs `onSelect`. Either way the menu closes once it has been chosen.
 */
export function DropdownItem({
  href,
  onSelect,
  className,
  children,
}: {
  href?: string;
  onSelect?: () => void;
  className?: string;
  children: ReactNode;
}) {
  const { setOpen } = useMenu();
  const shared = {
    role: "menuitem",
    tabIndex: -1,
    className: cn(itemClass, className),
    // The pointer highlights what it is over, the same way the arrows do.
    onPointerMove: (event: { currentTarget: HTMLElement }) => {
      if (document.activeElement !== event.currentTarget) event.currentTarget.focus();
    },
    onClick: () => {
      setOpen(false);
      onSelect?.();
    },
  } as const;
  if (href !== undefined) {
    return (
      <Link
        {...shared}
        href={href}
        // A link is followed by Enter alone; in a menu Space chooses too.
        onKeyDown={(event) => {
          if (event.key === " ") {
            event.preventDefault();
            event.currentTarget.click();
          }
        }}
      >
        {children}
      </Link>
    );
  }
  return (
    <button {...shared} type="button">
      {children}
    </button>
  );
}

export function DropdownLabel({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return <div className={cn("px-3 py-2 text-sm", className)}>{children}</div>;
}

export function DropdownSeparator() {
  return <div role="separator" aria-orientation="horizontal" className="bg-border my-1 h-px" />;
}
