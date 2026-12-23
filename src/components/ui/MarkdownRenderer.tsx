"use client";

import React, { useState } from "react";
import { Copy, Check, Code2, Terminal } from "lucide-react";

interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
}

interface Block {
  type: "code" | "markdown";
  lang?: string;
  code?: string;
  lines?: string[];
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  isStreaming = false,
}) => {
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const handleCopy = (codeText: string, index: number) => {
    navigator.clipboard.writeText(codeText);
    setCopiedIndex(index);
    setTimeout(() => setCopiedIndex(null), 2000);
  };

  if (!content) return null;

  // Normalize line endings
  const normalized = content.replace(/\r\n/g, "\n");

  // Parse into structured code blocks and markdown blocks
  const blocks: Block[] = [];
  const fenceRegex = /```([a-zA-Z0-9_\-#+.]*)\n?([\s\S]*?)(?:```|$)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      const textBefore = normalized.slice(lastIndex, match.index);
      if (textBefore.trim()) {
        blocks.push({
          type: "markdown",
          lines: textBefore.split("\n"),
        });
      }
    }

    const lang = match[1]?.trim() || "code";
    const code = match[2] || "";
    blocks.push({
      type: "code",
      lang,
      code: code.replace(/\n$/, ""), // remove trailing newline
    });

    lastIndex = fenceRegex.lastIndex;
    if (match[0].length === 0) break;
  }

  if (lastIndex < normalized.length) {
    const remaining = normalized.slice(lastIndex);
    if (remaining.trim()) {
      blocks.push({
        type: "markdown",
        lines: remaining.split("\n"),
      });
    }
  }

  return (
    <div className="flex flex-col gap-3 text-sm leading-relaxed text-slate-200">
      {blocks.map((block, bIdx) => {
        if (block.type === "code" && block.code !== undefined) {
          return (
            <div
              key={bIdx}
              className="my-3 rounded-xl overflow-hidden border border-slate-700/80 bg-[#060A14] shadow-xl"
            >
              {/* Code Header Bar */}
              <div className="flex items-center justify-between px-4 py-2 bg-[#0B1222] border-b border-slate-800/90 text-xs select-none">
                <div className="flex items-center gap-2 font-mono text-cyan-400 font-semibold text-[11px] uppercase tracking-wider">
                  {block.lang === "bash" || block.lang === "sh" || block.lang === "shell" ? (
                    <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                  ) : (
                    <Code2 className="w-3.5 h-3.5 text-cyan-400" />
                  )}
                  <span>{block.lang}</span>
                </div>

                <button
                  type="button"
                  onClick={() => handleCopy(block.code!, bIdx)}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800/70 hover:bg-slate-700 border border-slate-700/60 text-slate-300 hover:text-white transition-all text-[11px] font-medium shadow-sm"
                  title="Copy code to clipboard"
                >
                  {copiedIndex === bIdx ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span className="text-emerald-400 font-semibold">Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Code</span>
                    </>
                  )}
                </button>
              </div>

              {/* Code Body */}
              <div className="p-4 overflow-x-auto bg-[#070C18] text-xs md:text-[13px] font-mono leading-relaxed selection:bg-cyan-500/30">
                <pre className="text-slate-100">
                  <code>{block.code}</code>
                </pre>
              </div>
            </div>
          );
        }

        // Render Markdown Lines
        return (
          <div key={bIdx} className="flex flex-col gap-2">
            {block.lines?.map((line, lIdx) => {
              const trimmed = line.trim();
              if (!trimmed) return <div key={lIdx} className="h-1" />;

              // Headings
              if (trimmed.startsWith("#### ")) {
                return (
                  <h5 key={lIdx} className="text-xs font-bold text-cyan-400 mt-2 tracking-wide uppercase">
                    {renderInline(trimmed.slice(5))}
                  </h5>
                );
              }
              if (trimmed.startsWith("### ")) {
                return (
                  <h4
                    key={lIdx}
                    className="text-sm font-bold text-cyan-300 mt-3 mb-0.5 tracking-tight flex items-center gap-2"
                  >
                    <span className="w-1.5 h-3.5 rounded-full bg-cyan-400 shrink-0" />
                    <span>{renderInline(trimmed.slice(4))}</span>
                  </h4>
                );
              }
              if (trimmed.startsWith("## ")) {
                return (
                  <h3 key={lIdx} className="text-base font-extrabold text-white mt-3.5 mb-1 flex items-center gap-2">
                    <span className="w-2 h-4 rounded-full bg-blue-500 shrink-0" />
                    <span>{renderInline(trimmed.slice(3))}</span>
                  </h3>
                );
              }
              if (trimmed.startsWith("# ")) {
                return (
                  <h2 key={lIdx} className="text-lg font-black text-white mt-4 mb-1.5 border-b border-slate-800 pb-1">
                    {renderInline(trimmed.slice(2))}
                  </h2>
                );
              }

              // Divider
              if (trimmed === "---" || trimmed === "***" || trimmed === "___") {
                return <hr key={lIdx} className="border-t border-slate-800 my-2" />;
              }

              // Blockquotes
              if (trimmed.startsWith("> ")) {
                return (
                  <div
                    key={lIdx}
                    className="pl-3.5 py-1 border-l-2 border-cyan-400/80 bg-cyan-950/20 rounded-r-lg text-slate-300 italic text-xs my-1"
                  >
                    {renderInline(trimmed.slice(2))}
                  </div>
                );
              }

              // Bullet points (- or * or •)
              if (trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed.startsWith("• ")) {
                return (
                  <div key={lIdx} className="flex items-start gap-2.5 ml-1 my-0.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 mt-2 shrink-0 shadow-[0_0_6px_rgba(0,229,255,0.6)]" />
                    <div className="flex-1 leading-relaxed text-slate-200">
                      {renderInline(trimmed.slice(2))}
                    </div>
                  </div>
                );
              }

              // Numbered list items (e.g., "1. ")
              const numMatch = trimmed.match(/^(\d+)\.\s+(.*)/);
              if (numMatch) {
                return (
                  <div key={lIdx} className="flex items-start gap-2.5 ml-1 my-0.5">
                    <span className="inline-flex items-center justify-center w-4 h-4 rounded bg-cyan-950/60 border border-cyan-500/30 text-[10px] font-bold text-cyan-400 mt-0.5 shrink-0">
                      {numMatch[1]}
                    </span>
                    <div className="flex-1 leading-relaxed text-slate-200">
                      {renderInline(numMatch[2])}
                    </div>
                  </div>
                );
              }

              // Regular paragraph
              return (
                <p key={lIdx} className="leading-relaxed text-slate-300">
                  {renderInline(trimmed)}
                </p>
              );
            })}
          </div>
        );
      })}

      {isStreaming && (
        <span className="inline-block w-2 h-4 ml-1 bg-cyan-400 animate-pulse align-middle" />
      )}
    </div>
  );
};

// Inline parser for bold (**text**), inline code (`code`), and quotes ('string')
function renderInline(text: string): React.ReactNode {
  // Matches `code` OR **bold**
  const regex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  const segments = text.split(regex);

  return segments.map((seg, i) => {
    if (seg.startsWith("**") && seg.endsWith("**")) {
      return (
        <strong key={i} className="font-semibold text-white">
          {seg.slice(2, -2)}
        </strong>
      );
    }
    if (seg.startsWith("`") && seg.endsWith("`")) {
      return (
        <code
          key={i}
          className="px-1.5 py-0.5 rounded bg-[#101A30] text-cyan-300 font-mono text-[11px] border border-cyan-500/30 shadow-inner"
        >
          {seg.slice(1, -1)}
        </code>
      );
    }
    return seg;
  });
}
