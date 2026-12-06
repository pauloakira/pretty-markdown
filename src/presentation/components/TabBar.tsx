import { SettingsIcon } from "./SettingsIcon";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import { isTabDirty, type Tab, type TabId } from "../../domain/entities/Tab";
import type { GroupColor, GroupId, TabGroup } from "../../domain/entities/TabGroup";
import { findGroup, resolveDrop, tabUnits, type Workspace } from "../../domain/entities/Workspace";
import { useTabStrip } from "../hooks/useTabStrip";
import { GroupEditor } from "./GroupEditor";
import { TabContextMenu } from "./TabContextMenu";

/** Group commands the tab bar can issue (backed by the TabManager). */
export interface TabGroupActions {
  create: (tabId: TabId) => GroupId | null;
  addTo: (tabId: TabId, groupId: GroupId) => void;
  removeFrom: (tabId: TabId) => void;
  rename: (groupId: GroupId, name: string) => void;
  recolor: (groupId: GroupId, color: GroupColor) => void;
  toggleCollapsed: (groupId: GroupId) => void;
  /** Move a whole group before unit `toUnit` of the other tab-bar units. */
  move: (groupId: GroupId, toUnit: number) => void;
  ungroup: (groupId: GroupId) => void;
  byFolder: () => void;
}

interface TabBarProps {
  workspace: Workspace;
  busy: boolean;
  groups: TabGroupActions;
  onSelect: (id: TabId) => void;
  onClose: (id: TabId) => void;
  /** Close several tabs at once (dirty ones still go through the save prompt). */
  onCloseMany: (ids: readonly TabId[]) => void;
  onNew: () => void;
  onNewInGroup: (groupId: GroupId) => void;
  /** `outside`: dropped on empty bar space or a group chip rather than on a tab. */
  onDrop: (id: TabId, gap: number, outside: boolean) => void;
  onOpenSettings: () => void;
}

const DRAG_THRESHOLD = 5;

interface DragState {
  id: TabId;
  startX: number;
  pointerId: number;
  dragging: boolean;
}

/** A group being dragged by its chip; `gap` is a slot among the other units. */
interface GroupDragState {
  groupId: GroupId;
  startX: number;
  dragging: boolean;
}

/** Where the pointer is during a drag: the insertion gap, and whether it's off the tabs. */
interface DropSpot {
  gap: number;
  outside: boolean;
}

/** Past the last tab by this much counts as empty bar space. */
const OUTSIDE_MARGIN = 12;

/*
 * Touch (iPad) has no right-click, and a quick swipe on a tab is the strip scrolling, so
 * touch works like Safari's tabs on iPad: tap opens a tab; hold opens its menu (a group
 * chip: its editor); keep holding and drag to move it (the menu closes as the drag starts).
 */
const isTouch = (e: ReactPointerEvent<HTMLElement>) => e.pointerType === "touch" || e.pointerType === "pen";

/** How long a touch must be held to open the menu and allow dragging. */
const HOLD_MS = 450;
/** Movement before the hold that makes it a swipe: the strip scrolls instead. */
const SWIPE_TOLERANCE = 10;

interface DropHint {
  x: number;
  text: string;
  color: GroupColor;
}

/** Inline style carrying a group's color to the chip and its tabs' underline. */
export function groupColorStyle(color: GroupColor): CSSProperties {
  return { "--group-color": `var(--group-${color})` } as CSSProperties;
}

/** A group's label for menus and hints (unnamed groups are described by their color). */
export function groupLabel(group: TabGroup): string {
  return group.name || `${group.color[0].toUpperCase()}${group.color.slice(1)} group`;
}

/**
 * Tab bar with Chrome-style tab groups and pointer-based drag-to-reorder.
 *
 * Each group renders as a colored chip followed by its tabs (underlined in the group's
 * color); clicking the chip collapses/expands it, right-clicking opens the group editor,
 * and dragging it moves the whole group between the other tabs and groups.
 * Right-clicking a tab opens the tab menu (add to / remove from a group, close).
 *
 * Drag uses pointer events (not HTML5 drag, which is unreliable in WKWebView): press-and-
 * move past a threshold starts a drag, an insertion marker follows the cursor — with a
 * hint when the drop would join or leave a group — and release commits via `onDrop`.
 */
export function TabBar({
  workspace,
  busy,
  groups,
  onSelect,
  onClose,
  onCloseMany,
  onNew,
  onNewInGroup,
  onDrop,
  onOpenSettings,
}: TabBarProps) {
  const { tabs, activeTabId } = workspace;
  const barRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [dragId, setDragId] = useState<TabId | null>(null);
  const [spot, setSpot] = useState<DropSpot | null>(null);
  const gap = spot?.gap ?? null;
  const [hint, setHint] = useState<DropHint | null>(null);
  const [menu, setMenu] = useState<{ tabId: TabId; x: number; y: number } | null>(null);
  const [editingId, setEditingId] = useState<GroupId | null>(null);
  const [editorAnchor, setEditorAnchor] = useState<DOMRect | null>(null);
  const groupDragRef = useRef<GroupDragState | null>(null);
  const [groupDrag, setGroupDrag] = useState<{ groupId: GroupId; gap: number } | null>(null);
  // A chip drag ends in a click on the chip; this swallows it so it doesn't also collapse.
  const swallowClickRef = useRef(false);
  // The touch press being held (see HOLD_MS); `held` once the hold has fired.
  const holdRef = useRef<{ pointerId: number; x: number; y: number; timer: number; held: boolean } | null>(null);

  const editing = findGroup(workspace, editingId);
  const overflow = useTabStrip(listRef, activeTabId, workspace);

  // Anchor the editor under its chip. Measured after render so a just-created group's
  // chip exists; re-measured as tabs change so it follows the chip.
  useLayoutEffect(() => {
    if (!editingId) return;
    const chip = listRef.current?.querySelector<HTMLElement>(
      `[data-group-id="${CSS.escape(editingId)}"]`,
    );
    if (!chip) {
      setEditingId(null); // the group is gone
      return;
    }
    const rect = chip.getBoundingClientRect();
    setEditorAnchor((prev) =>
      prev && prev.left === rect.left && prev.bottom === rect.bottom ? prev : rect,
    );
  }, [editingId, workspace]);

  /**
   * Insertion gap (0..visible tabs) for a pointer x, by tab midpoints. The pointer is
   * `outside` when it's over a group chip (between two tabs' boxes) or past the last tab.
   */
  const spotAt = (clientX: number): DropSpot => {
    const list = listRef.current;
    if (!list) return { gap: 0, outside: false };
    const rects = Array.from(list.querySelectorAll<HTMLElement>("[data-tab-id]")).map((el) =>
      el.getBoundingClientRect(),
    );
    for (let i = 0; i < rects.length; i += 1) {
      if (clientX < rects[i].left + rects[i].width / 2) {
        const prevRight = i > 0 ? rects[i - 1].right : -Infinity;
        return { gap: i, outside: clientX < rects[i].left - 1 && clientX > prevRight + 1 };
      }
    }
    const last = rects[rects.length - 1];
    return { gap: rects.length, outside: last !== undefined && clientX > last.right + OUTSIDE_MARGIN };
  };

  /** "Joins X" / "Leaves X" when dropping at `next` would change the tab's group. */
  const hintFor = (id: TabId, next: DropSpot, clientX: number): DropHint | null => {
    const tab = tabs.find((t) => t.id === id);
    const target = resolveDrop(workspace, id, next.gap, next.outside);
    if (!tab || !target || target.groupId === tab.groupId) return null;
    const joining = findGroup(workspace, target.groupId);
    const leaving = findGroup(workspace, tab.groupId);
    const group = joining ?? leaving;
    if (!group) return null;
    const left = barRef.current?.getBoundingClientRect().left ?? 0;
    return {
      x: clientX - left,
      text: `${joining ? "Joins" : "Leaves"} ${groupLabel(group)}`,
      color: group.color,
    };
  };

  const cancelHold = () => {
    if (holdRef.current) window.clearTimeout(holdRef.current.timer);
    holdRef.current = null;
  };

  /** Start a touch hold; `onHold` runs if it's held still for HOLD_MS. */
  const startHold = (e: ReactPointerEvent<HTMLElement>, onHold: (x: number, y: number) => void) => {
    cancelHold();
    const element = e.currentTarget;
    const hold = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, timer: 0, held: false };
    hold.timer = window.setTimeout(() => {
      hold.held = true;
      try {
        element.setPointerCapture(hold.pointerId);
      } catch {
        // the touch already ended
      }
      onHold(hold.x, hold.y);
    }, HOLD_MS);
    holdRef.current = hold;
  };

  /**
   * A touch move: before the hold fires, too much movement is a swipe (let the strip
   * scroll); after it, `onDragStart` runs once the touch moves far enough to be a drag.
   * Returns true when the move is left to the drag code.
   */
  const continueHold = (e: ReactPointerEvent<HTMLElement>, onDragStart: () => void): boolean => {
    const hold = holdRef.current;
    if (!hold || e.pointerId !== hold.pointerId) return true;
    if (!hold.held) {
      if (Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > SWIPE_TOLERANCE) cancelHold();
      return false;
    }
    if (Math.abs(e.clientX - hold.x) >= DRAG_THRESHOLD) onDragStart();
    return true;
  };

  // While a touch hold is on, the strip mustn't scroll under the finger: dragging moves
  // the tab instead. (Needs a non-passive listener, so not React's onTouchMove.)
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const onTouchMove = (e: TouchEvent) => {
      if (holdRef.current?.held) e.preventDefault();
    };
    list.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => list.removeEventListener("touchmove", onTouchMove);
  }, []);

  const onTabPointerDown = (e: ReactPointerEvent<HTMLDivElement>, id: TabId) => {
    if (isTouch(e)) {
      startHold(e, (x, y) => {
        setMenu({ tabId: id, x, y });
        dragRef.current = { id, startX: x, pointerId: e.pointerId, dragging: false };
      });
      return;
    }
    if (e.button === 1) {
      onClose(id);
      return;
    }
    if (e.button !== 0) return;
    onSelect(id); // activate on press, like a browser
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { id, startX: e.clientX, pointerId: e.pointerId, dragging: false };
  };

  const onTabPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!continueHold(e, () => setMenu(null))) return;
    const drag = dragRef.current;
    if (!drag) return;
    if (!drag.dragging) {
      if (Math.abs(e.clientX - drag.startX) < DRAG_THRESHOLD) return;
      drag.dragging = true;
      setDragId(drag.id);
    }
    const next = spotAt(e.clientX);
    setSpot(next);
    setHint(hintFor(drag.id, next, e.clientX));
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // capture may already be gone
    }
    if (drag?.dragging && spot) onDrop(drag.id, spot.gap, spot.outside);
    setDragId(null);
    setSpot(null);
    setHint(null);
  };

  const onTabPointerUp = (e: ReactPointerEvent<HTMLDivElement>, id: TabId) => {
    const hold = holdRef.current;
    if (hold && e.pointerId === hold.pointerId) {
      cancelHold();
      if (!hold.held) {
        onSelect(id); // a tap
        return;
      }
    }
    endDrag(e);
  };

  const onTabPointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    cancelHold(); // the strip took the touch (a swipe)
    endDrag(e);
  };

  /** Slot among the units other than `groupId` for a pointer x, by unit midpoints. */
  const unitGapAt = (clientX: number, groupId: GroupId): number => {
    const list = listRef.current;
    if (!list) return 0;
    const rects = Array.from(list.querySelectorAll<HTMLElement>(":scope > [data-unit]"))
      .filter((el) => el.dataset.unit !== groupId)
      .map((el) => el.getBoundingClientRect());
    const index = rects.findIndex((r) => clientX < r.left + r.width / 2);
    return index === -1 ? rects.length : index;
  };

  const onChipPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, groupId: GroupId) => {
    swallowClickRef.current = false;
    if (isTouch(e)) {
      startHold(e, (x) => {
        swallowClickRef.current = true; // a hold isn't a click (collapse)
        setEditingId(groupId);
        groupDragRef.current = { groupId, startX: x, dragging: false };
      });
      return;
    }
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    groupDragRef.current = { groupId, startX: e.clientX, dragging: false };
  };

  const onChipPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!continueHold(e, () => setEditingId(null))) return;
    const drag = groupDragRef.current;
    if (!drag) return;
    if (!drag.dragging) {
      if (Math.abs(e.clientX - drag.startX) < DRAG_THRESHOLD) return;
      drag.dragging = true;
    }
    setGroupDrag({ groupId: drag.groupId, gap: unitGapAt(e.clientX, drag.groupId) });
  };

  const endChipDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    cancelHold(); // a tap: the click toggles the group
    const drag = groupDragRef.current;
    groupDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // capture may already be gone
    }
    if (drag?.dragging) {
      swallowClickRef.current = true;
      if (groupDrag) groups.move(drag.groupId, groupDrag.gap);
    }
    setGroupDrag(null);
  };

  const startGroup = (tabId: TabId) => {
    const id = groups.create(tabId);
    if (id) setEditingId(id); // name it right away, as Chrome does
  };

  // Render tabs in order, emitting a chip at the start of each group and skipping the
  // tabs of collapsed groups. `visibleIndex` counts rendered tabs (drag gaps use it).
  const visibleCount = tabs.filter((t) => !findGroup(workspace, t.groupId)?.collapsed).length;
  let visibleIndex = 0;
  // While a group is dragged: its insertion marker sits before unit `gap` of the others.
  const otherUnits = groupDrag
    ? tabUnits(workspace).filter((u) => u.kind !== "group" || u.groupId !== groupDrag.groupId)
    : [];
  let unitIndex = 0;
  /** Marker suffix ("insert-before"/"insert-after") for the next non-dragged unit. */
  const nextUnitMarker = (): string | null => {
    const index = unitIndex;
    unitIndex += 1;
    if (!groupDrag) return null;
    if (groupDrag.gap === index) return "insert-before";
    if (groupDrag.gap === otherUnits.length && index === otherUnits.length - 1) return "insert-after";
    return null;
  };

  const renderTab = (tab: Tab, group: TabGroup | null, unitMarker: string | null = null) => {
    const index = visibleIndex;
    visibleIndex += 1;
    const className = [
      "tab",
      tab.id === activeTabId ? "tab--active" : "",
      group ? "tab--grouped" : "",
      tab.id === dragId ? "tab--dragging" : "",
      dragId !== null && gap === index ? "tab--insert-before" : "",
      dragId !== null && gap === visibleCount && index === visibleCount - 1
        ? "tab--insert-after"
        : "",
      unitMarker ? `tab--${unitMarker}` : "",
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <div
        key={tab.id}
        data-tab-id={tab.id}
        data-unit={group ? undefined : tab.id}
        className={className}
        style={group ? groupColorStyle(group.color) : undefined}
        title={tab.document.path ?? tab.document.name}
        onPointerDown={(e) => onTabPointerDown(e, tab.id)}
        onPointerMove={onTabPointerMove}
        onPointerUp={(e) => onTabPointerUp(e, tab.id)}
        onPointerCancel={onTabPointerCancel}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ tabId: tab.id, x: e.clientX, y: e.clientY });
        }}
      >
        <span className="tab__name">{tab.document.name}</span>
        {isTabDirty(tab) && <span className="tab__dirty" aria-label="Unsaved changes">●</span>}
        <button
          className="tab__close"
          aria-label="Close tab"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onClose(tab.id);
          }}
        >
          ×
        </button>
      </div>
    );
  };

  const items: ReactElement[] = [];
  const seen = new Set<GroupId>();
  for (const tab of tabs) {
    const group = findGroup(workspace, tab.groupId);
    if (!group) {
      items.push(renderTab(tab, null, nextUnitMarker()));
      continue;
    }
    if (seen.has(group.id)) continue;
    seen.add(group.id);
    const members = tabs.filter((t) => t.groupId === group.id);
    const dragged = groupDrag?.groupId === group.id;
    const marker = dragged ? null : nextUnitMarker();
    items.push(
      <div
        key={group.id}
        data-unit={group.id}
        style={{ "--group-tabs": group.collapsed ? 0 : members.length } as CSSProperties}
        className={[
          "tabgroup",
          group.collapsed ? "tabgroup--collapsed" : "",
          dragged ? "tabgroup--dragging" : "",
          marker ? `tabgroup--${marker}` : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <div
          className={`tabgroup__head${group.collapsed ? " tabgroup__head--collapsed" : ""}`}
          style={groupColorStyle(group.color)}
        >
          <button
            className={`tabgroup__chip${group.name ? "" : " tabgroup__chip--unnamed"}`}
            data-group-id={group.id}
            aria-expanded={!group.collapsed}
            aria-label={`${groupLabel(group)}, ${members.length} tab${members.length === 1 ? "" : "s"}`}
            title={`${groupLabel(group)} — click to ${group.collapsed ? "expand" : "collapse"}, drag to move, right-click (or hold) to edit`}
            onPointerDown={(e) => onChipPointerDown(e, group.id)}
            onPointerMove={onChipPointerMove}
            onPointerUp={endChipDrag}
            onPointerCancel={endChipDrag}
            onClick={() => {
              if (swallowClickRef.current) {
                swallowClickRef.current = false;
                return;
              }
              groups.toggleCollapsed(group.id);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setEditingId(group.id);
            }}
          >
            {group.name && <span className="tabgroup__name">{group.name}</span>}
            {group.collapsed && <span className="tabgroup__count">{members.length}</span>}
          </button>
        </div>
        {!group.collapsed && members.map((t) => renderTab(t, group))}
      </div>,
    );
  }

  const menuTab = menu ? tabs.find((t) => t.id === menu.tabId) ?? null : null;

  return (
    <div className="tabbar" ref={barRef}>
      <div className="tabbar__strip">
        <div
          className={`tabbar__list${overflow.scrolls ? "" : " tabbar__list--fits"}`}
          ref={listRef}
        >
          {items}
        </div>
        {overflow.start && <span className="tabbar__fade tabbar__fade--start" aria-hidden="true" />}
        {overflow.end && <span className="tabbar__fade tabbar__fade--end" aria-hidden="true" />}
      </div>
      <button
        className="tabbar__new"
        aria-label="Open a document in a new tab"
        onClick={onNew}
        disabled={busy}
      >
        +
      </button>
      <button
        className="tabbar__settings"
        aria-label="Settings"
        title="Settings"
        onClick={onOpenSettings}
      >
        <SettingsIcon />
      </button>
      {hint && (
        <div className="tabbar__drop-hint" style={{ ...groupColorStyle(hint.color), left: hint.x }}>
          {hint.text}
        </div>
      )}
      {menu && menuTab && (
        <TabContextMenu
          x={menu.x}
          y={menu.y}
          tab={menuTab}
          groups={workspace.groups}
          groupSizes={Object.fromEntries(
            workspace.groups.map((g) => [g.id, tabs.filter((t) => t.groupId === g.id).length]),
          )}
          canCloseOthers={tabs.length > 1}
          onNewGroup={() => startGroup(menuTab.id)}
          onAddToGroup={(groupId) => groups.addTo(menuTab.id, groupId)}
          onRemoveFromGroup={() => groups.removeFrom(menuTab.id)}
          onGroupByFolder={groups.byFolder}
          onCloseTab={() => onClose(menuTab.id)}
          onCloseOthers={() => onCloseMany(tabs.filter((t) => t.id !== menuTab.id).map((t) => t.id))}
          onDismiss={() => setMenu(null)}
        />
      )}
      {editing && editorAnchor && (
        <GroupEditor
          key={editing.id}
          group={editing}
          anchor={editorAnchor}
          onRename={(name) => groups.rename(editing.id, name)}
          onRecolor={(color) => groups.recolor(editing.id, color)}
          onOpenInGroup={() => onNewInGroup(editing.id)}
          onToggleCollapsed={() => groups.toggleCollapsed(editing.id)}
          onUngroup={() => groups.ungroup(editing.id)}
          onCloseGroup={() =>
            onCloseMany(tabs.filter((t) => t.groupId === editing.id).map((t) => t.id))
          }
          onDismiss={() => setEditingId(null)}
        />
      )}
    </div>
  );
}
