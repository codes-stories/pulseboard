import type { HTTPMethod } from "@/lib/types";

export interface KVRow {
  id: string;
  enabled: boolean;
  key: string;
  value: string;
}

export type AuthType = "none" | "bearer" | "basic" | "apikey";

export interface AuthState {
  type: AuthType;
  bearerToken: string;
  basicUsername: string;
  basicPassword: string;
  apiKeyName: string;
  apiKeyValue: string;
  apiKeyIn: "header" | "query";
}

export type BodyType = "none" | "json" | "text" | "xml" | "html" | "form" | "graphql" | "binary";

export interface BinaryBody {
  dataBase64: string;
  fileName: string;
  size: number;
}

export interface BodyState {
  type: BodyType;
  text: string;
  binary?: BinaryBody;
}

export interface RequestState {
  method: HTTPMethod;
  url: string;
  pathParams: KVRow[];
  query: KVRow[];
  headers: KVRow[];
  auth: AuthState;
  cookies: KVRow[];
  body: BodyState;
}

export interface HistoryEntry {
  id: string;
  timestamp: number;
  method: HTTPMethod;
  url: string;
  status?: number;
  duration_ms?: number;
  size?: number;
  request: RequestState;
}