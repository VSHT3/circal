/* ------------------------------------------------------------------ *
 * Settings — everything the dial can be told, on one surface.
 *
 * The sidebar is where you look at a day; this is where you configure the
 * instrument. It owns the two rings the dial can grow (daylight, a second
 * timezone), the subscriptions it mirrors, and the only two buttons that can
 * get your data back out of this browser.
 *
 * Settings mutations go straight to `store` rather than through
 * `ShellActions`: the shell has no view state to update for any of them, and
 * five more members on that object would only be a longer way to say `store`.
 *
 * Every row in here is a `SettingRow` — a name, one line saying what it does,
 * and the control at the end of the line — and the rows are *data*, one
 * `Row` per setting under a `Card` under a page. That is what makes the
 * search field at the top possible: one pass over the same list the pages
 * render, so a reader who knows the word but not the page still finds it.
 * ------------------------------------------------------------------ */

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarPlus,
  Check,
  CloudSun,
  Contrast,
  Download,
  Flame,
  Gauge,
  HardDrive,
  Info,
  KeyRound,
  LayoutGrid,
  Link2,
  ListChecks,
  Mail,
  Moon as MoonIcon,
  NotebookPen,
  Orbit,
  PanelLeft,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sunset,
  Timer,
  Trash2,
  Unlink2,
  Upload,
  X,
} from "lucide-react";
import {
  CODE_MAX,
  LOCKED,
  cloud,
  cloudStartedEmpty,
  cloudSupported,
  useCloud,
} from "@/lib/cloudLink";
import { refreshFeed } from "@/lib/feeds";
import { canVibrate } from "@/lib/feedback";
import { formatCount, formatLifeDate, lifeSpan } from "@/lib/life";
import { notify } from "@/lib/notify";
import { mirror, mirrorSupported, useMirror } from "@/lib/mirrorLink";
import { REMIND_LEADS, remindLabel } from "@/lib/remind";
import { SLEEP_ROUTINE_MAX, SLEEP_TARGET_MAX, SLEEP_TARGET_MIN } from "@/lib/sleep";
import {
  AMBIENT_DELAYS,
  BACKUP_INTERVALS,
  DIAL_ITEMS,
  LIFE_EXPECTANCY_RANGE,
  TOTALS_POSITIONS,
  YEAR_QUOTE_MAX,
  defaultCalendarId,
  dialPositionOwner,
  hostLabel,
  store,
  useLastBackup,
  type DialItem,
  type Settings as SettingsValue,
  type TotalsPosition,
} from "@/lib/store";
import { PLACE_OPTIONS, placeForZone } from "@/lib/places";
import { countStamped, stampedPlaces } from "@/lib/travel";
import { sunTimes } from "@/lib/sun";
import { MIN_DURATION } from "@/lib/quickadd";
import {
  MINUTES_PER_DAY,
  allZones,
  atMinutes,
  dayKey,
  formatDuration,
  formatTimeShort,
  fromDayKey,
  startOfDay,
  zoneLabel,
  type WeekStart,
} from "@/lib/time";
import { cn } from "@/lib/utils";
import type { Calendar } from "@/lib/events";
import { useFocusTrap } from "@/components/react/hooks";
import type { SettingsPanelProps } from "@/components/react/types";
import {
  Button,
  DateField,
  DialTile,
  IconButton,
  Kbd,
  NumberField,
  Segmented,
  Select,
  SettingRow,
  Switch,
  TextField,
  TimeField,
} from "@/components/react/ui/primitives";
import { CalendarMark } from "@/components/react/ui/icons";
import SaveFace from "@/components/react/SaveFace";

const EASE = [0.32, 0.72, 0, 1] as const;

/** Built once per module — four hundred entries do not change while the app
 *  is open, and both pickers read the same list. */
const OFF = { value: "", label: "Off" };

const ZONE_OPTIONS = [
  OFF,
  ...allZones()
    .map((zone) => ({ value: zone, label: zoneLabel(zone) }))
    .sort((a, b) => a.label.localeCompare(b.label)),
];

const LIGHTCYCLE_OPTIONS = [OFF, ...PLACE_OPTIONS];

/** The auto-ambient delays, as the row prints them. `0` is the only one that
 *  is not a duration, and it is the default. */
const AMBIENT_OPTIONS = AMBIENT_DELAYS.map((minutes) => ({
  value: String(minutes),
  label: minutes === 0 ? "Never" : minutes === 60 ? "After 1 hour" : `After ${minutes} min`,
}));

/** The nine places, named for readers who cannot see the cells, and for the
 *  menu that says where an item is now. */
const POSITION_NAMES: Record<TotalsPosition, string> = {
  "top-left": "Top left",
  top: "Top",
  "top-right": "Top right",
  left: "Left",
  center: "Centre",
  right: "Right",
  "bottom-left": "Bottom left",
  bottom: "Bottom",
  "bottom-right": "Bottom right",
};

/** What each dial item is called, the one place a dial item's printed word
 *  lives — the tile it stands on, the menu that moves it, and the options
 *  under the grid all read it. */
const DIAL_ITEM_NAMES: Record<DialItem, string> = {
  moon: "Moon",
  totals: "Totals",
  dailyNote: "Daily note",
  countdown: "Countdown",
  dueTasks: "Due tasks",
  streak: "Streak",
  weather: "Weather",
  lightLeft: "Daylight",
};

/** One glyph per item, so a tile is readable before its word is. */
const DIAL_ITEM_ICONS: Record<DialItem, typeof MoonIcon> = {
  moon: MoonIcon,
  totals: Gauge,
  dailyNote: NotebookPen,
  countdown: Timer,
  dueTasks: ListChecks,
  streak: Flame,
  weather: CloudSun,
  lightLeft: Sunset,
};

/** The lead times, as the row prints them — in `remindLabel`'s voice, which
 *  is the event editor's too: one number said one way, on both surfaces that
 *  offer it. */
const REMIND_OPTIONS = REMIND_LEADS.map((minutes) => ({
  value: String(minutes),
  label: remindLabel(minutes),
}));

/** The backup intervals, as the row prints them. */
const BACKUP_OPTIONS = BACKUP_INTERVALS.map((days) => ({
  value: String(days),
  label: `Every ${days} days`,
}));

function relativeAge(at: number): string {
  if (!at) return "never pulled";
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/** "just now" / "3m ago" / "1h 20m ago" — reuses `formatDuration` so a
 *  mirror's age reads in the same voice as every other duration in the app,
 *  rather than inventing a second one for this single caption. */
function mirrorAge(at: number): string {
  if (!at) return "never";
  const minutes = (Date.now() - at) / 60_000;
  return minutes < 1 ? "just now" : `${formatDuration(minutes)} ago`;
}

/**
 * Signing in to the cloud copy is three questions in order — an address, the
 * code that address received, then the passphrase the copy is sealed with —
 * and the third is asked again on every new device, where the first two are
 * not.
 */
type Asking = "email" | "code" | "passphrase";

/**
 * What the panel has *done*, which is deliberately not the same list as what
 * it is asking for. A gesture is recorded the moment it has been made and the
 * transport's own state then says whether it took: `answered` plus `error` is
 * a refused code, where `answered` plus `prompt` is a session. Keeping the two
 * apart is what stops the panel from having to guess a verdict it can read.
 */
type Stage = "email" | "sent" | "answered" | "opened";

interface SignIn {
  stage: Stage;
  email: string;
  code: string;
  passphrase: string;
}

/** Which transport is holding the one live copy, as the card's own choice. */
type Copy = "cloud" | "file" | "off";

/**
 * One setting, as data. `control` is what sits at the end of the line;
 * `children` is for the few things that are not a control — a list of
 * subscriptions, a sign-in flow, the dial's picker — and spans the row.
 *
 * `keywords` is what the search field matches beyond the printed words: a
 * reader looking for "timezone" should find the second ring whether or not
 * the row happens to say the word.
 */
interface Row {
  label: string;
  description?: ReactNode;
  keywords?: string;
  control?: ReactNode;
  children?: ReactNode;
  danger?: boolean;
}

interface CardDef {
  title: string;
  info?: ReactNode;
  rows: Row[];
}

interface PageDef {
  id: TabId;
  label: string;
  icon: typeof Info;
  cards: CardDef[];
}

/** What the info dialog is showing: a card's word and its prose. */
interface InfoText {
  title: string;
  body: ReactNode;
}

/** A group of rows under one word, as a card. The titles are the panel's only
 *  orientation, and they are the one place `.label`'s uppercase mono voice is
 *  still spoken: a row names itself in sentence case, a section names the
 *  rows. */
function Card({
  title,
  info,
  onInfo,
  rows,
}: {
  title: string;
  /** The card's explanation, shown in the info dialog behind the header's
   *  "i". Prose lives there so the rows themselves stay a control plus one
   *  line; warnings that belong to a *decision* stay on the row. */
  info?: ReactNode;
  onInfo?: (next: InfoText) => void;
  rows: Row[];
}) {
  if (rows.length === 0) return null;
  return (
    <section className="mb-3 overflow-hidden rounded-[12px] border border-hairline">
      <div className="flex min-h-[35px] items-center justify-between border-b border-hairline pr-1 pl-3.5">
        <h3 className="label text-ink-2">{title}</h3>
        {info && onInfo && (
          <IconButton label={`About ${title}`} onClick={() => onInfo({ title, body: info })}>
            <Info size={13} strokeWidth={1.75} />
          </IconButton>
        )}
      </div>
      {rows.map((row, i) => (
        <SettingRow
          key={row.label}
          label={row.label}
          description={row.description}
          control={row.control}
          danger={row.danger}
          last={i === rows.length - 1}
        >
          {row.children}
        </SettingRow>
      ))}
    </section>
  );
}

/** One named explanation inside the info dialog: the row's word, then its
 *  sentence — the glossary shape every card's `info` shares. */
function InfoEntry({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="label text-[12px] text-ink-2">{name}</span>
      <span>{children}</span>
    </div>
  );
}

/** Which corner of the screen a free tile stands for, as the arrow that
 *  points at it. The centre is the one that is not a direction. */
const POSITION_ARROWS: Record<TotalsPosition, string> = {
  "top-left": "↖",
  top: "↑",
  "top-right": "↗",
  left: "←",
  center: "•",
  right: "→",
  "bottom-left": "↙",
  bottom: "↓",
  "bottom-right": "↘",
};

/**
 * The dial, as the dial: one 3×3 grid shaped like the stage, each tile
 * printing what stands on it. It replaces eight rows of switch-plus-grid,
 * which asked the same question eight times and answered it in eight places
 * that could disagree about which tile was free.
 *
 * A tile is a menu, not a target: the reader picks a place and is then asked
 * what goes there, so placing, moving and removing are one gesture with one
 * commit behind it (`store.placeDialItem`).
 *
 * A free tile says which corner of the screen it is, in `ink-4` — decorative
 * weight, since it is nine answers to a question nobody asked yet — and the
 * arrow becomes a `+` under the pointer.
 *
 * The sidebar is not here: it is not a place on the stage, and a tenth tile
 * beside nine read as part of the grid. It lives on the moon's own row, the
 * one reading it belongs to.
 */
function DialPicker({ settings }: { settings: SettingsValue }) {
  /** The open menu carries the tile it belongs to, taken from the click that
   *  opened it: the menu is positioned against that box and focus goes back
   *  to it, and an element read out of a ref during render is a value React
   *  never told us had changed. */
  const [open, setOpen] = useState<{ slot: TotalsPosition; anchor: HTMLButtonElement } | null>(
    null,
  );

  /** Focus goes back to the tile the menu belongs to: it is the thing the
   *  reader was pointing at, and the menu is gone. */
  function close() {
    open?.anchor.focus();
    setOpen(null);
  }

  function place(item: DialItem, at: TotalsPosition | null) {
    store.placeDialItem(item, at);
    close();
  }

  return (
    <div className="grid grid-cols-3 gap-1.5">
      {TOTALS_POSITIONS.map((slot) => {
        const occupant = dialPositionOwner(settings, slot);
        const Icon = occupant ? DIAL_ITEM_ICONS[occupant] : null;
        const name = POSITION_NAMES[slot];
        return (
          <DialTile
            key={slot}
            filled={Boolean(occupant)}
            open={open?.slot === slot}
            aria-haspopup="menu"
            aria-expanded={open?.slot === slot}
            aria-label={occupant ? `${name}: ${DIAL_ITEM_NAMES[occupant]}` : `${name}: empty`}
            onClick={(e) => setOpen(open?.slot === slot ? null : { slot, anchor: e.currentTarget })}
          >
            {Icon ? (
              <>
                <Icon size={15} strokeWidth={1.75} />
                <span className="w-full px-0.5 text-center text-[10px] leading-[1.15]">
                  {DIAL_ITEM_NAMES[occupant as DialItem]}
                </span>
              </>
            ) : (
              <span className="relative grid place-items-center">
                <span
                  aria-hidden
                  className="text-[12px] leading-none text-ink-4 group-hover:opacity-0 group-focus-visible:opacity-0"
                >
                  {POSITION_ARROWS[slot]}
                </span>
                <Plus
                  size={13}
                  strokeWidth={1.75}
                  aria-hidden
                  className="absolute text-ink-3 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
                />
              </span>
            )}
          </DialTile>
        );
      })}
      {open && (
        <PlaceMenu
          anchor={open.anchor}
          slotName={POSITION_NAMES[open.slot]}
          settings={settings}
          occupant={dialPositionOwner(settings, open.slot)}
          slot={open.slot}
          onPlace={place}
          onClose={close}
        />
      )}
    </div>
  );
}

/** Where an item stands now, drawn rather than spelled: the nine tiles at
 *  dot size with its own one lit. A word would be a second name for a place
 *  the grid above has already shown the reader. */
function PositionGlyph({ at }: { at: TotalsPosition }) {
  return (
    <span aria-hidden className="grid shrink-0 grid-cols-3 gap-[2px]">
      {TOTALS_POSITIONS.map((position) => (
        <span
          key={position}
          className={cn("size-[3px] rounded-[1px]", position === at ? "bg-ink-2" : "bg-ink-4")}
        />
      ))}
    </span>
  );
}

/**
 * The menu one tile opens: what is here, and everything that could be. A real
 * menu rather than a `<select>` of positions — the question is "what goes
 * here", and the answer is a list of names, since the place was chosen by
 * pressing it.
 *
 * A **portal to `document.body`**, positioned against the tile's own box: the
 * card it opens from is `overflow-hidden` and the page under it scrolls, so a
 * menu inside that card is clipped at the card's border.
 *
 * Escape and the outside press are claimed on `window` **capture** listeners,
 * the mechanism the info card and the editor's pickers already use: the
 * shell's Escape is a bubble listener that would close the whole panel out
 * from under the menu. Scrolling does **not** close it — it re-anchors: a
 * menu that vanished because the panel moved a few pixels under the wheel is
 * a menu nobody can use.
 */
function PlaceMenu({
  anchor,
  slotName,
  settings,
  occupant,
  slot,
  onPlace,
  onClose,
}: {
  anchor: HTMLElement;
  slotName: string;
  settings: SettingsValue;
  occupant: DialItem | null;
  /** The tile this menu belongs to. */
  slot: TotalsPosition;
  onPlace: (item: DialItem, at: TotalsPosition | null) => void;
  onClose: () => void;
}) {
  const box: RefObject<HTMLDivElement | null> = useRef<HTMLDivElement>(null);
  /** A scroll or a resize moves the tile, and the menu is measured against
   *  it during render: this only asks for that render again. */
  const [, reanchor] = useState(0);

  useEffect(() => {
    box.current?.querySelector("button")?.focus({ preventScroll: true });
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    const onMoved = () => reanchor((n) => n + 1);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onMoved);
    window.addEventListener("scroll", onMoved, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onMoved);
      window.removeEventListener("scroll", onMoved, true);
    };
  }, [onClose]);

  /** Arrow keys walk the menu, Home and End jump its ends — the one keyboard
   *  a menu is expected to have. Safe to claim here: the shell's own arrows
   *  are off while a panel is up. Tab leaves, which closes it. */
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Tab") {
      onClose();
      return;
    }
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const items = Array.from(box.current?.querySelectorAll("button") ?? []);
    if (step === 0 && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : (at + step + items.length) % items.length;
    items[next]?.focus();
  }

  /** What is here first, then everything else in `DIAL_ITEMS` order. */
  const items = DIAL_ITEMS.filter((item) => item !== occupant);
  const listed = occupant ? [occupant, ...items] : items;

  const WIDTH = 200;
  const ROW = 30;
  const rect = anchor.getBoundingClientRect();
  const wanted = listed.length * ROW + (occupant ? ROW + 9 : 0) + 8;
  const under = window.innerHeight - rect.bottom - 14;
  const over = rect.top - 14;
  // Below where it fits, above where it does not, and scrolling only when
  // neither side can hold the list.
  const above = wanted > under && over > under;
  const maxHeight = Math.min(wanted, Math.max(above ? over : under, 140));
  const left = Math.min(
    Math.max(rect.left + rect.width / 2 - WIDTH / 2, 8),
    window.innerWidth - WIDTH - 8,
  );

  return createPortal(
    <div
      ref={box}
      role="menu"
      aria-label={`What sits at ${slotName.toLowerCase()}`}
      /* The menu's own keys are handled here and its items are the tab
         stops; `tabIndex` is what makes the container a legal keydown
         target rather than a div listening past its own role. */
      tabIndex={-1}
      onKeyDown={onKeyDown}
      style={{
        top: above ? Math.max(rect.top - maxHeight - 6, 8) : rect.bottom + 6,
        left,
        width: WIDTH,
        maxHeight,
      }}
      className="no-scrollbar fixed z-[70] flex flex-col overflow-y-auto rounded-[10px] border border-hairline bg-surface-2 p-1 shadow-[0_20px_50px_-16px_rgba(0,0,0,0.85)]"
    >
      {listed.map((item) => {
        const Icon = DIAL_ITEM_ICONS[item];
        const here = item === occupant;
        const at = !here && settings[item] ? settings[`${item}At`] : null;
        return (
          <button
            key={item}
            type="button"
            role="menuitem"
            onClick={() => (here ? onClose() : onPlace(item, slot))}
            className="flex h-[28px] shrink-0 items-center gap-2 rounded-[6px] px-2 text-left text-[13px] text-ink transition-colors hover:bg-(--veil-08) pointer-coarse:h-9"
          >
            <Icon size={13} strokeWidth={1.75} className="shrink-0 text-ink-2" />
            <span className="min-w-0 flex-1 truncate">{DIAL_ITEM_NAMES[item]}</span>
            {here && <Check size={12} strokeWidth={2} className="shrink-0 text-accent" />}
            {at && <PositionGlyph at={at} />}
          </button>
        );
      })}
      {occupant && (
        <button
          type="button"
          role="menuitem"
          onClick={() => onPlace(occupant, null)}
          className="mt-1 flex h-[28px] shrink-0 items-center gap-2 rounded-[6px] border-t border-hairline px-2 pt-1 text-left text-[12px] text-ink-2 transition-colors hover:bg-(--veil-08) hover:text-ink pointer-coarse:h-9"
        >
          <X size={12} strokeWidth={1.75} className="shrink-0" />
          Remove
        </button>
      )}
    </div>,
    document.body,
  );
}

/** The panel's map: eight places a setting can be found, instead of one wall
 *  of cards. */
const TABS = [
  { id: "appearance", label: "Appearance", icon: Contrast },
  { id: "dial", label: "Dial", icon: LayoutGrid },
  { id: "sidebar", label: "Sidebar", icon: PanelLeft },
  { id: "rings", label: "Rings", icon: Orbit },
  { id: "views", label: "Views", icon: CalendarPlus },
  { id: "events", label: "Events", icon: Timer },
  { id: "data", label: "Data", icon: HardDrive },
  { id: "about", label: "About", icon: Info },
] as const;

type TabId = (typeof TABS)[number]["id"];

export default function Settings({
  open,
  onClose,
  settings,
  events,
  calendars,
  actions,
}: SettingsPanelProps) {
  const {
    theme,
    clock,
    stampedZones,
    secondZone,
    showZoneName,
    showZoneOffset,
    zoneDaylight,
    zoneMoonlight,
    place,
    daylight,
    moonlight,
    arcLabels,
    joinAdjacent,
    ambientAfter,
    ambientDim,
    ambientDaylight,
    ambientMoonlight,
    ambientZoneRing,
    ambientArcLabels,
    tickSound,
    tickHaptics,
    birth,
    lifeExpectancy,
    milestones,
    lifeLoupe,
    yearQuote,
    inheritMarks,
    moon,
    sidebarMoon,
    moonDetail,
    dailyNote,
    dailyNoteFont,
    countdown,
    countdownTo,
    streak,
    streakCalendar,
    weather,
    weatherExtra,
    remind,
    remindLead,
    backupNudge,
    backupInterval,
    defaultDuration,
    defaultCalendar,
    weekStart,
    wakingFrom,
    wakingTo,
    autoSchedule,
    sleep,
    sleepTarget,
    sleepRoutine,
  } = settings;
  const reducedMotion = useReducedMotion();
  const [feedUrl, setFeedUrl] = useState("");
  const [pulling, setPulling] = useState<string | null>(null);
  const dialog = useFocusTrap<HTMLDivElement>(open);
  const mirrorStatus = useMirror();
  const cloudStatus = useCloud();
  const lastBackup = useLastBackup();
  /** Which tab is showing. Kept across open and close on purpose: the panel
   *  stays mounted, and reopening lands where the last change was made. */
  const [tab, setTab] = useState<TabId>("appearance");
  /** The search field. While it has text the panel shows matching rows from
   *  every page instead of one page: a reader who knows the word does not
   *  have to know which of seven places it was filed under. */
  const [query, setQuery] = useState("");
  if (!open && query) setQuery("");

  /** The open info card, if any — one small dialog for every card's "i".
   *  Dropped when the panel closes: the panel stays mounted, and a reopened
   *  panel starting under a stale explanation would read as a fault. */
  const [info, setInfo] = useState<InfoText | null>(null);
  const infoCard = useRef<HTMLDivElement | null>(null);
  if (!open && info) setInfo(null);

  /** Roving tablist keyboard: arrows move selection and focus together. Safe
   *  to claim arrows here — the shell's own ←/→ hotkeys are off while a
   *  panel is up. */
  function onTabKey(e: KeyboardEvent<HTMLElement>) {
    const delta =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    if (delta === 0) return;
    e.preventDefault();
    const at = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(at + delta + TABS.length) % TABS.length].id;
    setTab(next);
    document.getElementById(`settings-tab-${next}`)?.focus();
  }

  /**
   * The info card claims Escape and Tab on a `window` capture listener while
   * it is up — the editor's own mechanism: the shell's Escape is a bubble
   * listener that would close the whole panel under the card, and the panel's
   * focus trap would walk Tab through controls behind the scrim. The card has
   * exactly one control, so Tab has exactly one place to go. Focus is handed
   * back to the "i" that opened it.
   */
  useEffect(() => {
    if (!info) return;
    const back = document.activeElement as HTMLElement | null;
    infoCard.current?.focus({ preventScroll: true });
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setInfo(null);
      } else if (e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        infoCard.current?.querySelector("button")?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      if (back?.isConnected) back.focus();
    };
  }, [info]);
  /**
   * The sign-in flow, as one value rather than four `useState`s: it is one
   * gesture in three steps, and a stage that could disagree with the text it
   * is collecting is a stage that will.
   */
  const [signIn, setSignIn] = useState<SignIn>({
    stage: "email",
    email: "",
    code: "",
    passphrase: "",
  });
  /** One round trip in flight. `unlock` is 600k PBKDF2 rounds, so this is a
   *  visible fraction of a second and a second press would derive the key
   *  twice. */
  const [signingIn, setSigningIn] = useState(false);

  const subscriptions = calendars.filter((c) => c.feed);
  const sun = place ? sunTimes(startOfDay(new Date()), place) : null;
  /**
   * The second zone can only carry a band if the coordinate table knows it:
   * the zone picker offers everything the browser does, which includes `UTC`
   * and a few aliases that have no place behind them. No coordinates, no
   * switch — an offer we cannot keep is worse than one we never made.
   */
  const zonePlace = secondZone ? placeForZone(secondZone) : null;
  /** Same rule for the vibration switch: no motor, no offer. Desktop and iOS
   *  are both in that camp, and only the sound half is shown there. */
  const vibrates = canVibrate();
  /** Same rule for the mirror: no file handle, no offer — an unusable
   *  Connect button is worse than a section that says plainly it cannot. */
  const canMirror = mirrorSupported();
  /**
   * Same rule again, and the strictest of the three: with no
   * `PUBLIC_SUPABASE_URL` / `PUBLIC_SUPABASE_PUBLISHABLE_KEY` the choice is
   * *absent*, not disabled and not explained. A fork that never configured a
   * project should not learn from this panel that the feature exists.
   */
  const canCloud = cloudSupported();
  /**
   * One live copy at a time, and the panel is where that is enforced —
   * `SYNC.md`'s "the first cut should still be one at a time", which the
   * transport deliberately left to this surface. `off` is the only state
   * either link is not holding something: a `prompt` is a remembered handle
   * or a signed-in session, and an `error` is one gesture from writing. So
   * each side's *advancing* verbs go when the other is engaged, while its
   * retreating ones never do — a reader who arrives with both remembered
   * (a session from before the file was picked) must be able to let one go.
   */
  const mirrorEngaged = canMirror && mirrorStatus.state !== "off";
  const cloudEngaged = canCloud && cloudStatus.state !== "off";
  /** The one message the panel reads rather than only prints: a locked box
   *  wants the passphrase again, where every other failure wants a retry.
   *  Compared against the transport's own constant, so there is still exactly
   *  one place that sentence is written. */
  const cloudLocked = cloudStatus.message === LOCKED;

  /**
   * Which transport the Sync card is showing. Engaged beats asked-for: a live
   * link is a fact, and `wanted` only decides which setup is offered while
   * neither is holding anything.
   */
  const [wanted, setWanted] = useState<Copy>("off");
  const copy: Copy = cloudEngaged ? "cloud" : mirrorEngaged ? "file" : wanted;

  /**
   * Whether this browser is holding the derived key, asked of the transport
   * rather than stored here: the IndexedDB record *is* the switch, so a second
   * copy of that fact in a `Settings` field would be a copy to keep in step —
   * and a synced one would arm this on every other device, which is the one
   * thing "on this device" cannot mean.
   *
   * Re-asked whenever the link's state changes, because a key discarded as
   * stale by `resume` puts the row back to `prompt` and the switch back to off
   * without this surface doing anything.
   */
  const [remembering, setRemembering] = useState(false);
  useEffect(() => {
    let live = true;
    void cloud.remembering().then((on) => {
      if (live) setRemembering(on);
    });
    return () => {
      live = false;
    };
  }, [cloudStatus.state]);

  async function setRemember(on: boolean) {
    setRemembering(on);
    await cloud.remember(on);
  }

  /**
   * The second press. Local to this surface, and dropped the moment the link
   * stops being live, so a confirm strip can never be left standing over a
   * link that has already gone.
   *
   * The **render-phase adjustment** `AGENTS.md` makes a hard convention, and
   * not an effect: `react-hooks/set-state-in-effect` is right to refuse one
   * here, which would render the stale confirm and then render again to take
   * it down. React re-runs this component before touching the DOM, so it is
   * never painted.
   */
  const [deleting, setDeleting] = useState(false);
  if (deleting && cloudStatus.state !== "live" && !cloudLocked) setDeleting(false);

  /**
   * Which of the three the panel is asking for — the gesture made, read
   * against the verdict the transport has already published, so no failure
   * leaves a field standing for a question that was answered.
   *
   * An empty `name` is the sharpest of them: `requestCode` sets the address on
   * the status only where the code actually went out, so no name means nothing
   * was sent and the address is what to ask for again. `answered` splits on
   * the state for the same reason — `error` there is a refused code, and
   * asking for a passphrase to a session that does not exist would send the
   * user round the whole flow to find out.
   *
   * `cloudLocked` overrides all of it: a box that will not open is the
   * passphrase's own failure whenever it happens, including on a link that was
   * live an hour ago.
   */
  const asking: Asking = cloudLocked
    ? "passphrase"
    : cloudStatus.state === "off" || !cloudStatus.name
      ? "email"
      : signIn.stage === "sent"
        ? "code"
        : signIn.stage === "answered" && cloudStatus.state === "error"
          ? "code"
          : "passphrase";

  /** The life the grid would draw with what is set right now — the row prints
   *  where it ends, so the number beside it is never an abstraction. Plain
   *  derivation, not a memo: this card renders when it is opened. */
  const birthDate = /^\d{4}-\d{2}-\d{2}$/.test(birth) ? fromDayKey(birth) : null;
  const span = birthDate ? lifeSpan(birthDate, lifeExpectancy) : null;

  /**
   * The stamps *this app* applied, and the places they name — scoped to
   * `stampedZones`, never "every event with a zone on it". An imported `.ics`
   * lands in the same list carrying zones out of a file, and a colleague's
   * 09:00 New York standup is not this row's to flatten.
   */
  const stampCount = countStamped(events, stampedZones);
  const stampPlaces = stampedPlaces(events, stampedZones);

  /** Undoable, and it says so: the stamp was a decision made in one click,
   *  and so is taking it off. */
  function clearStamps() {
    const cleared = store.clearEventZones();
    if (cleared > 0) {
      notify(`${cleared} event${cleared === 1 ? "" : "s"} floating again`);
    }
  }

  function pickPlace(zone: string) {
    store.setPlace(zone ? placeForZone(zone) : null);
  }

  /**
   * Turning reminders on is the one switch here that has to ask somebody
   * else. Both Chrome and Safari require the prompt to come out of a user
   * gesture, which is why this hangs off the switch rather than off an
   * effect watching the setting — and the setting only goes on if the answer
   * came back `granted`, so a blocked site cannot end up with a switch that
   * says it is on and a browser that will not deliver.
   */
  async function toggleRemind(on: boolean) {
    if (!on) {
      store.setToggle("remind", false);
      return;
    }
    if (typeof Notification === "undefined") {
      notify("This browser has no notifications", "error");
      return;
    }
    const granted =
      Notification.permission === "granted" ||
      (await Notification.requestPermission()) === "granted";
    store.setToggle("remind", granted);
    if (!granted) notify("Notifications are blocked for this site", "error");
  }

  async function pull(calendar: Calendar) {
    setPulling(calendar.id);
    await refreshFeed(calendar);
    setPulling(null);
  }

  async function addFeed() {
    const url = feedUrl.trim();
    if (!url) return;
    const normalised = url.replace(/^webcal:/i, "https:");
    setFeedUrl("");
    const calendar = store.addFeed(normalised, hostLabel(normalised));
    await pull(calendar);
  }

  /**
   * The three gestures. Each is one round trip and each records that it was
   * made — never that it worked, which is the transport's word and is already
   * on the status by the time this returns. `asking` reads the two together.
   *
   * `finally`, in every one of them: a verb that throws before its reset — a
   * failed supabase-js chunk fetch was the measured case — left `signingIn`
   * wedged `true` and every cloud button dead until a reload, since this
   * panel stays mounted across open and close.
   */
  async function sendCode() {
    const email = signIn.email.trim();
    if (!email || signingIn) return;
    setSigningIn(true);
    try {
      await cloud.requestCode(email);
      setSignIn((flow) => ({ ...flow, stage: "sent", code: "" }));
    } finally {
      setSigningIn(false);
    }
  }

  async function submitCode() {
    const code = signIn.code.trim();
    if (!code || signingIn) return;
    setSigningIn(true);
    try {
      await cloud.submitCode(signIn.email.trim(), code);
      setSignIn((flow) => ({ ...flow, stage: "answered", code: "" }));
    } finally {
      setSigningIn(false);
    }
  }

  /** The passphrase is dropped from state the moment it has been used: the
   *  key it derives lives in the transport for the session, and a field this
   *  panel keeps holding it is a copy nothing needs. */
  async function unlockCloud() {
    const passphrase = signIn.passphrase;
    if (!passphrase || signingIn) return;
    setSigningIn(true);
    try {
      await cloud.unlock(passphrase);
      setSignIn((flow) => ({ ...flow, stage: "opened", passphrase: "" }));
    } finally {
      setSigningIn(false);
    }
  }

  /**
   * Back to the address, which is the whole reason the code is a step of its
   * own: a mistyped address sends a code to somebody else, and a flow that
   * cannot go back leaves a reload as the only way out.
   *
   * It signs out rather than merely rewinding, so a code already requested
   * against the old address is dropped with it rather than left able to
   * complete. The address itself is kept, which makes correcting it an edit
   * rather than a retype.
   */
  async function changeAddress() {
    await cloud.disconnect();
    setSignIn((flow) => ({ ...flow, stage: "email", code: "", passphrase: "" }));
  }

  async function signOut() {
    await cloud.disconnect();
    setSignIn({ stage: "email", email: "", code: "", passphrase: "" });
  }

  /**
   * The row goes, and the link goes with it — the transport does both, in that
   * order, because a link left live over a deleted row publishes it again on
   * the next edit.
   */
  async function deleteCopy() {
    if (signingIn) return;
    setSigningIn(true);
    try {
      await cloud.deleteCopy();
    } finally {
      setSigningIn(false);
      setDeleting(false);
      setSignIn({ stage: "email", email: "", code: "", passphrase: "" });
    }
  }

  /**
   * Choosing which copy is live. The advancing half is refused while the
   * other transport is holding something — one live copy at a time — and the
   * refusal is said out loud rather than drawn as a dead segment: a reader
   * who presses Cloud with a file connected has asked a fair question.
   */
  function chooseCopy(next: Copy) {
    if (next === copy) return;
    if (next === "off") {
      if (cloudEngaged) void signOut();
      else if (mirrorEngaged) void mirror.disconnect();
      setWanted("off");
      return;
    }
    if (cloudEngaged || mirrorEngaged) {
      notify("One live copy at a time. Switch this one off first", "error");
      return;
    }
    setWanted(next);
  }

  /**
   * Whichever of the three the flow is on. One renderer rather than a copy
   * per state, because `prompt` and a recoverable `error` ask for exactly the
   * same thing — the difference between them is the sentence above it, which
   * is the transport's to write.
   */
  function cloudFields() {
    if (asking === "email") {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <TextField
            type="email"
            inputMode="email"
            autoComplete="email"
            value={signIn.email}
            onChange={(email) => setSignIn((flow) => ({ ...flow, email }))}
            onEnter={() => void sendCode()}
            label="Email address"
            placeholder="you@example.com"
            className="flex-1 basis-[140px]"
          />
          <Button
            variant="primary"
            icon={<Mail size={13} strokeWidth={1.75} />}
            onClick={() => void sendCode()}
            disabled={!signIn.email.trim() || signingIn}
          >
            Send code
          </Button>
        </div>
      );
    }

    if (asking === "code") {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <TextField
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={CODE_MAX}
            value={signIn.code}
            onChange={(code) => setSignIn((flow) => ({ ...flow, code }))}
            onEnter={() => void submitCode()}
            label="Sign-in code"
            placeholder="Code from the email"
            className="flex-1 basis-[150px] tabular-nums"
          />
          <Button
            variant="primary"
            icon={<Link2 size={13} strokeWidth={1.75} />}
            onClick={() => void submitCode()}
            disabled={!signIn.code.trim() || signingIn}
          >
            Sign in
          </Button>
          <Button
            icon={<ArrowLeft size={13} strokeWidth={1.75} />}
            onClick={() => void changeAddress()}
          >
            Change address
          </Button>
          {/* An expired or lost code should not cost the round trip through
              Change address, which signs the session out on its way. */}
          <Button variant="link" onClick={() => void sendCode()} disabled={signingIn}>
            Send a new code
          </Button>
        </div>
      );
    }

    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <TextField
            type="password"
            autoComplete="current-password"
            value={signIn.passphrase}
            onChange={(passphrase) => setSignIn((flow) => ({ ...flow, passphrase }))}
            onEnter={() => void unlockCloud()}
            label="Passphrase"
            placeholder="passphrase"
            className="flex-1 basis-[140px]"
          />
          <Button
            variant="primary"
            icon={<KeyRound size={13} strokeWidth={1.75} />}
            onClick={() => void unlockCloud()}
            disabled={!signIn.passphrase || signingIn}
          >
            Unlock
          </Button>
          <Button icon={<Unlink2 size={13} strokeWidth={1.75} />} onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
        {/* The trade, at the moment the decision is made, and nowhere else —
            including not here once something has already gone wrong: the
            transport's own sentence is above this one then. */}
        {cloudStatus.state !== "error" && (
          <span className="caption">
            Seals the copy; never sent, never stored. Lose it and only the cloud copy is lost
          </span>
        )}
      </>
    );
  }

  /** The two-press delete, shared by the live branch and the locked one. On
   *  the locked branch it is the way out of a lost passphrase: deleting needs
   *  the session, never the key. */
  function deleteRows(): Row[] {
    if (cloudStatus.state !== "live" && !cloudLocked) return [];
    if (!deleting) {
      return [
        {
          label: "Delete cloud copy",
          keywords: "remove server erase",
          danger: true,
          control: (
            <Button
              variant="danger"
              icon={<Trash2 size={13} strokeWidth={1.75} />}
              onClick={() => setDeleting(true)}
            >
              Delete
            </Button>
          ),
        },
      ];
    }
    return [
      {
        label: "Delete cloud copy",
        keywords: "remove server erase",
        danger: true,
        description: cloudLocked
          ? "The locked copy goes; sign in again to set a new passphrase"
          : "The copy on the server goes; this browser's calendar is untouched",
        control: (
          <>
            <Button
              variant="danger"
              icon={<Trash2 size={13} strokeWidth={1.75} />}
              onClick={() => void deleteCopy()}
              disabled={signingIn}
            >
              Delete the copy
            </Button>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
          </>
        ),
      },
    ];
  }

  /** The cloud half of the Sync card, as rows. */
  function cloudRows(): Row[] {
    if (!canCloud) return [];
    if (cloudStatus.state === "live") {
      return [
        {
          label: cloudStatus.name,
          keywords: "account email signed in synced",
          description: `Synced ${mirrorAge(cloudStatus.at)}`,
          control: (
            <>
              <Button
                icon={<RefreshCw size={13} strokeWidth={1.75} />}
                onClick={() => void cloud.syncNow()}
              >
                Sync now
              </Button>
              <Button
                icon={<Unlink2 size={13} strokeWidth={1.75} />}
                onClick={() => void signOut()}
              >
                Sign out
              </Button>
            </>
          ),
          children: cloudStartedEmpty() ? (
            /* Only while this session's sign-in found an empty slot. The auth
               layer cannot refuse a mistyped address — any email silently
               mints a fresh account — so a copy that started from nothing is
               the one visible symptom of "wrong address". */
            <span className="caption">
              This address had no cloud copy before this sign-in. Expected events here? They may be
              under a different address; any inbox holding a &ldquo;Your circal sign-in code&rdquo;
              email names it
            </span>
          ) : undefined,
        },
        {
          label: "Assistant",
          keywords: "mcp claude ai assistant setup",
          control: (
            <Button
              variant="link"
              href="/assistant/?connection=cloud"
              icon={<ArrowUpRight size={13} strokeWidth={1.75} />}
            >
              Set up an assistant
            </Button>
          ),
        },
        {
          label: "Stay unlocked",
          keywords: "passphrase key remember device",
          description: "Keeps the key on this device, never the passphrase",
          control: (
            <Switch
              checked={remembering}
              onChange={(on) => void setRemember(on)}
              label="Remember the key for the cloud copy on this device"
            />
          ),
        },
        ...deleteRows(),
      ];
    }
    return [
      {
        label: "Cloud copy",
        keywords: "sign in account email supabase sync server",
        description:
          cloudStatus.state === "prompt" || cloudStatus.state === "error"
            ? // The transport's own sentence, printed rather than paraphrased
              // — a second wording is a second vocabulary to drift.
              cloudStatus.message || "An encrypted copy on a server, for your other devices"
            : "An encrypted copy on a server, for your other devices",
        children:
          cloudStatus.state === "error" && !cloudLocked && cloudStatus.at ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                icon={<RefreshCw size={13} strokeWidth={1.75} />}
                onClick={() => void cloud.syncNow()}
              >
                Try again
              </Button>
              <Button
                icon={<Unlink2 size={13} strokeWidth={1.75} />}
                onClick={() => void signOut()}
              >
                Sign out
              </Button>
            </div>
          ) : (
            cloudFields()
          ),
      },
      ...deleteRows(),
    ];
  }

  /** The file half of the Sync card, as rows. */
  function mirrorRows(): Row[] {
    if (!canMirror) {
      return [
        {
          label: "Mirror file",
          keywords: "file mirror json live copy",
          description: "This browser can't hold a file handle; a .json backup still works",
        },
      ];
    }
    if (mirrorStatus.state === "live") {
      return [
        {
          label: mirrorStatus.name,
          keywords: "file mirror json live copy",
          description: `Synced ${mirrorAge(mirrorStatus.at)}`,
          control: (
            <>
              <Button
                icon={<RefreshCw size={13} strokeWidth={1.75} />}
                onClick={() => void mirror.syncNow()}
              >
                Sync now
              </Button>
              <Button
                icon={<Unlink2 size={13} strokeWidth={1.75} />}
                onClick={() => void mirror.disconnect()}
              >
                Disconnect
              </Button>
            </>
          ),
        },
        {
          label: "Assistant",
          keywords: "mcp claude ai assistant setup",
          control: (
            <Button
              variant="link"
              href="/assistant/?connection=file"
              icon={<ArrowUpRight size={13} strokeWidth={1.75} />}
            >
              Set up an assistant
            </Button>
          ),
        },
      ];
    }
    return [
      {
        label: "Mirror file",
        keywords: "file mirror json live copy connect",
        description:
          mirrorStatus.state === "error"
            ? mirrorStatus.message
            : mirrorStatus.state === "prompt"
              ? `${mirrorStatus.name} is remembered; resume to keep it in sync`
              : "A live .json copy in a file you choose, kept in sync as you edit",
        control:
          mirrorStatus.state === "off" ? (
            <Button
              variant="primary"
              icon={<Link2 size={13} strokeWidth={1.75} />}
              onClick={() => void mirror.connect()}
              disabled={cloudEngaged}
            >
              Connect a file…
            </Button>
          ) : (
            <>
              <Button
                variant="primary"
                icon={<Link2 size={13} strokeWidth={1.75} />}
                onClick={() => void mirror.reconnect()}
                disabled={cloudEngaged}
              >
                Resume
              </Button>
              <Button
                icon={<Unlink2 size={13} strokeWidth={1.75} />}
                onClick={() => void mirror.disconnect()}
              >
                Disconnect
              </Button>
            </>
          ),
      },
    ];
  }

  /* ------------------------------ the pages ------------------------------ */

  const copyOptions = [
    ...(canCloud ? [{ id: "cloud" as const, label: "Cloud" }] : []),
    { id: "file" as const, label: "File" },
    { id: "off" as const, label: "Off" },
  ];

  const dialOptions: Row[] = [
    ...(moon || sidebarMoon
      ? [
          {
            label: "Moon detail",
            keywords: "phase icon text",
            control: (
              <Segmented
                value={moonDetail}
                onChange={store.setMoonDetail}
                options={[
                  { id: "icon" as const, label: "Icon" },
                  { id: "icon-text" as const, label: "Icon + text" },
                ]}
              />
            ),
          },
        ]
      : []),
    ...(dailyNote
      ? [
          {
            label: "Daily note font",
            keywords: "libron handwritten virgil markdown",
            control: (
              <Select
                value={dailyNoteFont}
                onChange={store.setDailyNoteFont}
                label="Daily note font"
                className="max-w-full pointer-coarse:min-h-9"
                options={[
                  { value: "default", label: "Default" },
                  { value: "libron", label: "Libron" },
                  { value: "handwritten", label: "Handwritten" },
                ]}
              />
            ),
          },
        ]
      : []),
    ...(countdown
      ? [
          {
            label: "Countdown counts to",
            keywords: "next event deadline task",
            control: (
              <Segmented
                value={countdownTo}
                onChange={store.setCountdownTo}
                options={[
                  { id: "event" as const, label: "Event" },
                  { id: "deadline" as const, label: "Deadline" },
                ]}
              />
            ),
          },
        ]
      : []),
    ...(streak
      ? [
          {
            label: "Streak calendar",
            keywords: "consecutive days habit",
            control: (
              <Select
                value={streakCalendar}
                onChange={store.setStreakCalendar}
                label="Calendar the streak counts"
                className="max-w-full pointer-coarse:min-h-9"
                options={[
                  { value: "", label: "No calendar" },
                  // A subscription is counted by somebody else; a streak is
                  // yours.
                  ...calendars.filter((c) => !c.feed).map((c) => ({ value: c.id, label: c.name })),
                ]}
              />
            ),
          },
        ]
      : []),
    ...(weather
      ? [
          {
            label: "Weather extra",
            keywords: "uv air quality open-meteo privacy forecast",
            description: place
              ? `Uses Open-Meteo with ${place.label}, rounded. Off sends nothing`
              : "No place is set yet. Choose one under Rings first",
            control: (
              <Segmented
                value={weatherExtra}
                onChange={store.setWeatherExtra}
                options={[
                  { id: "none" as const, label: "None" },
                  { id: "uv" as const, label: "UV" },
                  { id: "air" as const, label: "Air" },
                ]}
              />
            ),
          },
        ]
      : []),
  ];

  const pages: PageDef[] = [
    {
      id: "appearance",
      label: "Appearance",
      icon: Contrast,
      cards: [
        {
          title: "Theme",
          info: (
            <p>
              Chrome comes in three greyscales; a slider is a thousand faces nobody tested. Event
              colours stay the same on all of them. Colour belongs to events; the theme only moves
              the ground they sit on
            </p>
          ),
          rows: [
            {
              label: "Chrome",
              keywords: "theme midnight ember paper dark light colour",
              control: (
                <Segmented
                  value={theme}
                  onChange={store.setTheme}
                  options={[
                    { id: "midnight" as const, label: "Midnight" },
                    { id: "ember" as const, label: "Ember" },
                    { id: "paper" as const, label: "Paper" },
                  ]}
                />
              ),
            },
          ],
        },
        {
          title: "Face",
          info: (
            <>
              <InfoEntry name="Clock">
                What the face is called, never its geometry. 12 h puts noon at the top, 24 h
                midnight; every printed time in the app follows it.
              </InfoEntry>
              <InfoEntry name="Arc names">
                When an event's name is drawn along its arc. Hover is the density escape hatch: a
                dozen names on one revolution is text where the shape should be.
              </InfoEntry>
              <InfoEntry name="Join adjacent events">
                Back-to-back events in the same lane meet with a thin divider. Each event stays
                separate.
              </InfoEntry>
              <InfoEntry name="Event marks">
                On, an event with no mark of its own borrows its calendar's. Sensible with one
                calendar per kind of thing; redundant with one per person.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              label: "Clock",
              keywords: "12h 24h hours time format noon midnight",
              control: (
                <Segmented
                  value={clock}
                  onChange={actions.setClock}
                  options={[
                    { id: "12h" as const, label: "12 h" },
                    { id: "24h" as const, label: "24 h" },
                  ]}
                />
              ),
            },
            {
              label: "Arc names",
              keywords: "labels titles events",
              control: (
                <Segmented
                  value={arcLabels}
                  onChange={store.setArcLabels}
                  options={[
                    { id: "always" as const, label: "Always" },
                    { id: "hover" as const, label: "Hover" },
                    { id: "off" as const, label: "Off" },
                  ]}
                />
              ),
            },
            {
              label: "Join adjacent events",
              keywords: "back to back lane divider",
              control: (
                <Switch
                  checked={joinAdjacent}
                  onChange={(on) => store.setToggle("joinAdjacent", on)}
                  label="Join adjacent events"
                />
              ),
            },
            {
              label: "Inherit event marks",
              keywords: "icons glyphs calendar mark",
              control: (
                <Switch
                  checked={inheritMarks}
                  onChange={(on) => store.setToggle("inheritMarks", on)}
                  label="Bare events show the calendar's mark"
                />
              ),
            },
          ],
        },
        {
          title: "Feedback",
          info: (
            <>
              <InfoEntry name="Sound">A click as a drag crosses a step; a sound per key.</InfoEntry>
              <InfoEntry name="Vibration">
                The same cues as a pulse. Offered only where the device has a motor.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              label: "Sound",
              keywords: "click audio keys drag cue",
              control: (
                <Switch
                  checked={tickSound}
                  onChange={(on) => store.setToggle("tickSound", on)}
                  label="Sound"
                />
              ),
            },
            ...(vibrates
              ? [
                  {
                    label: "Vibration",
                    keywords: "haptics pulse motor",
                    control: (
                      <Switch
                        checked={tickHaptics}
                        onChange={(on) => store.setToggle("tickHaptics", on)}
                        label="Vibration"
                      />
                    ),
                  },
                ]
              : []),
          ],
        },
      ],
    },
    {
      id: "dial",
      label: "Dial",
      icon: LayoutGrid,
      cards: [
        {
          title: "Dial layout",
          info: (
            <>
              <InfoEntry name="Totals">
                Booked and free hours, printed on the face. Booked counts the whole day; free only
                your waking hours.
              </InfoEntry>
              <InfoEntry name="Moon">
                The selected day's moon, in the sidebar or on the dial. The centre position sits
                below the readout and agenda.
              </InfoEntry>
              <InfoEntry name="Daily note">
                A Markdown note for the selected day, saved as you type. The icon opens the note.
              </InfoEntry>
              <InfoEntry name="Countdown">
                The wait to the next timed event, or to the next deadline. It counts to an event's
                end while that event is running.
              </InfoEntry>
              <InfoEntry name="Due tasks">
                How many tasks are overdue and how many are due today, with the most urgent one
                named.
              </InfoEntry>
              <InfoEntry name="Streak">
                Consecutive days with something on one calendar of yours, counted back from today.
              </InfoEntry>
              <InfoEntry name="Weather">
                The only thing circal fetches from anywhere but your own machine, and it is off
                until you place it. Your browser asks Open-Meteo about your place, rounded to two
                decimals.
              </InfoEntry>
              <InfoEntry name="Daylight">
                How much daylight the day has left where you are, or when the sun comes back.
              </InfoEntry>
              <InfoEntry name="Places">
                Each place holds one reading. Putting something on a taken place switches off what
                was there.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              // No label: the card's own title names it, and a word on the
              // left of a centred grid is a row with a hole in the middle.
              label: "",
              keywords:
                "places moon totals daily note countdown due tasks streak weather daylight position corner tile place complication widget",
              children: <DialPicker settings={settings} />,
            },
          ],
        },
        {
          title: "Options",
          rows: dialOptions,
        },
      ],
    },
    {
      id: "sidebar",
      label: "Sidebar",
      icon: PanelLeft,
      cards: [
        {
          title: "Sidebar",
          info: (
            <InfoEntry name="Moon">
              The selected day's moon under the mini-month. Independent of the dial's: the two are
              different surfaces, and wanting it beside the month is not a reason to lose it off the
              face. How much it says is the Dial page's Moon detail, which both read.
            </InfoEntry>
          ),
          rows: [
            {
              label: "Moon",
              keywords: "phase sidebar column mini-month",
              control: (
                <Switch
                  checked={sidebarMoon}
                  onChange={(on) => store.setToggle("sidebarMoon", on)}
                  label="Show the moon in the sidebar"
                />
              ),
            },
          ],
        },
      ],
    },
    {
      id: "rings",
      label: "Rings",
      icon: Orbit,
      cards: [
        {
          title: "Rings",
          info: (
            <>
              <InfoEntry name="2nd ring">
                Another timezone's hours on a ring of their own, measured against your clock, with
                that place's own daylight.
              </InfoEntry>
              <InfoEntry name="Lightcycle">
                Your place's daylight and moonlight on the rim, in place of the elapsed trail.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              label: "Second ring",
              keywords: "timezone zone city offset travel",
              control: (
                <Select
                  value={secondZone}
                  onChange={store.setSecondZone}
                  label="Second timezone"
                  className="max-w-[200px]"
                  options={ZONE_OPTIONS}
                />
              ),
              children: secondZone ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <SwitchWord
                    label="City name"
                    checked={showZoneName}
                    onChange={(on) => store.setToggle("showZoneName", on)}
                  />
                  <SwitchWord
                    label="Offset"
                    checked={showZoneOffset}
                    onChange={(on) => store.setToggle("showZoneOffset", on)}
                  />
                  {zonePlace && (
                    <>
                      <SwitchWord
                        label="Daylight"
                        name="Second ring daylight"
                        checked={zoneDaylight}
                        onChange={(on) => store.setToggle("zoneDaylight", on)}
                      />
                      <SwitchWord
                        label="Moonlight"
                        name="Second ring moonlight"
                        checked={zoneMoonlight}
                        onChange={(on) => store.setToggle("zoneMoonlight", on)}
                      />
                    </>
                  )}
                </div>
              ) : undefined,
            },
            {
              label: "Lightcycle",
              keywords: "daylight moonlight sunrise sunset place city twilight",
              description: place
                ? sun?.polar === "day"
                  ? "Midnight sun"
                  : sun?.polar === "night"
                    ? "Polar night"
                    : sun?.sunrise != null && sun.sunset != null
                      ? `${formatTimeShort(atMinutes(new Date(), sun.sunrise), clock)} – ${formatTimeShort(atMinutes(new Date(), sun.sunset), clock)} today`
                      : "No sunrise today"
                : "Daylight and moonlight on the rim, for your place",
              control: (
                <Select
                  value={place?.zone ?? ""}
                  onChange={pickPlace}
                  label="Place"
                  className="max-w-[200px]"
                  options={LIGHTCYCLE_OPTIONS}
                />
              ),
              children: place ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <SwitchWord
                    label="Daylight"
                    checked={daylight}
                    onChange={(on) => store.setToggle("daylight", on)}
                  />
                  <SwitchWord
                    label="Moonlight"
                    checked={moonlight}
                    onChange={(on) => store.setToggle("moonlight", on)}
                  />
                </div>
              ) : undefined,
            },
          ],
        },
        {
          title: "Ambient",
          info: (
            <>
              <InfoEntry name="Ambient">
                Chrome away, dial to the window. A display mode: its switches only take away what
                the working face already draws.
              </InfoEntry>
              <InfoEntry name="Starts">
                After this long with no input, the dial goes ambient on its own.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              label: "Starts",
              keywords: "idle screensaver fullscreen delay",
              description: (
                <>
                  <Kbd>F</Kbd>, or <Kbd>⇧F</Kbd> for the whole screen
                </>
              ),
              control: (
                <Select
                  value={String(ambientAfter)}
                  onChange={(next) => store.setAmbientAfter(Number(next))}
                  label="Start ambient after"
                  options={AMBIENT_OPTIONS}
                />
              ),
            },
            // Every one of these annotates something that has to exist first,
            // so with a bare dial the row is not empty — it is not there.
            ...(place || secondZone
              ? [
                  {
                    label: "Ambient shows",
                    keywords: "daylight moonlight dusk dim second ring",
                    children: (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        {place && (
                          <>
                            <SwitchWord
                              label="Daylight"
                              name="Ambient daylight"
                              checked={ambientDaylight}
                              onChange={(on) => store.setToggle("ambientDaylight", on)}
                            />
                            <SwitchWord
                              label="Moonlight"
                              name="Ambient moonlight"
                              checked={ambientMoonlight}
                              onChange={(on) => store.setToggle("ambientMoonlight", on)}
                            />
                            <SwitchWord
                              label="Dusk dim"
                              name="Dim with the lightcycle"
                              checked={ambientDim}
                              onChange={(on) => store.setToggle("ambientDim", on)}
                            />
                          </>
                        )}
                        {secondZone && (
                          <SwitchWord
                            label="2nd ring"
                            name="Second ring in ambient"
                            checked={ambientZoneRing}
                            onChange={(on) => store.setToggle("ambientZoneRing", on)}
                          />
                        )}
                      </div>
                    ),
                  },
                ]
              : []),
            {
              label: "Ambient arc names",
              keywords: "labels titles ambient",
              control: (
                <Segmented
                  value={ambientArcLabels}
                  onChange={store.setAmbientArcLabels}
                  options={[
                    { id: "always" as const, label: "Always" },
                    { id: "hover" as const, label: "Hover" },
                    { id: "off" as const, label: "Off" },
                  ]}
                />
              ),
            },
          ],
        },
      ],
    },
    {
      id: "views",
      label: "Views",
      icon: CalendarPlus,
      cards: [
        {
          title: "Week and year",
          info: (
            <>
              <InfoEntry name="Week starts on">
                One setting moves the week strip, the mini-month and the life grid's columns
                together, so no surface can disagree about where a week starts.
              </InfoEntry>
              <InfoEntry name="Year quote">
                A line of yours, printed inside the ring under the year. Empty leaves it bare, and
                it shows only at rest; pointing at a day replaces it with that day's readout.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              label: "Week starts on",
              keywords: "monday sunday saturday first day",
              control: (
                <Segmented
                  value={String(weekStart) as "1" | "0" | "6"}
                  onChange={(next) => store.setWeekStart(Number(next) as WeekStart)}
                  options={[
                    { id: "1" as const, label: "MON" },
                    { id: "0" as const, label: "SUN" },
                    { id: "6" as const, label: "SAT" },
                  ]}
                />
              ),
            },
            {
              label: "Year quote",
              keywords: "line ring text saying",
              children: (
                <TextField
                  value={yearQuote}
                  onChange={store.setYearQuote}
                  maxLength={YEAR_QUOTE_MAX}
                  label="The line under the year ring"
                  placeholder="Say something"
                  className="w-full"
                />
              ),
            },
          ],
        },
        {
          title: "Life",
          info: (
            <>
              <InfoEntry name="Span">
                Birth date to life expectancy, one dot per day. The date stays in this browser, with
                your calendar.
              </InfoEntry>
              <InfoEntry name="Milestones">
                Rings the round days: the ten-thousandth, the twenty-thousandth, the midpoint. Click
                one for what it means.
              </InfoEntry>
              <InfoEntry name="Loupe">
                Point at a day and its whole year comes up on a card, big enough to read and to drag
                a range across.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              label: "Life span",
              keywords: "birth date expectancy dots grid",
              description: span
                ? `${formatCount(span.days)} days, one dot each, ending around ${formatLifeDate(span.death)}`
                : "One dot per day for a whole life",
              control: (
                <>
                  <DateField
                    label="Date of birth"
                    value={birth}
                    onChange={(next) => store.setLife(next, lifeExpectancy)}
                    min="1900-01-01"
                    max={dayKey(new Date())}
                    className="w-[150px]"
                  >
                    <span className="truncate tabular-nums">
                      {birthDate ? formatLifeDate(birthDate) : "Not set"}
                    </span>
                  </DateField>
                  <NumberField
                    label="Life expectancy in years"
                    value={lifeExpectancy}
                    onChange={(next) => store.setLife(birth, next)}
                    suffix="years"
                    min={LIFE_EXPECTANCY_RANGE.min}
                    max={LIFE_EXPECTANCY_RANGE.max}
                  />
                </>
              ),
            },
            {
              label: "Milestones",
              keywords: "marks round days midpoint life",
              control: (
                <Switch
                  checked={milestones}
                  onChange={(on) => store.setToggle("milestones", on)}
                  label="Milestones"
                />
              ),
            },
            {
              label: "Loupe",
              keywords: "magnify year hover life",
              control: (
                <Switch
                  checked={lifeLoupe}
                  onChange={(on) => store.setToggle("lifeLoupe", on)}
                  label="Magnify the year"
                />
              ),
            },
          ],
        },
      ],
    },
    {
      id: "events",
      label: "Events",
      icon: Timer,
      cards: [
        {
          title: "New events",
          info: (
            <>
              <InfoEntry name="Length">
                The span a new event starts with when nothing names one.
              </InfoEntry>
              <InfoEntry name="Calendar">
                Where new events and tasks are created unless you choose a calendar. Subscriptions
                are read-only and never offered.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              label: "Default length",
              keywords: "duration minutes new event",
              control: (
                <NumberField
                  label="Default event length"
                  value={defaultDuration}
                  onChange={store.setDefaultDuration}
                  suffix="min"
                  min={MIN_DURATION}
                  max={MINUTES_PER_DAY}
                />
              ),
            },
            {
              label: "Default calendar",
              keywords: "new events tasks calendar",
              control: (
                <Select
                  label="Calendar for new events and tasks"
                  value={defaultCalendarId(calendars, defaultCalendar)}
                  onChange={store.setDefaultCalendar}
                  className="max-w-[200px]"
                  options={calendars
                    .filter((c) => !c.feed)
                    .map((c) => ({ value: c.id, label: c.name }))}
                />
              ),
            },
          ],
        },
        {
          title: "Day",
          info: (
            <>
              <InfoEntry name="Waking hours">
                What "free" means here: the dial's totals line and the palette's slot search both
                measure free time against these hours.
              </InfoEntry>
              <InfoEntry name="Auto-schedule">
                Plans your unplanned tasks into free gaps by itself, once on load and when a task
                arrives: soonest deadline first, inside these hours, never over a block you placed.
                The sidebar's Fill free time runs the same rule by hand.
              </InfoEntry>
              <InfoEntry name="Suggested bedtime">
                Worked back from the morning: your usual wake time is the start of your waking
                hours, moved earlier when tomorrow's first event, its travel and your morning
                routine need it. Bedtime is that minus the sleep you ask for, or the end of whatever
                keeps you up. The dial draws the night as a dotted arc outside the rim, from the
                evening on, and today's card prints the two times. All-day and free events are
                ignored. Nothing rings: a web page cannot wake you.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              label: "Waking hours",
              keywords: "free time totals slots day window",
              control: (
                <>
                  <TimeField
                    label="Waking hours start"
                    clock={clock}
                    value={atMinutes(new Date(), wakingFrom)}
                    onCommit={(minutes) => store.setWaking(minutes, wakingTo)}
                  />
                  <span className="text-ink-3">–</span>
                  <TimeField
                    label="Waking hours end"
                    clock={clock}
                    value={atMinutes(new Date(), wakingTo)}
                    onCommit={(minutes) => store.setWaking(wakingFrom, minutes)}
                  />
                </>
              ),
            },
            {
              label: "Auto-schedule tasks",
              keywords: "plan tasks free gaps deadline",
              control: (
                <Switch
                  checked={autoSchedule}
                  onChange={(on) => store.setToggle("autoSchedule", on)}
                  label="Auto-schedule"
                />
              ),
            },
            {
              label: "Suggest a bedtime",
              keywords: "sleep bed wake night alarm morning routine",
              description: "A sleep arc on the dial, worked back from tomorrow morning",
              control: (
                <Switch
                  checked={sleep}
                  onChange={(on) => store.setToggle("sleep", on)}
                  label="Suggest a bedtime"
                />
              ),
            },
            ...(sleep
              ? [
                  {
                    label: "Sleep",
                    keywords: "sleep hours target night",
                    control: (
                      <Select
                        label="Sleep you want each night"
                        value={String(sleepTarget)}
                        onChange={(next) => store.setSleep(Number(next), sleepRoutine)}
                        options={[
                          ...new Set([
                            ...Array.from(
                              { length: (SLEEP_TARGET_MAX - SLEEP_TARGET_MIN) / 30 + 1 },
                              (_, i) => SLEEP_TARGET_MIN + i * 30,
                            ),
                            sleepTarget,
                          ]),
                        ]
                          .sort((a, b) => a - b)
                          .map((minutes) => ({
                            value: String(minutes),
                            label: formatDuration(minutes),
                          }))}
                      />
                    ),
                  },
                  {
                    label: "Morning routine",
                    keywords: "sleep wake up morning leave",
                    description: "From waking to leaving, before travel",
                    control: (
                      <NumberField
                        label="Morning routine in minutes"
                        value={sleepRoutine}
                        onChange={(next) => store.setSleep(sleepTarget, next)}
                        suffix="min"
                        min={0}
                        max={SLEEP_ROUTINE_MAX}
                      />
                    ),
                  },
                ]
              : []),
          ],
        },
        {
          title: "Reminders",
          info: (
            <p>
              Reminders fire only while circal is open: with the tab closed they would need a server
              pushing them at you, and circal runs nowhere but this browser. All-day events never
              fire; timed tasks do
            </p>
          ),
          rows: [
            {
              label: "Notify before something starts",
              keywords: "notification alert remind permission",
              description: "Only while circal is open, in this tab",
              control: (
                <Switch
                  checked={remind}
                  onChange={(on) => void toggleRemind(on)}
                  label="Notify before an event starts"
                />
              ),
            },
            ...(remind
              ? [
                  {
                    label: "Warning",
                    keywords: "lead minutes before remind",
                    control: (
                      <Select
                        value={String(remindLead)}
                        onChange={(next) => store.setRemindLead(Number(next))}
                        label="How much warning"
                        options={REMIND_OPTIONS}
                      />
                    ),
                  },
                ]
              : []),
          ],
        },
      ],
    },
    {
      id: "data",
      label: "Data",
      icon: HardDrive,
      cards: [
        {
          title: "Backup",
          info: (
            <>
              <InfoEntry name="Backup">
                Events live in this browser, and "Clear site data" erases them. Without a live
                mirror or cloud copy, a backup is the only copy that survives it.
              </InfoEntry>
              <InfoEntry name="Reminder">
                A line on the main screen when no backup has been saved in a while, with a button
                that saves one. It shows even while a mirror or cloud copy is live: a synced copy
                passes on a mistake as faithfully as an edit, and only a saved file stays as it was.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              label: "Download backup",
              keywords: "json export save copy",
              description: `Last saved ${lastBackup ? relativeAge(lastBackup) : "never"}`,
              control: (
                <Button
                  variant="primary"
                  icon={<Download size={13} strokeWidth={1.75} />}
                  onClick={actions.exportBackup}
                >
                  Download backup
                </Button>
              ),
            },
            {
              label: "Import",
              keywords: "restore json ics file",
              control: (
                <Button icon={<Upload size={13} strokeWidth={1.75} />} onClick={actions.importFile}>
                  Import…
                </Button>
              ),
            },
            {
              label: "Export .ics",
              keywords: "ical calendar share export",
              control: (
                <Button
                  icon={<Download size={13} strokeWidth={1.75} />}
                  onClick={actions.exportIcs}
                >
                  Export .ics
                </Button>
              ),
            },
            {
              label: "Backup reminder",
              keywords: "nudge overdue warn",
              control: (
                <Switch
                  checked={backupNudge}
                  onChange={(on) => store.setToggle("backupNudge", on)}
                  label="Warn when a backup is overdue"
                />
              ),
            },
            ...(backupNudge
              ? [
                  {
                    label: "Remind every",
                    keywords: "interval days backup nudge",
                    control: (
                      <Select
                        value={String(backupInterval)}
                        onChange={(next) => store.setBackupInterval(Number(next))}
                        label="How long between backups"
                        options={BACKUP_OPTIONS}
                      />
                    ),
                  },
                ]
              : []),
          ],
        },
        {
          title: "Sync",
          info: (
            <>
              <InfoEntry name="One live copy">
                One live copy at a time: while the cloud copy is signed in, the file waits, and the
                other way round.
              </InfoEntry>
              <InfoEntry name="Cloud copy">
                One encrypted copy of this calendar on a server, so another device can read it.
                Signing in is a code by email, never a link to click.
              </InfoEntry>
              <InfoEntry name="Mirror file">
                A live .json copy of the calendar in a file you choose, kept in sync as you edit. It
                survives "Clear site data", and a local AI assistant can read and write it.
              </InfoEntry>
              <InfoEntry name="Passphrase">
                Set once, typed on every new device. It seals the copy in this browser and is never
                sent; lose it and the cloud copy is lost, this browser's calendar is not.
              </InfoEntry>
              <InfoEntry name="Stay unlocked">
                Keeps the derived key on this device, never the passphrase. Anyone with this device
                and browser profile can then read and change the calendar on every device on the
                account.
              </InfoEntry>
              <InfoEntry name="Privacy">
                Whoever runs the project knows the email you sign in with; encrypting the calendar
                does not change that.
              </InfoEntry>
            </>
          ),
          rows: [
            {
              label: "Live copy",
              keywords: "sync cloud file mirror off",
              description: "Only one live copy at a time",
              control: <Segmented value={copy} onChange={chooseCopy} options={copyOptions} />,
            },
            ...(copy === "cloud" ? cloudRows() : copy === "file" ? mirrorRows() : []),
          ],
        },
        {
          title: "Subscriptions",
          info: (
            <p>
              Public ICS subscriptions, mirrored read-only and refreshed on launch. A subscription's
              events open read-only and bring no tasks
            </p>
          ),
          rows: [
            {
              label: "Calendar feeds",
              keywords: "ics subscribe url webcal feed",
              description: "Read-only, refreshed on launch",
              children: (
                <>
                  {subscriptions.map((calendar) => (
                    <div key={calendar.id} className="flex items-center gap-2">
                      <CalendarMark icon={calendar.icon} color={calendar.color} size={14} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-[13px] text-ink">{calendar.name}</span>
                        <span
                          className={cn(
                            "truncate text-[11px]",
                            calendar.feed?.error ? "text-danger" : "text-ink-3",
                          )}
                          title={calendar.feed?.error || calendar.feed?.url}
                        >
                          {pulling === calendar.id
                            ? "Pulling…"
                            : calendar.feed?.error || relativeAge(calendar.feed?.fetchedAt ?? 0)}
                        </span>
                      </span>
                      <IconButton
                        label={`Refresh ${calendar.name}`}
                        onClick={() => void pull(calendar)}
                      >
                        <RefreshCw size={13} strokeWidth={1.75} />
                      </IconButton>
                      <IconButton
                        label={`Remove ${calendar.name}`}
                        onClick={() => store.removeCalendar(calendar.id)}
                      >
                        <Trash2 size={13} strokeWidth={1.75} />
                      </IconButton>
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-2">
                    <TextField
                      type="url"
                      inputMode="url"
                      value={feedUrl}
                      onChange={setFeedUrl}
                      onEnter={() => void addFeed()}
                      label="Feed URL"
                      placeholder="https://…/basic.ics"
                      className="flex-1 basis-[140px]"
                    />
                    <Button
                      variant="primary"
                      onClick={() => void addFeed()}
                      disabled={!feedUrl.trim()}
                    >
                      Add
                    </Button>
                  </div>
                </>
              ),
            },
          ],
        },
        {
          title: "Images",
          rows: [
            {
              label: "Save face",
              keywords: "svg png export image screenshot",
              children: <SaveFace />,
            },
          ],
        },
        /* Only when there is something to say: after the travel notice was
           answered with "move", or on a browser that never travelled, nothing
           carries a stamp and a row offering to clear nothing is worse than
           no row. */
        ...(stampCount > 0
          ? [
              {
                title: "Timezone stamps",
                rows: [
                  {
                    label: "Stamped events",
                    keywords: "zones travel clear stamps timezone",
                    description: `Stamped on arrival from ${stampPlaces.join(", ")}`,
                    control: (
                      <Button
                        icon={<RotateCcw size={13} strokeWidth={1.75} />}
                        onClick={clearStamps}
                      >
                        Clear {stampCount} {stampPlaces.length === 1 ? `${stampPlaces[0]} ` : ""}
                        stamp{stampCount === 1 ? "" : "s"}
                      </Button>
                    ),
                  },
                ],
              },
            ]
          : []),
      ],
    },
    {
      id: "about",
      label: "About",
      icon: Info,
      cards: [
        {
          title: "About",
          rows: [
            {
              label: "Tour",
              keywords: "help learn views guide",
              control: (
                <Button
                  variant="link"
                  href="/tour/"
                  icon={<ArrowUpRight size={13} strokeWidth={1.75} />}
                >
                  Learn the four views
                </Button>
              ),
            },
            {
              label: "Manifesto",
              keywords: "why circle argument",
              control: (
                <Button
                  variant="link"
                  href="/manifesto/"
                  icon={<ArrowUpRight size={13} strokeWidth={1.75} />}
                >
                  Why a day is a circle
                </Button>
              ),
            },
            // Nothing to offer a reader whose system has asked for no motion:
            // the sweep is the whole of it, and a button that plays nothing is
            // worse than an absent one.
            ...(reducedMotion
              ? []
              : [
                  {
                    label: "Intro",
                    keywords: "animation replay first visit",
                    control: (
                      <Button
                        icon={<RotateCcw size={13} strokeWidth={1.75} />}
                        onClick={actions.replayIntro}
                      >
                        Play again
                      </Button>
                    ),
                  },
                ]),
          ],
        },
      ],
    },
  ];

  /** The search, over the same list the pages render: a row matches on its
   *  own words, the words its card is filed under, and the page it lives on,
   *  so "backup" finds the whole Backup card and "weather" finds one row. */
  const needle = query.trim().toLowerCase();
  const found = needle
    ? pages.flatMap((page) =>
        page.cards
          .map((card) => ({
            page,
            card,
            rows: card.rows.filter((row) =>
              [
                row.label,
                row.keywords ?? "",
                typeof row.description === "string" ? row.description : "",
                card.title,
                page.label,
              ]
                .join(" ")
                .toLowerCase()
                .includes(needle),
            ),
          }))
          .filter((group) => group.rows.length > 0),
      )
    : [];

  const current = pages.find((page) => page.id === tab) ?? pages[0];

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[55] grid place-items-center bg-black/50 backdrop-blur-[2px]"
          onClick={onClose}
          role="presentation"
          initial={reducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reducedMotion ? undefined : { opacity: 0 }}
          transition={{ duration: 0.16, ease: EASE }}
        >
          <motion.div
            ref={dialog}
            role="dialog"
            aria-modal="true"
            aria-label="Settings"
            /* Nothing here autofocuses — the first control is the close button
               and a settings panel that opens with a ring on Close reads as a
               warning. The container takes focus instead, which is what the
               trap needs to keep Tab inside. */
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            /* One height, whatever the page holds: a card is scrolled, never
               fitted, so a tab with three rows and a tab with twelve leave
               the panel exactly where it was. A dialog that resizes under
               the pointer makes the tab rail move while it is being used. */
            className="relative flex h-[min(900px,88vh)] w-[min(940px,94vw)] flex-col overflow-hidden rounded-[14px] border border-hairline bg-surface shadow-[0_32px_80px_-20px_rgba(0,0,0,0.9)]"
            initial={reducedMotion ? false : { opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={reducedMotion ? undefined : { opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.18, ease: EASE }}
          >
            <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-hairline px-4 py-3">
              <h2 className="text-[17px] font-medium text-ink">Settings</h2>
              <span className="ml-auto flex items-center gap-3">
                <span className="relative flex w-[min(220px,42vw)] items-center">
                  <Search
                    size={13}
                    strokeWidth={1.75}
                    className="pointer-events-none absolute left-2 text-ink-3"
                  />
                  <TextField
                    value={query}
                    onChange={setQuery}
                    label="Search settings"
                    placeholder="Search settings"
                    className="w-full pl-7"
                  />
                </span>
                <IconButton label="Close settings" onClick={onClose}>
                  <X size={15} strokeWidth={1.75} />
                </IconButton>
              </span>
            </div>

            <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
              {/* One tablist, orientation by breakpoint: a rail on the left
                  where there is width, a bar of stacked icon-plus-word tabs
                  under the header where there is not. Roving tabIndex; the
                  arrows move selection and focus together. */}
              {/* A `div`, not `nav`: `tablist` may not sit on a landmark
                  element, and the tabs are one widget, not site navigation. */}
              <div
                role="tablist"
                aria-label="Settings sections"
                className="no-scrollbar flex shrink-0 gap-0.5 overflow-x-auto border-b border-hairline p-2 sm:w-[150px] sm:flex-col sm:gap-1 sm:overflow-x-visible sm:border-r sm:border-b-0"
              >
                {TABS.map(({ id, label, icon: Icon }) => {
                  const on = id === tab && !needle;
                  return (
                    <button
                      key={id}
                      id={`settings-tab-${id}`}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      aria-controls="settings-tab-panel"
                      tabIndex={id === tab ? 0 : -1}
                      onClick={() => {
                        setTab(id);
                        setQuery("");
                      }}
                      onKeyDown={onTabKey}
                      className={cn(
                        "flex flex-1 shrink-0 flex-col items-center gap-1 rounded-[8px] px-1 py-1.5 transition-colors",
                        "sm:h-8 sm:flex-none sm:flex-row sm:justify-start sm:gap-2 sm:px-2.5 sm:py-0 sm:pointer-coarse:h-10",
                        on
                          ? "bg-(--veil-05) text-ink"
                          : "text-ink-2 hover:bg-(--veil-05) hover:text-ink",
                      )}
                    >
                      <Icon
                        size={14}
                        strokeWidth={1.75}
                        className={on ? "text-accent" : "text-ink-3"}
                      />
                      <span className="label text-[10px] sm:text-[11px]">{label}</span>
                    </button>
                  );
                })}
              </div>

              {/* One centred column of cards, not balanced columns: a settings
                  row is a sentence with a control at the end of it, and a
                  320px column turned every one of them into three lines.
                  Keyed by tab (and by "search") so the remount resets the
                  scroll: no page inherits another's position. */}
              <motion.div
                key={needle ? "search" : tab}
                role="tabpanel"
                id="settings-tab-panel"
                aria-labelledby={`settings-tab-${tab}`}
                className="no-scrollbar min-w-0 flex-1 overflow-y-auto p-2.5 sm:p-4"
                initial={reducedMotion ? false : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.14, ease: EASE }}
              >
                <div className="mx-auto w-full max-w-[680px]">
                  {needle ? (
                    found.length === 0 ? (
                      <p className="caption px-1 py-4">Nothing here matches “{query.trim()}”</p>
                    ) : (
                      found.map(({ page, card, rows }) => (
                        <Card
                          key={`${page.id}-${card.title}`}
                          title={`${page.label} · ${card.title}`}
                          rows={rows}
                        />
                      ))
                    )
                  ) : (
                    current.cards.map((card) => (
                      <Card
                        key={card.title}
                        title={card.title}
                        info={card.info}
                        onInfo={setInfo}
                        rows={card.rows}
                      />
                    ))
                  )}
                </div>
              </motion.div>
            </div>

            {/* The info card: a card's prose, on demand. Inside the dialog
                rather than a portal, so the panel's own focus trap still bounds
                Tab; the capture listener above owns Escape while it is up. */}
            {info && (
              <motion.div
                className="absolute inset-0 z-10 flex items-center justify-center bg-black/50 p-4"
                onClick={() => setInfo(null)}
                role="presentation"
                initial={reducedMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.14, ease: EASE }}
              >
                <motion.div
                  ref={infoCard}
                  role="dialog"
                  aria-label={info.title}
                  tabIndex={-1}
                  onClick={(e) => e.stopPropagation()}
                  className="no-scrollbar max-h-full w-[min(480px,100%)] overflow-y-auto rounded-[12px] border border-hairline bg-surface-2 shadow-[0_24px_60px_-16px_rgba(0,0,0,0.8)]"
                  initial={reducedMotion ? false : { opacity: 0, scale: 0.97 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.16, ease: EASE }}
                >
                  <div className="flex min-h-[40px] items-center justify-between border-b border-hairline pr-1.5 pl-4">
                    <h3 className="label text-[12px] text-ink-2">{info.title}</h3>
                    <IconButton label="Close" onClick={() => setInfo(null)}>
                      <X size={14} strokeWidth={1.75} />
                    </IconButton>
                  </div>
                  {/* 15px ink, not `.caption`: this prose is the dialog's whole
                      content, so it reads at body size, not at the annotation
                      size that was hard to read at this remove. */}
                  <div className="flex flex-col gap-4 px-4 pt-3.5 pb-4.5 text-[15px] leading-relaxed text-ink">
                    {info.body}
                  </div>
                </motion.div>
              </motion.div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * A `Switch` with its own word beside it, for the few places a row holds two
 * or three of them — the second ring's four annotations, ambient's three. A
 * row with one switch does not use this: the row's own label names it, and a
 * second copy of that word beside the switch is the "ON" every switch used to
 * carry.
 */
function SwitchWord({
  label,
  name,
  checked,
  onChange,
}: {
  label: string;
  name?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <span className="flex items-center gap-2">
      <Switch checked={checked} onChange={onChange} label={name ?? label} />
      <span className={cn("text-[13px]", checked ? "text-ink" : "text-ink-2")}>{label}</span>
    </span>
  );
}
