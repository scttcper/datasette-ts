declare module "bun:sqlite" {
  export class Database {
    constructor(
      filename: string,
      options?: {
        readonly?: boolean;
      },
    );
    query(sql: string): {
      all(params?: unknown[]): Record<string, unknown>[];
      columns?: { name: string }[];
    };
    close(): void;
  }
}

declare const Bun: {
  version: string;
  serve(options: {
    port: number;
    hostname?: string;
    fetch: (request: Request) => Response | Promise<Response>;
  }): void;
};
