import { useCallback, useEffect, useRef } from "react";
import { Platform, type View } from "react-native";

// The plugin typechecks without the DOM library. Declare only what this bridge uses.
interface DomEvent {
  clientX: number;
  clientY: number;
  pointerType?: string;
  preventDefault(): void;
  stopPropagation(): void;
  dataTransfer: { setData(type: string, data: string): void; effectAllowed: string; dropEffect: string } | null;
}
interface DomElement {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: (event: DomEvent) => void): void;
  removeEventListener(type: string, listener: (event: DomEvent) => void): void;
  getBoundingClientRect(): { top: number; height: number };
}

export interface WebHandlers {
  draggable?: boolean;
  onContextMenu?(at: { x: number; y: number }): void;
  onDragStart?(): void;
  /** Return true to accept the drop here. */
  onDragOver?(y: number, top: number, height: number): boolean;
  /** Return true when handled. */
  onDrop?(): boolean;
  onDragEnd?(): void;
  /** Mouse enters or leaves the element itself; moving between its children does not fire. */
  onHover?(hovered: boolean): void;
  /** Native browser tooltip. */
  title?: string;
}

/**
 * Right-click, hover, tooltip and HTML5 drag-and-drop on React Native Web, attached to the element RNW renders,
 * so RNW never strips the DOM props. A no-op on iOS and Android.
 */
export function useWeb(handlers: WebHandlers) {
  const latest = useRef(handlers);
  latest.current = handlers;
  // RNW's mergeRefs drops React 19 callback-ref cleanups, so keep our own.
  const off = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      off.current?.();
      off.current = null;
    },
    [],
  );
  const draggable = Boolean(handlers.draggable);
  const title = handlers.title;
  // Only the events this element handles get a listener; a change in which ones re-attaches.
  const used = [
    handlers.onContextMenu && "contextmenu",
    draggable && handlers.onDragStart && "dragstart",
    handlers.onDragOver && "dragover",
    handlers.onDrop && "drop",
    handlers.onDragEnd && "dragend",
    handlers.onHover && "pointerenter pointerleave",
  ]
    .filter(Boolean)
    .join(" ");
  return useCallback(
    (node: View | null) => {
      off.current?.();
      off.current = null;
      if (Platform.OS !== "web" || !node) return;
      const el = node as unknown as DomElement;
      if (draggable) el.setAttribute("draggable", "true");
      if (title) el.setAttribute("title", title);
      const all: Record<string, (event: DomEvent) => void> = {
        contextmenu: (e) => {
          const open = latest.current.onContextMenu;
          if (!open) return;
          e.preventDefault();
          e.stopPropagation();
          open({ x: e.clientX, y: e.clientY });
        },
        // No stopPropagation: RNW's document listener must see dragstart to cancel the press.
        dragstart: (e) => {
          const start = latest.current.onDragStart;
          if (!draggable || !start) return;
          if (e.dataTransfer) {
            e.dataTransfer.setData("text/plain", "");
            e.dataTransfer.effectAllowed = "move";
          }
          start();
        },
        dragover: (e) => {
          const rect = el.getBoundingClientRect();
          if (!latest.current.onDragOver?.(e.clientY, rect.top, rect.height)) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        },
        drop: (e) => {
          if (!latest.current.onDrop?.()) return;
          e.preventDefault();
          e.stopPropagation();
        },
        dragend: () => latest.current.onDragEnd?.(),
        // pointerenter/leave don't bubble from children, so the whole row stays one hover target.
        pointerenter: (e) => {
          if (e.pointerType !== "touch") latest.current.onHover?.(true);
        },
        pointerleave: () => latest.current.onHover?.(false),
      };
      const listeners = Object.entries(all).filter(([type]) => used.split(" ").includes(type));
      for (const [type, listener] of listeners) el.addEventListener(type, listener);
      off.current = () => {
        for (const [type, listener] of listeners) el.removeEventListener(type, listener);
        el.removeAttribute("draggable");
        el.removeAttribute("title");
      };
    },
    [draggable, title, used],
  );
}

export const menuShadow = Platform.select({
  web: { boxShadow: "0 12px 32px rgba(0,0,0,0.5), 0 2px 6px rgba(0,0,0,0.3)" },
  default: {
    shadowColor: "#000",
    shadowOpacity: 0.5,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
});
