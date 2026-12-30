"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
  icon?: ReactNode;
  dotClass?: string;
}

export function Dropdown<T extends string>({
  value,
  options,
  onChange,
  prefix,
  compact = false,
  align = "left",
  title,
}: Readonly<{
  value: T;
  options: DropdownOption<T>[];
  onChange: (value: T) => void;
  prefix?: string;
  compact?: boolean;
  align?: "left" | "right";
  title?: string;
}>) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        title={title}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((v) => !v)}
        className={`flex h-9 items-center gap-1.5 rounded-lg border border-[color:var(--border)] bg-[color:var(--card)] font-medium text-[color:var(--text)] transition hover:border-amber-500/70 ${
          compact ? "px-2.5 text-xs" : "px-2.5 text-xs"
        }`}
      >
        {selected?.dotClass ? <span className={`h-2 w-2 shrink-0 rounded-full ${selected.dotClass}`} /> : null}
        {selected?.icon}
        {prefix ? <span className="hidden text-[color:var(--faint)] xl:inline">{prefix}</span> : null}
        <span className="max-w-[130px] truncate font-semibold">{selected?.label ?? value}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[color:var(--faint)] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open ? (
        <div
          role="listbox"
          className={`absolute top-full z-50 mt-1.5 w-64 rounded-xl border border-[color:var(--border)] bg-[color:var(--card)] p-1.5 shadow-2xl ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                  active ? "bg-amber-500/12 text-[color:var(--text)]" : "text-[color:var(--text)] hover:bg-[color:var(--card-soft)]"
                }`}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
              >
                {opt.dotClass ? <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${opt.dotClass}`} /> : opt.icon ? <span className="shrink-0">{opt.icon}</span> : null}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold">{opt.label}</span>
                  {opt.hint ? <span className="block truncate font-mono text-[10px] text-[color:var(--muted)]">{opt.hint}</span> : null}
                </span>
                {active ? <Check className="h-3.5 w-3.5 shrink-0 text-amber-500" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
