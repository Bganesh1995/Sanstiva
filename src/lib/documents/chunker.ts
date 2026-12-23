import { estimateTokensHeuristic } from "@/lib/tokens/tokenizer";

export interface ExtractedDocumentSection {
  pageNumber: number | null;
  sectionTitle: string | null;
  text: string;
}

export interface DocumentChunkDraft {
  chunkIndex: number;
  pageNumber: number | null;
  sectionTitle: string | null;
  content: string;
  charCount: number;
  tokenEstimate: number;
}

export class DocumentChunkLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentChunkLimitError";
  }
}

const TARGET_CHUNK_CHARS = 900;
const CHUNK_OVERLAP_CHARS = 120;
const HARD_MAX_CHUNK_CHARS = 1200;

function normalizeWhitespace(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitLongParagraph(text: string): string[] {
  const parts: string[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    let end = Math.min(text.length, cursor + TARGET_CHUNK_CHARS);
    if (end < text.length) {
      const slice = text.slice(cursor, Math.min(text.length, cursor + HARD_MAX_CHUNK_CHARS));
      const sentenceCut = Math.max(
        slice.lastIndexOf(". "),
        slice.lastIndexOf("! "),
        slice.lastIndexOf("? "),
        slice.lastIndexOf("\n")
      );
      if (sentenceCut >= Math.floor(TARGET_CHUNK_CHARS * 0.55)) {
        end = cursor + sentenceCut + 1;
      } else {
        const spaceCut = slice.lastIndexOf(" ", TARGET_CHUNK_CHARS);
        if (spaceCut >= Math.floor(TARGET_CHUNK_CHARS * 0.5)) {
          end = cursor + spaceCut;
        }
      }
    }

    const chunkText = text.slice(cursor, end).trim();
    if (chunkText) {
      parts.push(chunkText);
    }

    if (end >= text.length) {
      break;
    }

    const nextCursor = Math.max(cursor + 1, end - CHUNK_OVERLAP_CHARS);
    cursor = nextCursor;
  }

  return parts;
}

function chunkSectionText(text: string): string[] {
  const normalized = normalizeWhitespace(text);
  if (!normalized) return [];
  if (normalized.length <= HARD_MAX_CHUNK_CHARS) {
    return [normalized];
  }

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let buffer = "";

  for (const para of paragraphs) {
    if (para.length > HARD_MAX_CHUNK_CHARS) {
      if (buffer) {
        chunks.push(buffer);
        buffer = "";
      }
      chunks.push(...splitLongParagraph(para));
      continue;
    }

    const candidate = buffer ? `${buffer}\n\n${para}` : para;
    if (candidate.length <= TARGET_CHUNK_CHARS) {
      buffer = candidate;
    } else {
      if (buffer) {
        chunks.push(buffer);
      }
      const overlap =
        buffer.length > CHUNK_OVERLAP_CHARS
          ? buffer.slice(-CHUNK_OVERLAP_CHARS).trim()
          : "";
      if (overlap && overlap.length + para.length + 2 <= HARD_MAX_CHUNK_CHARS) {
        buffer = `${overlap}\n\n${para}`;
      } else {
        buffer = para;
      }
    }
  }

  if (buffer) {
    chunks.push(buffer);
  }

  return chunks;
}

export function chunkExtractedSections(
  sections: ExtractedDocumentSection[],
  maxChunks: number
): DocumentChunkDraft[] {
  const drafts: DocumentChunkDraft[] = [];
  let chunkIndex = 0;

  for (const section of sections) {
    const pieces = chunkSectionText(section.text);
    for (const content of pieces) {
      if (drafts.length >= maxChunks) {
        throw new DocumentChunkLimitError(
          `Document produced more than the worker safety limit of ${maxChunks} chunks.`
        );
      }

      const tokenEstimate = estimateTokensHeuristic(content);
      drafts.push({
        chunkIndex,
        pageNumber: section.pageNumber,
        sectionTitle: section.sectionTitle,
        content,
        charCount: content.length,
        tokenEstimate,
      });
      chunkIndex += 1;
    }
  }

  return drafts;
}
