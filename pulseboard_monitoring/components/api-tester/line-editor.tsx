"use client";

import { useMemo, useRef } from "react";

interface LineEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  minRows?: number;
}

export function LineEditor({ value, onChange, placeholder, minRows = 8 }: Readonly<LineEditorProps>) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  const lineCount = useMemo(() => Math.max(1, value.split("\n").length), [value]);
  const gutterLines = useMemo(() => Array.from({ length: Math.max(lineCount, minRows) }, (_, index) => index + 1), [lineCount, minRows]);

  function syncScroll() {
    if (inputRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = inputRef.current.scrollTop;
    }
  }

  return (
    <div className="flex h-full min-h-[220px] w-full flex-1 overflow-hidden rounded-lg border border-[color:var(--border)] bg-[#0f1117] font-mono text-xs leading-6">
      <div
        ref={gutterRef}
        aria-hidden="true"
        className="w-11 shrink-0 select-none overflow-hidden border-r border-white/10 bg-[#161920] py-3 pr-2 text-right text-white/40"
      >
        {gutterLines.map((line) => (
          <div key={line} className="h-6 leading-6">{line}</div>
        ))}
      </div>
      <textarea
        ref={inputRef}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onScroll={syncScroll}
        className="h-full min-h-[220px] min-w-0 flex-1 resize-none overflow-auto bg-transparent px-3 py-3 font-mono text-xs leading-6 text-gray-100 outline-none placeholder:text-gray-500"
      />
    </div>
  );
}
