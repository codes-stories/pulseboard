export interface TestEnvironment {
  id: string;
  label: string;
  baseUrl: string;
  tone: "green" | "amber" | "blue" | "gray";
}

export const DEFAULT_ENVIRONMENTS: TestEnvironment[] = [
  { id: "local", label: "Local", baseUrl: "http://localhost:8080", tone: "green" },
  { id: "local-3000", label: "Local Web", baseUrl: "http://localhost:3000", tone: "green" },
  { id: "staging", label: "Staging IP", baseUrl: "http://127.0.0.1:8081", tone: "amber" },
  { id: "public", label: "Public Demo", baseUrl: "https://jsonplaceholder.typicode.com", tone: "blue" },
];

// Replace origin of current URL with the chosen environment base while keeping path/query.
export function applyEnvironmentToURL(currentURL: string, baseUrl: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  if (!cleanBase) return currentURL;
  try {
    const cur = new URL(currentURL);
    const nextBase = new URL(cleanBase);
    nextBase.pathname = (cur.pathname === "/" ? nextBase.pathname : `${nextBase.pathname.replace(/\/+$/, "")}${cur.pathname}`);
    nextBase.search = cur.search;
    return nextBase.toString();
  } catch {
    return `${cleanBase}/${currentURL.replace(/^https?:\/\/[^/]+/i, "").replace(/^\/+/, "")}`.replace(/\/$/, "");
  }
}
