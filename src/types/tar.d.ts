declare module "tar" {
  export interface TarReadEntry {
    path: string;
    type: string;
    size?: number;
  }
  export function t(opts: {
    file: string;
    onentry?: (entry: TarReadEntry) => void;
  }): Promise<void>;
  export function x(opts: {
    file: string;
    cwd?: string;
    preserveOwner?: boolean;
    preservePaths?: boolean;
    unlink?: boolean;
    filter?: (entryPath: string) => boolean;
  }): Promise<void>;
  export function c(
    opts: { gzip?: boolean; cwd?: string; file: string },
    files: string[]
  ): Promise<void>;
}
