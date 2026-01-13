export type TimingEntry = {
  name: string;
  time_ms: number;
};

export class Timings {
  private entries: TimingEntry[] = [];

  async time<T>(name: string, task: () => Promise<T> | T): Promise<T> {
    const start = nowMs();
    try {
      return await task();
    } finally {
      const elapsed = nowMs() - start;
      this.entries.push({ name, time_ms: roundMs(elapsed) });
    }
  }

  add(name: string, timeMs: number): void {
    this.entries.push({ name, time_ms: roundMs(timeMs) });
  }

  toJSON(): TimingEntry[] {
    return [...this.entries];
  }

  isEmpty(): boolean {
    return this.entries.length === 0;
  }
}

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}
