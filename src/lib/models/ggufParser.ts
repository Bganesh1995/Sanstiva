import fs from "fs";
import type { GgufMetadataResult, TokenizerMetadata } from "./types";

const GGUF_MAGIC = "GGUF";

const enum GgufValueType {
  UINT8 = 0,
  INT8 = 1,
  UINT16 = 2,
  INT16 = 3,
  UINT32 = 4,
  INT32 = 5,
  FLOAT32 = 6,
  BOOL = 7,
  STRING = 8,
  ARRAY = 9,
  UINT64 = 10,
  INT64 = 11,
  FLOAT64 = 12,
}

// Standard GGML file_type mapping from llama.cpp specification
const GGUF_FILE_TYPE_MAP: Record<number, string> = {
  0: "F32",
  1: "F16",
  2: "Q4_0",
  3: "Q4_1",
  7: "Q8_0",
  8: "Q5_0",
  9: "Q5_1",
  10: "Q2_K",
  11: "Q3_K_S",
  12: "Q3_K_M",
  13: "Q3_K_L",
  14: "Q4_K_S",
  15: "Q4_K_M",
  16: "Q5_K_S",
  17: "Q5_K_M",
  18: "Q6_K",
  19: "IQ2_XXS",
  20: "IQ2_XS",
  21: "Q2_K_S",
  22: "IQ3_XS",
  23: "IQ3_XXS",
  24: "IQ1_S",
  25: "IQ4_NL",
  26: "IQ3_S",
  27: "IQ3_M",
  28: "IQ2_S",
  29: "IQ2_M",
  30: "IQ4_XS",
  31: "IQ1_M",
  32: "BF16",
  36: "TQ1_0",
  37: "TQ2_0",
};

const SKIPPED_LARGE_ARRAYS = new Set([
  "tokenizer.ggml.tokens",
  "tokenizer.ggml.scores",
  "tokenizer.ggml.token_type",
  "tokenizer.ggml.merges",
]);

class GgufBufferedReader {
  private fd: number;
  private fileSize: number;
  private offset = 0;
  private buf = Buffer.allocUnsafe(256 * 1024);
  private bufStart = 0;
  private bufEnd = 0;

  constructor(filePath: string) {
    this.fd = fs.openSync(filePath, "r");
    this.fileSize = fs.fstatSync(this.fd).size;
  }

  close(): void {
    try {
      fs.closeSync(this.fd);
    } catch {
      // Ignore close error
    }
  }

  private ensureBytes(count: number): void {
    if (this.offset + count > this.fileSize) {
      throw new Error(
        `Unexpected EOF while reading GGUF header (need ${count} bytes at offset ${this.offset}, size=${this.fileSize}).`
      );
    }

    if (this.offset >= this.bufStart && this.offset + count <= this.bufEnd) {
      return;
    }

    if (count > this.buf.length) {
      this.buf = Buffer.allocUnsafe(Math.max(count, 256 * 1024));
    }

    const toRead = Math.min(this.buf.length, this.fileSize - this.offset);
    const bytesRead = fs.readSync(this.fd, this.buf, 0, toRead, this.offset);
    if (bytesRead < count) {
      throw new Error(`Short read in GGUF header at offset ${this.offset}.`);
    }
    this.bufStart = this.offset;
    this.bufEnd = this.offset + bytesRead;
  }

  private pos(): number {
    return this.offset - this.bufStart;
  }

  readUInt8(): number {
    this.ensureBytes(1);
    const val = this.buf.readUInt8(this.pos());
    this.offset += 1;
    return val;
  }

  readInt8(): number {
    this.ensureBytes(1);
    const val = this.buf.readInt8(this.pos());
    this.offset += 1;
    return val;
  }

  readUInt16LE(): number {
    this.ensureBytes(2);
    const val = this.buf.readUInt16LE(this.pos());
    this.offset += 2;
    return val;
  }

  readInt16LE(): number {
    this.ensureBytes(2);
    const val = this.buf.readInt16LE(this.pos());
    this.offset += 2;
    return val;
  }

  readUInt32LE(): number {
    this.ensureBytes(4);
    const val = this.buf.readUInt32LE(this.pos());
    this.offset += 4;
    return val;
  }

  readInt32LE(): number {
    this.ensureBytes(4);
    const val = this.buf.readInt32LE(this.pos());
    this.offset += 4;
    return val;
  }

  readFloat32LE(): number {
    this.ensureBytes(4);
    const val = this.buf.readFloatLE(this.pos());
    this.offset += 4;
    return val;
  }

  readFloat64LE(): number {
    this.ensureBytes(8);
    const val = this.buf.readDoubleLE(this.pos());
    this.offset += 8;
    return val;
  }

  readUInt64AsSafeNumber(): number {
    this.ensureBytes(8);
    const val = this.buf.readBigUInt64LE(this.pos());
    this.offset += 8;
    if (val > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(`GGUF uint64 overflow: ${val.toString()}`);
    }
    return Number(val);
  }

  readInt64AsSafeNumber(): number {
    this.ensureBytes(8);
    const val = this.buf.readBigInt64LE(this.pos());
    this.offset += 8;
    if (
      val > BigInt(Number.MAX_SAFE_INTEGER) ||
      val < BigInt(Number.MIN_SAFE_INTEGER)
    ) {
      throw new Error(`GGUF int64 overflow: ${val.toString()}`);
    }
    return Number(val);
  }

  skipBytes(count: number): void {
    if (count < 0 || this.offset + count > this.fileSize) {
      throw new Error(`Invalid skip count ${count} at offset ${this.offset}.`);
    }
    this.offset += count;
  }

  readAscii(length: number): string {
    this.ensureBytes(length);
    const val = this.buf.toString("ascii", this.pos(), this.pos() + length);
    this.offset += length;
    return val;
  }

  readString(maxLength = 8 * 1024 * 1024): string {
    const len = this.readUInt64AsSafeNumber();
    if (len > maxLength) {
      throw new Error(`GGUF string exceeds maximum expected length (${len}).`);
    }
    if (len === 0) return "";
    if (len <= this.buf.length) {
      this.ensureBytes(len);
      const val = this.buf.toString("utf8", this.pos(), this.pos() + len);
      this.offset += len;
      return val;
    }
    const largeBuf = Buffer.allocUnsafe(len);
    const bytesRead = fs.readSync(this.fd, largeBuf, 0, len, this.offset);
    if (bytesRead < len) {
      throw new Error(`Short read while reading GGUF string of length ${len}.`);
    }
    this.offset += len;
    return largeBuf.toString("utf8");
  }

  skipString(maxLength = 16 * 1024 * 1024): void {
    const len = this.readUInt64AsSafeNumber();
    if (len > maxLength) {
      throw new Error(`GGUF skipped string exceeds maximum expected length (${len}).`);
    }
    this.skipBytes(len);
  }
}

const FIXED_VALUE_SIZES: Partial<Record<GgufValueType, number>> = {
  [GgufValueType.UINT8]: 1,
  [GgufValueType.INT8]: 1,
  [GgufValueType.BOOL]: 1,
  [GgufValueType.UINT16]: 2,
  [GgufValueType.INT16]: 2,
  [GgufValueType.UINT32]: 4,
  [GgufValueType.INT32]: 4,
  [GgufValueType.FLOAT32]: 4,
  [GgufValueType.UINT64]: 8,
  [GgufValueType.INT64]: 8,
  [GgufValueType.FLOAT64]: 8,
};

function skipGgufValue(reader: GgufBufferedReader, valueType: number, depth = 0): void {
  if (depth > 8) {
    throw new Error("GGUF nested array depth exceeded.");
  }

  const fixedSize = FIXED_VALUE_SIZES[valueType as GgufValueType];
  if (fixedSize !== undefined) {
    reader.skipBytes(fixedSize);
    return;
  }

  if (valueType === GgufValueType.STRING) {
    reader.skipString();
    return;
  }

  if (valueType === GgufValueType.ARRAY) {
    const elemType = reader.readUInt32LE();
    const len = reader.readUInt64AsSafeNumber();
    const elemFixed = FIXED_VALUE_SIZES[elemType as GgufValueType];
    if (elemFixed !== undefined) {
      reader.skipBytes(elemFixed * len);
      return;
    }
    for (let i = 0; i < len; i++) {
      skipGgufValue(reader, elemType, depth + 1);
    }
    return;
  }

  throw new Error(`Unsupported GGUF metadata value type: ${valueType}`);
}

function readGgufScalarValue(reader: GgufBufferedReader, valueType: number): unknown {
  switch (valueType) {
    case GgufValueType.UINT8:
      return reader.readUInt8();
    case GgufValueType.INT8:
      return reader.readInt8();
    case GgufValueType.UINT16:
      return reader.readUInt16LE();
    case GgufValueType.INT16:
      return reader.readInt16LE();
    case GgufValueType.UINT32:
      return reader.readUInt32LE();
    case GgufValueType.INT32:
      return reader.readInt32LE();
    case GgufValueType.FLOAT32:
      return reader.readFloat32LE();
    case GgufValueType.BOOL:
      return reader.readUInt8() !== 0;
    case GgufValueType.STRING:
      return reader.readString();
    case GgufValueType.UINT64:
      return reader.readUInt64AsSafeNumber();
    case GgufValueType.INT64:
      return reader.readInt64AsSafeNumber();
    case GgufValueType.FLOAT64:
      return reader.readFloat64LE();
    default:
      skipGgufValue(reader, valueType);
      return undefined;
  }
}

function emptyInvalidResult(error: string): GgufMetadataResult {
  return {
    valid: false,
    validationError: error,
    ggufVersion: null,
    tensorCount: null,
    kvCount: null,
    ggufName: null,
    provenance: "unknown",
    licenseRef: "unknown",
    architecture: "unknown",
    quantization: "unknown",
    trainingContextLength: null,
    tokenizerInfo: {
      model: "unknown",
      pre: "unknown",
      vocabSize: null,
      bosTokenId: null,
      eosTokenId: null,
      chatTemplatePresent: false,
    },
  };
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function inspectGgufFile(filePath: string): GgufMetadataResult {
  if (!fs.existsSync(filePath)) {
    return emptyInvalidResult(`Model file does not exist: ${filePath}`);
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 24) {
    return emptyInvalidResult(`Invalid GGUF file size (${stat.size} bytes).`);
  }

  const reader = new GgufBufferedReader(filePath);
  try {
    const magic = reader.readAscii(4);
    if (magic !== GGUF_MAGIC) {
      return emptyInvalidResult(`Invalid GGUF magic header "${magic}". Expected "GGUF".`);
    }

    const ggufVersion = reader.readUInt32LE();
    if (ggufVersion < 2 || ggufVersion > 3) {
      return emptyInvalidResult(
        `Unsupported GGUF version ${ggufVersion}. Supported versions are 2 and 3.`
      );
    }

    const tensorCount = reader.readUInt64AsSafeNumber();
    const kvCount = reader.readUInt64AsSafeNumber();

    if (kvCount > 50_000) {
      return emptyInvalidResult(`Unreasonable GGUF KV entry count: ${kvCount}.`);
    }

    const kv = new Map<string, unknown>();
    let vocabSize: number | null = null;

    for (let i = 0; i < kvCount; i++) {
      const key = reader.readString(4096);
      const valueType = reader.readUInt32LE();

      if (valueType === GgufValueType.ARRAY) {
        const elemType = reader.readUInt32LE();
        const arrayLen = reader.readUInt64AsSafeNumber();

        if (key === "tokenizer.ggml.tokens") {
          vocabSize = arrayLen;
        }

        if (SKIPPED_LARGE_ARRAYS.has(key) || arrayLen > 64) {
          const elemFixed = FIXED_VALUE_SIZES[elemType as GgufValueType];
          if (elemFixed !== undefined) {
            reader.skipBytes(elemFixed * arrayLen);
          } else {
            for (let j = 0; j < arrayLen; j++) {
              skipGgufValue(reader, elemType, 1);
            }
          }
        } else {
          const values: unknown[] = [];
          for (let j = 0; j < arrayLen; j++) {
            values.push(readGgufScalarValue(reader, elemType));
          }
          kv.set(key, values);
        }
      } else if (key === "tokenizer.chat_template") {
        // Record presence cleanly without duplicating full template string
        const tmpl = readGgufScalarValue(reader, valueType);
        kv.set(key, typeof tmpl === "string" && tmpl.trim().length > 0);
      } else {
        kv.set(key, readGgufScalarValue(reader, valueType));
      }
    }

    const architecture = asNonEmptyString(kv.get("general.architecture")) ?? "unknown";
    const ggufName = asNonEmptyString(kv.get("general.name"));

    const provenanceParts = [
      asNonEmptyString(kv.get("general.organization")),
      asNonEmptyString(kv.get("general.author")),
      asNonEmptyString(kv.get("general.repo_url")) ??
        asNonEmptyString(kv.get("general.url")) ??
        asNonEmptyString(kv.get("general.source.url")),
    ].filter((v): v is string => v !== null);

    const uniqueProvenance = Array.from(new Set(provenanceParts));
    const provenance =
      uniqueProvenance.length > 0 ? uniqueProvenance.join(" • ") : "unknown";

    const licenseRef =
      asNonEmptyString(kv.get("general.license")) ??
      asNonEmptyString(kv.get("general.license.name")) ??
      asNonEmptyString(kv.get("general.license.link")) ??
      "unknown";

    const fileType = asNumber(kv.get("general.file_type"));
    const quantization =
      fileType !== null
        ? GGUF_FILE_TYPE_MAP[fileType] ?? `file_type_${fileType}`
        : "unknown";

    const trainingContextLength =
      architecture !== "unknown"
        ? asNumber(kv.get(`${architecture}.context_length`))
        : null;

    const tokenizerInfo: TokenizerMetadata = {
      model: asNonEmptyString(kv.get("tokenizer.ggml.model")) ?? "unknown",
      pre: asNonEmptyString(kv.get("tokenizer.ggml.pre")) ?? "unknown",
      vocabSize,
      bosTokenId: asNumber(kv.get("tokenizer.ggml.bos_token_id")),
      eosTokenId: asNumber(kv.get("tokenizer.ggml.eos_token_id")),
      chatTemplatePresent: kv.get("tokenizer.chat_template") === true,
    };

    return {
      valid: true,
      validationError: null,
      ggufVersion,
      tensorCount,
      kvCount,
      ggufName,
      provenance,
      licenseRef,
      architecture,
      quantization,
      trainingContextLength,
      tokenizerInfo,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return emptyInvalidResult(`GGUF header parse error: ${message}`);
  } finally {
    reader.close();
  }
}
