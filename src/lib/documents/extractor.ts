import path from "path";
import { pathToFileURL } from "url";
import mammoth from "mammoth";
import type { ExtractedDocumentSection } from "./chunker";
import type { DocumentFileType } from "./types";

export type ExtractionOutcome =
  | {
      status: "extracted";
      pageCount: number | null;
      sectionCount: number;
      sections: ExtractedDocumentSection[];
    }
  | {
      status: "ocr_unavailable";
      pageCount: number;
      reason: string;
    }
  | {
      status: "failed";
      reason: string;
    };

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    });
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+/g, " ")
    .trim();
}

function countAlphaNumChars(text: string): number {
  return text.replace(/[^a-zA-Z0-9]/g, "").length;
}

async function extractPdf(buffer: Buffer): Promise<ExtractionOutcome> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const workerFile = path.resolve(
    process.cwd(),
    "node_modules",
    "pdfjs-dist",
    "legacy",
    "build",
    "pdf.worker.mjs"
  );
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerFile).href;

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  });

  const pdf = await loadingTask.promise;
  try {
    const pageCount = pdf.numPages;
    if (pageCount <= 0) {
      return {
        status: "failed",
        reason: "PDF document contains zero pages.",
      };
    }

    const sections: ExtractedDocumentSection[] = [];
    let totalMeaningfulChars = 0;

    for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
      const page = await pdf.getPage(pageNo);
      const textContent = await page.getTextContent();
      let pageBuf = "";

      for (const item of textContent.items) {
        if ("str" in item && typeof item.str === "string") {
          pageBuf += item.str;
          pageBuf += item.hasEOL ? "\n" : " ";
        }
      }

      const cleaned = pageBuf
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/ {2,}/g, " ")
        .trim();

      totalMeaningfulChars += countAlphaNumChars(cleaned);
      if (cleaned.length > 0) {
        sections.push({
          pageNumber: pageNo,
          sectionTitle: `Page ${pageNo}`,
          text: cleaned,
        });
      }
    }

    if (totalMeaningfulChars < 20) {
      return {
        status: "ocr_unavailable",
        pageCount,
        reason: `Scanned or image-only PDF detected (${pageCount} page(s), fewer than 20 selectable characters). No local OCR pipeline is configured, so text extraction is unavailable.`,
      };
    }

    return {
      status: "extracted",
      pageCount,
      sectionCount: sections.length,
      sections,
    };
  } finally {
    await pdf.destroy().catch(() => undefined);
  }
}

async function extractDocx(buffer: Buffer): Promise<ExtractionOutcome> {
  const htmlResult = await mammoth.convertToHtml({ buffer });
  const html = htmlResult.value || "";

  const sections: ExtractedDocumentSection[] = [];
  let currentHeading = "Overview";
  let currentParagraphs: string[] = [];

  const blockRegex = /<(h[1-6]|p|li|tr)[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(html)) !== null) {
    const tag = match[1].toLowerCase();
    const text = stripTags(match[2]);
    if (!text) continue;

    if (tag.startsWith("h")) {
      if (currentParagraphs.length > 0) {
        sections.push({
          pageNumber: null,
          sectionTitle: currentHeading,
          text: currentParagraphs.join("\n\n"),
        });
        currentParagraphs = [];
      }
      currentHeading = text.slice(0, 140);
    } else {
      currentParagraphs.push(tag === "li" ? `- ${text}` : text);
    }
  }

  if (currentParagraphs.length > 0) {
    sections.push({
      pageNumber: null,
      sectionTitle: currentHeading,
      text: currentParagraphs.join("\n\n"),
    });
  }

  const extractedTotal = sections.reduce(
    (sum, s) => sum + countAlphaNumChars(s.text),
    0
  );

  if (extractedTotal < 10) {
    const rawFallback = await mammoth.extractRawText({ buffer });
    const rawText = (rawFallback.value || "").trim();
    if (countAlphaNumChars(rawText) < 10) {
      return {
        status: "failed",
        reason:
          "DOCX file contains insufficient extractable text (possibly image-only or empty).",
      };
    }

    return {
      status: "extracted",
      pageCount: null,
      sectionCount: 1,
      sections: [
        {
          pageNumber: null,
          sectionTitle: "Document Body",
          text: rawText,
        },
      ],
    };
  }

  return {
    status: "extracted",
    pageCount: null,
    sectionCount: sections.length,
    sections,
  };
}

function extractTxt(buffer: Buffer): ExtractionOutcome {
  const raw = new TextDecoder("utf-8", { fatal: true })
    .decode(buffer)
    .replace(/\r\n/g, "\n")
    .trim();

  if (countAlphaNumChars(raw) < 3) {
    return {
      status: "failed",
      reason: "Plain text document contains no meaningful searchable content.",
    };
  }

  const lines = raw.split("\n");
  const sections: ExtractedDocumentSection[] = [];
  let currentTitle = "Full Text";
  let currentLines: string[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch && headingMatch[1].trim().length > 0) {
      if (currentLines.join("\n").trim().length > 0) {
        sections.push({
          pageNumber: null,
          sectionTitle: currentTitle,
          text: currentLines.join("\n").trim(),
        });
        currentLines = [];
      }
      currentTitle = headingMatch[1].trim().slice(0, 140);
      continue;
    }
    currentLines.push(line);
  }

  if (currentLines.join("\n").trim().length > 0) {
    sections.push({
      pageNumber: null,
      sectionTitle: currentTitle,
      text: currentLines.join("\n").trim(),
    });
  }

  return {
    status: "extracted",
    pageCount: null,
    sectionCount: sections.length,
    sections,
  };
}

export async function extractDocumentContent(input: {
  buffer: Buffer;
  fileType: DocumentFileType;
}): Promise<ExtractionOutcome> {
  try {
    if (input.fileType === "pdf") {
      return await extractPdf(input.buffer);
    }
    if (input.fileType === "docx") {
      return await extractDocx(input.buffer);
    }
    return extractTxt(input.buffer);
  } catch (err) {
    return {
      status: "failed",
      reason: `Document extraction failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
