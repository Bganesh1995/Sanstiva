"use client";

import React, { useEffect, useRef } from "react";

interface AutoResizeTextareaProps
  extends Omit<
    React.TextareaHTMLAttributes<HTMLTextAreaElement>,
    "value" | "onChange"
  > {
  value: string;
  onChangeValue: (next: string) => void;
  onSubmitPrompt?: () => void;
  onUnsupportedPaste?: (reason: string) => void;
  maxHeightPx?: number;
}

const TEXT_PASTE_FILE_EXT =
  /\.(txt|md|markdown|json|csv|tsv|log|ts|tsx|js|jsx|mjs|cjs|py|sql|yaml|yml|xml|html|css|sh|ps1|env|ini|toml)$/i;

/**
 * Gemini-style multi-line prompt composer that preserves pasted text,
 * indentation, and newlines verbatim, auto-expands up to maxHeightPx,
 * submits on Enter, and inserts a newline on Shift+Enter.
 */
export const AutoResizeTextarea: React.FC<AutoResizeTextareaProps> = ({
  value,
  onChangeValue,
  onSubmitPrompt,
  onUnsupportedPaste,
  maxHeightPx = 220,
  className = "",
  onKeyDown,
  onPaste,
  rows = 1,
  ...rest
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(el.scrollHeight, maxHeightPx);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > maxHeightPx ? "auto" : "hidden";
  }, [value, maxHeightPx]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;

    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.nativeEvent.isComposing
    ) {
      e.preventDefault();
      onSubmitPrompt?.();
    }
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    onPaste?.(e);
    if (e.defaultPrevented) return;

    // Preserve any text/plain clipboard content verbatim (newlines, tabs, indentation).
    const plainText = e.clipboardData?.getData("text/plain");
    if (plainText && plainText.length > 0) {
      return;
    }

    const files = e.clipboardData?.files;
    if (!files || files.length === 0) return;

    const firstFile = files[0];
    if (
      firstFile.type.startsWith("text/") ||
      TEXT_PASTE_FILE_EXT.test(firstFile.name)
    ) {
      e.preventDefault();
      const fileText = await firstFile.text();
      const el = textareaRef.current;
      const start = el?.selectionStart ?? value.length;
      const end = el?.selectionEnd ?? value.length;
      const updated = value.slice(0, start) + fileText + value.slice(end);
      onChangeValue(updated);
      return;
    }

    if (firstFile.type.startsWith("image/")) {
      e.preventDefault();
      onUnsupportedPaste?.(
        "Direct image paste isn't enabled in chat yet — paste text/code here or upload PDF/Word/text files in Knowledge Base."
      );
    }
  };

  return (
    <textarea
      ref={textareaRef}
      rows={rows}
      value={value}
      onChange={(e) => onChangeValue(e.target.value)}
      onKeyDown={handleKeyDown}
      onPaste={(e) => {
        void handlePaste(e);
      }}
      className={`resize-none leading-6 ${className}`}
      {...rest}
    />
  );
};
