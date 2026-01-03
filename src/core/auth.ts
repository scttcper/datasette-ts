export type Actor = {
  id: string;
  name?: string;
};

export type PermissionAction =
  | "view-instance"
  | "view-database"
  | "view-table"
  | "view-row"
  | "execute-sql";

export type Resource =
  | { type: "instance" }
  | { type: "database"; database: string }
  | { type: "table"; database: string; table: string };

export class AuthManager {
  private tokens = new Map<string, Actor>();
  private rootEnabled: boolean;
  private rootToken: string | null = null;

  constructor(options?: { rootEnabled?: boolean }) {
    this.rootEnabled = options?.rootEnabled ?? false;
  }

  enableRoot(): string {
    this.rootEnabled = true;
    if (!this.rootToken) {
      this.rootToken = generateToken();
      this.tokens.set(this.rootToken, { id: "root" });
    }
    return this.rootToken;
  }

  actorFromRequest(request: Request): Actor | null {
    const cookie = request.headers.get("cookie") ?? "";
    const token = parseCookie(cookie, "ds_actor");
    if (!token) {
      return null;
    }
    return this.tokens.get(token) ?? null;
  }

  issueToken(actor: Actor): string {
    const token = generateToken();
    this.tokens.set(token, actor);
    return token;
  }

  validateToken(token: string): Actor | null {
    return this.tokens.get(token) ?? null;
  }

  isRootActor(actor: Actor | null): boolean {
    return this.rootEnabled && actor?.id === "root";
  }

  allowed(action: PermissionAction, _resource: Resource, actor: Actor | null): boolean {
    if (this.isRootActor(actor)) {
      return true;
    }
    return DEFAULT_ALLOW_ACTIONS.has(action);
  }
}

const DEFAULT_ALLOW_ACTIONS = new Set<PermissionAction>([
  "view-instance",
  "view-database",
  "view-table",
  "view-row",
  "execute-sql",
]);

export const DEFAULT_ACTIONS: PermissionAction[] = Array.from(
  DEFAULT_ALLOW_ACTIONS,
);

function parseCookie(cookie: string, key: string): string | null {
  const parts = cookie.split(";").map((part) => part.trim());
  for (const part of parts) {
    const [name, ...rest] = part.split("=");
    if (name === key) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return null;
}

function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}
