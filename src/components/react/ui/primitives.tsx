/* ------------------------------------------------------------------ *
 * The controls the whole app is built from.
 *
 * Every piece of chrome in circal is one of these. Adding a seventh variant
 * of a button is how a product stops looking like one thing, so a new surface
 * composes what is here or the control moves in here first.
 *
 * The typed fields at the bottom are the four ways this app asks for a value:
 * `DateField` and `NumberField`, shared by the settings card and the life
 * view's prompt — the same date and the same number, asked for in two places —
 * then `TimeField`, because `input[type=time]` renders in the browser's locale
 * rather than the app's, and `TextField`, because a panel that spells a bare
 * `<input>` once per surface is four field shapes by the fourth surface.
 * ------------------------------------------------------------------ */

import { ChevronsUpDown } from "lucide-react";
import {
  useState,
  type ButtonHTMLAttributes,
  type ComponentPropsWithRef,
  type ReactNode,
} from "react";
import { PALETTE } from "@/lib/events";
import { formatTime, minutesOfDay, parseClock, type Clock } from "@/lib/time";
import { cn } from "@/lib/utils";

/**
 * The modifier this app's shortcuts are actually pressed with, spelled the way
 * the reader's own keyboard spells it.
 *
 * `useHotkeys` has always accepted either (`e.metaKey || e.ctrlKey`), so every
 * shortcut here already worked on Windows and Linux — the chips were the only
 * part of the app that was Mac-only, telling half its visitors to press a key
 * they do not have. The island is `client:only`, so reading the platform at
 * module scope has no server render to disagree with.
 *
 * Only ⌘ is translated. ⇧, ↵ and ⌫ are printed on the keys themselves or are
 * the universal typographic form, and `Ctrl Shift N` across four segments is
 * a top bar that has to drop something else to fit.
 */
export const MOD = isApple() ? "⌘" : "Ctrl";

function isApple(): boolean {
  if (typeof navigator === "undefined") return true;
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  // `userAgentData.platform` is the only non-deprecated answer and Chromium is
  // the only engine that has it; Safari and Firefox still need the UA string,
  // which is asked exactly one question — "is this Apple" — and nothing that
  // depends on a version.
  const source = data?.platform ?? navigator.userAgent;
  return /mac|iphone|ipad|ipod/i.test(source);
}

/** A keyboard chip. Renders the glyph, never the word ("⌘", not "Cmd") — with
 *  `MOD` the one exception, where the word *is* what the key says. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/**
 * One `label / value` line inside a modal card. Shared by the event editor
 * and the settings panel, which is the whole reason it lives here: two modals
 * with two row grids is two products.
 *
 * **38px is a step, not a minimum.** The editor's two columns hold different
 * rows, so a row taller than one step has to be a whole multiple of it or its
 * rule lands beside the rule of the column next to it rather than on it — and
 * a rule one pixel out reads as a rendering fault, where an obviously
 * different height reads as a different row. `min-h-[38px]` is a border-box
 * figure and the `border-b` is inside it, so a row of two steps has 75px of
 * *content*, not 76. `ColorPicker` is the one control sized against that.
 */
export function FieldRow({
  label,
  children,
  last,
  disabled,
  align,
  fill,
}: {
  label: string;
  children: ReactNode;
  last?: boolean;
  disabled?: boolean;
  /** `top` for a row whose value is a stack rather than a single control. */
  align?: "center" | "top";
  /**
   * Take whatever height the column has left over. For a row whose value is a
   * scrolling list rather than a control: the editor's two columns are
   * stretched to the taller one, so without this the shorter column ends in a
   * hole that looks like it belongs to its last row. Inert unless the parent
   * is a flex column, which is how the same row stays `auto` on one column.
   */
  fill?: boolean;
}) {
  return (
    <div
      className={cn(
        // The label column is a variable so a card with a long label can widen
        // it — `LIGHTCYCLE` overruns 76px — without moving every other card.
        "grid min-h-[38px] grid-cols-[var(--field-label,76px)_1fr] gap-2.5 px-3.5",
        fill
          ? "min-h-0 flex-1 items-stretch py-2.5"
          : align === "top"
            ? "items-start py-2.5"
            : "items-center",
        !last && "border-b border-hairline",
        disabled && "pointer-events-none opacity-40",
      )}
    >
      {/* `ink-2`, not `ink-3`. A row label names the control beside it, and
          `ink-3` is what an *empty* field prints its placeholder in — at the
          same grey the two read as one kind of thing, so a card of unfilled
          rows was a wall of identical grey with the labels no louder than the
          words standing in for missing values. A name is not an absence.
          Every inline `.label` that names a control inside a row moves with
          it, or the row comes apart at the two voices. */}
      <span className={cn("label text-ink-2", (align === "top" || fill) && "pt-1.5")}>{label}</span>
      <div
        className={cn(
          "relative flex min-w-0 text-[14px] text-ink",
          align === "top" || fill ? "flex-col items-stretch gap-2" : "items-center gap-2",
          fill && "min-h-0",
        )}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * One setting, as a line: what it is called, optionally what it does, and the
 * control that changes it. The settings panel's row, and only its row.
 *
 * Deliberately not `FieldRow`. An editor row is a form field — a grid with a
 * label column, so thirteen fields line up as one form — where a setting is a
 * statement with a control at the end of it, and it needs room for the
 * sentence that says what switching it on costs. One grid for both made the
 * labels shout (`.label` is a label voice, and "Daylight left" wrapped in a
 * 76px column) and left a description nowhere to go.
 *
 * The control is `ml-auto`, so it sits at the right end of the line, and the
 * row wraps rather than squeezes: under about 420px the control drops to its
 * own line under the label instead of crushing the words.
 */
export function SettingRow({
  label,
  description,
  control,
  children,
  last,
  danger,
}: {
  label: string;
  /** One line, in `.caption`'s voice. Anything longer belongs in the
   *  section's info card, which is where the full explanation lives. */
  description?: ReactNode;
  control?: ReactNode;
  /** Full-width content under the label: a list, a flow, a picker. */
  children?: ReactNode;
  last?: boolean;
  /** The row destroys something. Tinted so the press that cannot be taken
   *  back is not the next line down from the one that can. */
  danger?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-h-[44px] flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-2.5",
        !last && "border-b border-hairline",
        danger && "bg-(--veil-05)",
      )}
    >
      {/* An empty label is a row whose content names itself — the dial's
          picker under its own card heading — and it takes the whole width,
          centred, rather than leaving a gap where the words would be. */}
      {label && (
        <span className="flex min-w-0 flex-1 basis-[180px] flex-col gap-0.5">
          <span className="text-[13px] leading-snug text-ink">{label}</span>
          {description && <span className="caption">{description}</span>}
        </span>
      )}
      {control && <span className="ml-auto flex shrink-0 items-center gap-2">{control}</span>}
      {children && (
        <div
          className={cn(
            "flex w-full min-w-0 gap-2 text-[13px] text-ink",
            label ? "flex-col items-stretch" : "justify-center",
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  active?: boolean;
}

/**
 * The 28px box is a mouse target and stays one: `pointer-coarse` grows it to
 * 40 on a finger and nothing else about the button moves. Grown rather than
 * given an invisible 44px pseudo-element, because these sit two and three to a
 * group at a 2px gap — a hit area wider than the pitch reaches past its
 * neighbour's centre, and the one that captures the tap is then whichever came
 * last in the DOM. A visible target that is honest about where it ends beats a
 * larger one that lies.
 */
export function IconButton({ label, active, className, ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-[7px] transition-colors pointer-coarse:size-10",
        "text-ink-2 hover:bg-(--veil-08) hover:text-ink",
        active && "bg-(--veil-10) text-ink",
        "disabled:pointer-events-none disabled:opacity-35",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Icon, or a short word, in a pill: the vocabulary for a named action.
 * Shortcuts are named in `label`, which is also the tooltip; a caller that
 * wants a chip on screen composes one into `icon`.
 */
export function ActionPill({
  icon,
  label,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-[8px] px-1.5 transition-colors",
        // A finger's worth of height on touch; the bar is 48 and can afford it.
        "pointer-coarse:h-10 pointer-coarse:px-2.5",
        "text-ink-2 hover:bg-(--veil-06) hover:text-ink",
        className,
      )}
      {...props}
    >
      {icon}
    </button>
  );
}

/**
 * The app's named verb, in four voices and no more. One filled button says
 * what a card is for, bordered ones are everything else it offers, a link is
 * a verb that reads as a sentence, and `danger` is reserved for a press that
 * destroys something — `AGENTS.md`'s rule about `text-danger`, spelled once.
 *
 * `href` renders an anchor, for a verb that is really a page: middle-click
 * and "open in new tab" have to work, and a `button` that navigates breaks
 * both.
 */
export function Button({
  variant = "secondary",
  icon,
  href,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "link" | "danger";
  icon?: ReactNode;
  href?: string;
}) {
  const classes = cn(
    "flex h-8 w-fit items-center justify-center gap-1.5 rounded-[8px] text-[13px] transition-colors",
    "pointer-coarse:h-10",
    "disabled:pointer-events-none disabled:opacity-35",
    variant === "primary" && "bg-ink px-3 font-medium text-void hover:opacity-90",
    variant === "secondary" &&
      "border border-hairline bg-surface-2 px-2.5 text-ink hover:bg-(--veil-10)",
    variant === "link" && "px-0 text-ink-2 underline underline-offset-[3px] hover:text-ink",
    variant === "danger" && "px-2.5 text-danger hover:bg-(--veil-08)",
    className,
  );
  if (href) {
    return (
      <a href={href} target="_blank" rel="noopener" className={classes}>
        {icon}
        {children}
      </a>
    );
  }
  return (
    <button type="button" className={classes} {...props}>
      {icon}
      {children}
    </button>
  );
}

/**
 * Segmented control. `value` is the id of the active segment; an option's
 * `title` is its tooltip, where a shortcut is named.
 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (next: T) => void;
  options: { id: T; label: string; title?: string }[];
}) {
  return (
    <div className="flex items-center gap-0.5 rounded-[9px] bg-(--veil-05) p-0.5">
      {options.map((option) => {
        const on = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={on}
            title={option.title}
            onClick={() => onChange(option.id)}
            className={cn(
              "label flex h-6 items-center gap-1.5 rounded-[7px] px-2 transition-colors",
              // Taller on touch, never wider: the segments are adjacent, so
              // width bought here is width taken from the segment beside it.
              "pointer-coarse:h-9",
              on ? "bg-ink text-void" : "text-ink-2 hover:text-ink",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors",
        // The track cannot grow — the knob is placed at hardcoded offsets
        // inside it — so on touch the *hit area* grows instead: an invisible
        // 44px box centred on the switch, which is the one control here with
        // no immediate neighbour to steal from.
        "pointer-coarse:before:absolute pointer-coarse:before:top-1/2 pointer-coarse:before:left-1/2 pointer-coarse:before:size-11 pointer-coarse:before:-translate-x-1/2 pointer-coarse:before:-translate-y-1/2 pointer-coarse:before:content-['']",
        checked ? "bg-accent" : "bg-surface-2",
      )}
    >
      <span
        className={cn(
          "absolute top-[3px] size-4 rounded-full transition-[left]",
          checked ? "left-[19px] bg-void" : "left-[3px] bg-ink",
        )}
      />
    </button>
  );
}

/**
 * A `Switch` that says what it switches. The editor's rows carry their label
 * in the grid's left column, but settings that sit two or three to a row need
 * to name themselves — and a small one, because these annotate a control
 * that already has a `FieldRow` label above them.
 *
 * `name` overrides the accessible name where two rows use the same word:
 * "Daylight" appears twice in the settings card, once per place, and the
 * printed label leans on the row it sits in to say which. A screen reader
 * has no row to lean on.
 */
export function Toggle({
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
      <span className={cn("label", checked ? "text-ink-2" : "text-ink-3")}>{label}</span>
    </span>
  );
}

/**
 * One tile of the dial's picker: a place on the stage, drawn as that place.
 * A dropdown reading "Top left … Bottom right" makes you translate a word
 * back into a corner; this is the corner, and it prints what is standing on
 * it. Buttons rather than radios, because nine cells answering to the arrow
 * keys would also swallow the arrows the shell steps days with.
 */
export function DialTile({
  filled,
  open,
  className,
  children,
  ...props
}: ComponentPropsWithRef<"button"> & {
  /** Something is placed here, so the tile reads as taken rather than free. */
  filled?: boolean;
  /** Its menu is up. */
  open?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn(
        // 60 square on a mouse, 68 on a finger: the tile holds an icon over a
        // short word, and nine of them at an 8px gap stay inside one settings
        // row rather than becoming a diagram of their own.
        "group flex size-[64px] flex-col items-center justify-center gap-0.5 rounded-[8px] px-1 transition-colors pointer-coarse:size-[68px]",
        filled ? "bg-(--veil-10) text-ink" : "bg-(--veil-05) text-ink-3 hover:bg-(--veil-08)",
        open && "ring-1 ring-(--ring-40)",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/**
 * A native `<select>` under a styled face. Hand-rolled listboxes lose
 * type-ahead, mobile wheels and screen-reader semantics; this keeps all three
 * and still renders as a value plus the app's chevron button.
 */
export function Select<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: T;
  onChange: (next: T) => void;
  options: { value: T; label: string }[];
  label: string;
  className?: string;
}) {
  return (
    <div className={cn("group relative flex min-w-0 items-center gap-2", className)}>
      <span className="truncate">{options.find((o) => o.value === value)?.label ?? value}</span>
      <span
        aria-hidden
        className="grid size-[19px] shrink-0 place-items-center rounded-full bg-surface-2 text-ink-2 transition-colors group-hover:text-ink"
      >
        <ChevronsUpDown size={11} strokeWidth={2.5} />
      </span>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * Open the native date picker.
 *
 * A styled date row is a face with a transparent `input[type=date]` stretched
 * over it, and clicking the *field* of a date input opens nothing in Chrome or
 * Safari — only its calendar indicator does, which is the one part the input is
 * hiding. So the row's own click has to ask for the picker directly.
 *
 * Wrapped, because `showPicker` throws without a user gesture and does not
 * exist in every browser that renders the field. Either way the field stays
 * typeable and the arrow keys still step the date.
 */
export function openDatePicker(input: HTMLInputElement) {
  try {
    input.showPicker();
  } catch {
    /* no picker; the field itself still edits */
  }
}

/**
 * A date, as a value you can click. `children` is the printed face — a caller
 * with something better to say than the raw value (a relative day, an age)
 * passes it, and the invisible input covers whatever that turns out to be.
 */
export function DateField({
  value,
  onChange,
  label,
  min,
  max,
  className,
  children,
}: {
  /** `YYYY-MM-DD`, always — the native field speaks nothing else. */
  value: string;
  onChange: (next: string) => void;
  label: string;
  min?: string;
  max?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <span
      className={cn(
        "relative flex h-8 min-w-0 items-center gap-2 rounded-[8px] bg-surface-2 px-2.5 text-[13px] text-ink",
        className,
      )}
    >
      {children ?? <span className="truncate tabular-nums">{value || "—"}</span>}
      <input
        type="date"
        aria-label={label}
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => openDatePicker(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          openDatePicker(e.currentTarget);
        }}
        className="absolute inset-0 cursor-pointer opacity-0"
      />
    </span>
  );
}

/**
 * A small integer with a unit after it. While focused the field shows what
 * is being typed, verbatim, through a draft string: a controlled number
 * input snaps "" back to the committed value on every keystroke, which made
 * the digit under the cursor undeletable — clearing "0" re-typed it, and
 * writing 90 took "090" plus a deletion. Parseable digits commit as they
 * are typed; emptiness and half-typed numbers are allowed to stand until
 * blur, which rounds, clamps and re-syncs the field.
 */
export function NumberField({
  value,
  onChange,
  label,
  suffix,
  min,
  max,
  className,
}: {
  value: number;
  onChange: (next: number) => void;
  label: string;
  suffix?: string;
  min: number;
  max: number;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <span
      className={cn(
        "flex h-8 items-center gap-1.5 rounded-[8px] bg-surface-2 px-2.5 text-[13px] text-ink",
        className,
      )}
    >
      <input
        type="number"
        inputMode="numeric"
        aria-label={label}
        value={draft ?? value}
        min={min}
        max={max}
        onFocus={() => setDraft(String(value))}
        onChange={(e) => {
          setDraft(e.target.value);
          const next = Number(e.target.value);
          if (e.target.value !== "" && Number.isFinite(next)) onChange(next);
        }}
        onBlur={(e) => {
          setDraft(null);
          onChange(Math.min(max, Math.max(min, Math.round(Number(e.target.value)))));
        }}
        className="w-[3.5ch] [appearance:textfield] tabular-nums [&::-webkit-inner-spin-button]:appearance-none"
      />
      {suffix && <span className="label text-ink-2">{suffix}</span>}
    </span>
  );
}

/**
 * One line of typed text inside a row.
 *
 * It exists because the cloud section asks for three of them — an address, a
 * sign-in code, a passphrase — and a settings panel with four differently
 * spelled bare `<input>`s in it is the drift this file exists to stop. The
 * shape is the one the feed row already had, so nothing about the panel
 * changed when that row became the fourth caller.
 *
 * `onEnter` rather than a form: these fields sit inside a `role="dialog"`
 * whose own Escape and ⌘-combos are live, so the key is handled here and the
 * event stopped, exactly as `TimeField` handles its own Enter.
 *
 * `type` is a closed set on purpose. `password` is what a passphrase field
 * is — a browser that offers to remember it is offering the one thing that
 * makes a per-device passphrase bearable — and `email`/`tel` are what put the
 * right keyboard under a thumb.
 */
export function TextField({
  value,
  defaultValue,
  onChange,
  label,
  placeholder,
  type = "text",
  inputMode,
  autoComplete,
  maxLength,
  onEnter,
  className,
}: (
  | { value: string; defaultValue?: never; onChange: (next: string) => void }
  | { value?: never; defaultValue: string; onChange?: never }
) & {
  label: string;
  placeholder?: string;
  type?: "text" | "email" | "url" | "password";
  inputMode?: "text" | "email" | "url" | "numeric";
  autoComplete?: string;
  maxLength?: number;
  onEnter?: () => void;
  className?: string;
}) {
  return (
    <input
      type={type}
      value={value}
      defaultValue={defaultValue}
      aria-label={label}
      placeholder={placeholder}
      inputMode={inputMode}
      autoComplete={autoComplete}
      maxLength={maxLength}
      spellCheck={false}
      onChange={onChange ? (e) => onChange(e.target.value) : undefined}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || !onEnter) return;
        e.preventDefault();
        e.stopPropagation();
        onEnter();
      }}
      className={cn(
        // 32 on a mouse and 40 on a finger, the `IconButton` bargain: the
        // field grows rather than gaining a hit area, because it sits beside a
        // button at a 8px gap and an overlapping box would take that button's
        // taps.
        "h-8 min-w-0 rounded-[8px] bg-surface-2 px-2 text-[13px] text-ink placeholder:text-ink-3 pointer-coarse:h-10",
        className,
      )}
    />
  );
}

/**
 * A twelve- or twenty-four-hour clock field. Free text while focused,
 * normalised on blur or Enter; ↑/↓ nudge by five minutes so keyboard-only
 * editing is not a retype.
 *
 * `input[type="time"]` is banned in this app for the reason every other
 * typed field here is hand-rolled: it renders in the browser's own locale,
 * which disagrees with `Clock` the moment a Safari user has picked 24-hour
 * time at the OS level and circal is showing 12. The editor's start/end pair
 * was the only caller until the settings panel's waking-hours row became a
 * second, which is what earns it a place beside the other eleven controls.
 */
export function TimeField({
  value,
  clock,
  onCommit,
  label,
  disabled,
}: {
  value: Date;
  clock: Clock;
  onCommit: (minutes: number) => void;
  label: string;
  disabled?: boolean;
}) {
  // `null` means "not being typed in" — the field then simply renders the
  // draft. That keeps the two in sync without an effect that copies props
  // into state on every re-render.
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? formatTime(value, clock);

  function commit(raw: string) {
    const minutes = parseClock(raw);
    if (minutes !== null) onCommit(minutes);
    setTyped(null);
  }

  function nudge(delta: number) {
    const base = parseClock(text) ?? minutesOfDay(value);
    onCommit((Math.round(base) + delta + 1440) % 1440);
    setTyped(null);
  }

  return (
    <input
      aria-label={label}
      disabled={disabled}
      value={text}
      spellCheck={false}
      onFocus={(e) => {
        setTyped(formatTime(value, clock));
        e.currentTarget.select();
      }}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          e.stopPropagation();
          commit(text);
          e.currentTarget.blur();
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          nudge(e.key === "ArrowUp" ? 5 : -5);
        }
      }}
      className={cn(
        "rounded-[6px] px-1 py-0.5 text-ink tabular-nums transition-colors hover:bg-(--veil-06) focus:bg-(--veil-08)",
        clock === "24h" ? "w-[56px]" : "w-[76px]",
      )}
    />
  );
}

/**
 * One swatch. A plain `<button>` for the presets, and for "custom" a hidden
 * `<input type="color">` filling the same circle — the OS picker is better
 * than anything hand-rolled and it is already keyboard- and screen-reader-
 * addressable.
 */
function Swatch({
  color,
  selected,
  label,
  onSelect,
  children,
}: {
  color: string;
  selected: boolean;
  label: string;
  onSelect?: () => void;
  children?: ReactNode;
}) {
  return (
    <span
      // 26 on a mouse and 38 on a finger, and neither is chosen: the ring is on
      // the dot with a 2px offset, so `dot + 2 × (offset + width)` is exactly
      // the cell — 18 + 8 and 30 + 8. On the wrapper instead it drew 4px
      // *outside* the cell, which put the selected swatch's left edge 4px
      // clear of every other row's content in the same column, and 26 is the
      // rhythm the mark row's own cells and 26px fields already sit on.
      className="relative grid size-[26px] place-items-center rounded-full pointer-coarse:size-[38px]"
    >
      <button
        type="button"
        aria-label={label}
        aria-pressed={selected}
        title={label}
        onClick={onSelect}
        className={cn(
          "size-[18px] rounded-full transition-shadow pointer-coarse:size-[30px]",
          selected && "ring-2 ring-ink/70 ring-offset-2 ring-offset-[var(--surface)]",
        )}
        style={{ background: color }}
      />
      {children}
    </span>
  );
}

/**
 * The ten presets, the calendar's own colour, and an any-colour picker.
 *
 * `fallback` is the inheritance case and it is optional, because only an event
 * inherits: `""` means "follow the calendar" and the extra swatch stands for
 * it. A calendar's own colour has nothing above it to fall back to, so that
 * swatch is simply absent there rather than present and meaningless — which is
 * why the two not-a-colour swatches share one column and one divider instead
 * of taking a cell each in the grid: the column is eleven or twelve cells
 * wide by turns and the block of ten beside it never changes shape.
 */
export function ColorPicker({
  value,
  fallback,
  onChange,
}: {
  value: string;
  fallback?: string;
  onChange: (color: string) => void;
}) {
  const custom = value !== "" && !PALETTE.includes(value as (typeof PALETTE)[number]);
  return (
    // `py-[7.5px]`, and the half pixel is the point. Two rows of 26 with an
    // 8px gap is 60, and a `FieldRow` of two 38px steps has 75px of content
    // (the `border-b` lives inside the 76), so 2 × 7.5 is what is left. At
    // `py-2` the row came out 77 and its rule sat one pixel below the rule of
    // the column beside it — near enough to read as a fault rather than as a
    // taller row. Change the cell size or the gap and this number moves with
    // them: it is `(2 × 38 − 1 − block) / 2`.
    <div className="flex w-full flex-wrap items-stretch gap-2 py-[7.5px]">
      {/* The two swatches that are not a colour, in a column of their own
          beside the ten that are — and a column rather than a row because it
          is then exactly as tall as the block next to it, which is what makes
          the whole control a rectangle. Wrapped rather than laid out, so on a
          finger — where 38px cells leave no room for a column beside a
          five-wide block — `w-full` drops them onto their own line and the
          divider goes with them: the line break is the separation the divider
          was drawing. At 26 the cell puts this divider on the same x as the
          mark row's, which is the whole of "the column is aligned". */}
      <div className="flex flex-col justify-center gap-2 pointer-coarse:w-full pointer-coarse:flex-row pointer-coarse:justify-start">
        {fallback !== undefined && (
          <Swatch
            color={fallback}
            selected={value === ""}
            label="Use the calendar's colour"
            onSelect={() => onChange("")}
          />
        )}
        <Swatch
          color={custom ? value : "conic-gradient(#ff9fb4,#ffdf8c,#8bf0b8,#8ecbff,#c79bff,#ff9fb4)"}
          selected={custom}
          label="Custom colour"
        >
          <input
            type="color"
            aria-label="Custom colour"
            value={custom ? value : (fallback ?? PALETTE[0])}
            onChange={(e) => onChange(e.target.value)}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </Swatch>
      </div>
      {/* A divider, so "inherit the calendar" and "any colour at all" read as
          a different kind of choice from the ten literal colours. */}
      <span aria-hidden className="w-px self-stretch bg-(--veil-15) pointer-coarse:hidden" />
      {/* Five and five, and the five is not arbitrary: `PALETTE` is one walk
          round the hue wheel (aqua 174° through to mint 150°), so ten in two
          rows of five is that walk read the way text is read, with the wheel
          closing where the second row ends and the first begins. An explicit
          grid rather than a wrap, because a wrap divides eleven or twelve cells
          by whatever the column happens to be and lands on six and five.

          `flex-1` with centred cells, so the block ends where the value column
          does. Left tight it stopped 39px short of the mark grid directly under
          it — two blocks in one column with two different right edges, which is
          the ragged edge you actually see rather than the one you can measure.
          The tracks then carry a little more air than the 8px row gap; a pixel
          and a half between circles is invisible where a 39px step is not. */}
      <div className="grid flex-1 grid-cols-5 place-items-center gap-2">
        {PALETTE.map((preset) => (
          <Swatch
            key={preset}
            color={preset}
            selected={value === preset}
            label={preset}
            onSelect={() => onChange(preset)}
          />
        ))}
      </div>
    </div>
  );
}
