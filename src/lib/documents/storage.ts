import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { DocumentFileType } from "./types";

export class DocumentValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "DocumentValidationError";
    this.statusCode = statusCode;
  }
}

export interface ValidatedUploadFile {
  safeFilename: string;
  fileType: DocumentFileType;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  buffer: Buffer;
}

const EXPECTED_MIME_BY_TYPE: Record<DocumentFileType, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain; charset=utf-8",
};

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName.replace(/\\/g, "/")).trim();
  if (!base || base === "." || base === "..") {
    return "document.txt";
  }

  const ext = path.extname(base).toLowerCase();
  const stem = base
    .slice(0, ext ? -ext.length : undefined)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

  return `${stem || "document"}${ext}`;
}

export function resolveSafeDocumentPath(
  storageRoot: string,
  relPath: string
): string {
  if (!relPath || relPath.includes("\0") || path.isAbsolute(relPath)) {
    throw new DocumentValidationError("Unsafe document storage path.", 400);
  }

  const normalizedRoot = path.resolve(storageRoot);
  const resolved = path.resolve(normalizedRoot, relPath);

  if (
    resolved !== normalizedRoot &&
    !resolved.startsWith(normalizedRoot + path.sep)
  ) {
    throw new DocumentValidationError(
      "Document storage path escapes configured root directory.",
      400
    );
  }

  return resolved;
}

function validatePdfSignature(buffer: Buffer): void {
  const headerSlice = buffer.subarray(0, Math.min(1024, buffer.byteLength));
  if (!headerSlice.includes(Buffer.from("%PDF-", "ascii"))) {
    throw new DocumentValidationError(
      "Uploaded .pdf file is missing a valid %PDF- binary header.",
      400
    );
  }
}

function validateDocxSignature(buffer: Buffer): void {
  if (
    buffer.byteLength < 30 ||
    buffer[0] !== 0x50 ||
    buffer[1] !== 0x4b ||
    buffer[2] !== 0x03 ||
    buffer[3] !== 0x04
  ) {
    throw new DocumentValidationError(
      "Uploaded .docx file does not match a valid ZIP/OOXML container signature.",
      400
    );
  }

  const hasContentTypes = buffer.includes(
    Buffer.from("[Content_Types].xml", "utf-8")
  );
  const hasWordDir = buffer.includes(Buffer.from("word/", "utf-8"));
  if (!hasContentTypes || !hasWordDir) {
    throw new DocumentValidationError(
      "Uploaded .docx archive does not appear to contain a Word document structure.",
      400
    );
  }
}

function validatePlainTextBuffer(buffer: Buffer): void {
  if (buffer.includes(0x00)) {
    throw new DocumentValidationError(
      "Uploaded .txt file contains binary null bytes and was rejected.",
      400
    );
  }

  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    if (!decoded.trim()) {
      throw new DocumentValidationError(
        "Uploaded .txt file is empty or contains only whitespace.",
        400
      );
    }
  } catch (err) {
    if (err instanceof DocumentValidationError) throw err;
    throw new DocumentValidationError(
      "Uploaded .txt file must be valid UTF-8 plain text.",
      400
    );
  }
}

export function validateUploadedFile(input: {
  filename: string;
  buffer: Buffer;
  maxBytes: number;
}): ValidatedUploadFile {
  const { filename, buffer, maxBytes } = input;

  if (!filename || filename.includes("\0")) {
    throw new DocumentValidationError("Invalid filename supplied.", 400);
  }

  if (buffer.byteLength === 0) {
    throw new DocumentValidationError("Uploaded file is empty (0 bytes).", 400);
  }

  if (buffer.byteLength > maxBytes) {
    const maxMb = (maxBytes / (1024 * 1024)).toFixed(1);
    throw new DocumentValidationError(
      `File size (${buffer.byteLength} bytes) exceeds the configured limit of ${maxMb} MiB.`,
      413
    );
  }

  const safeFilename = sanitizeFilename(filename);
  const ext = path.extname(safeFilename).toLowerCase();

  let fileType: DocumentFileType;
  if (ext === ".pdf") {
    validatePdfSignature(buffer);
    fileType = "pdf";
  } else if (ext === ".docx") {
    validateDocxSignature(buffer);
    fileType = "docx";
  } else if (ext === ".txt") {
    validatePlainTextBuffer(buffer);
    fileType = "txt";
  } else {
    throw new DocumentValidationError(
      `Unsupported file extension "${ext || "none"}". Supported types: .pdf, .docx, .txt.`,
      400
    );
  }

  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");

  return {
    safeFilename,
    fileType,
    mimeType: EXPECTED_MIME_BY_TYPE[fileType],
    sizeBytes: buffer.byteLength,
    sha256,
    buffer,
  };
}

export async function writeDocumentOriginal(input: {
  storageRoot: string;
  documentId: string;
  version: number;
  safeFilename: string;
  buffer: Buffer;
}): Promise<{ storageRelPath: string; absolutePath: string }> {
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(input.documentId)) {
    throw new DocumentValidationError("Invalid document identifier.", 400);
  }

  const relPath = path.posix.join(
    input.documentId,
    `v${input.version}`,
    input.safeFilename
  );
  const absPath = resolveSafeDocumentPath(input.storageRoot, relPath);
  await fs.promises.mkdir(path.dirname(absPath), { recursive: true });
  await fs.promises.writeFile(absPath, input.buffer);

  return { storageRelPath: relPath, absolutePath: absPath };
}

export async function readDocumentOriginal(
  storageRoot: string,
  storageRelPath: string
): Promise<Buffer> {
  const absPath = resolveSafeDocumentPath(storageRoot, storageRelPath);
  return fs.promises.readFile(absPath);
}

export async function deleteDocumentStorageDirectory(
  storageRoot: string,
  documentId: string
): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(documentId)) {
    throw new DocumentValidationError("Invalid document identifier.", 400);
  }
  const absDir = resolveSafeDocumentPath(storageRoot, documentId);
  await fs.promises.rm(absDir, { recursive: true, force: true });
}
