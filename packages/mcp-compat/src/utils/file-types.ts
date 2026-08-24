/** Minimal text-file types for stripped mcp-compat (CHE-162). */

export interface ReadOptions {
  offset?: number;
  length?: number;
}

export interface FileResult {
  content: string;
  mimeType?: string;
  metadata?: Record<string, unknown>;
}

export interface MultiFileResult {
  path: string;
  content?: string;
  error?: string;
}
