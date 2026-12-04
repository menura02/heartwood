export interface ChatLine { id: string; sender: string; body?: string; timestamp?: number }

// Shows each event once, and once more when an unreadable event becomes readable.
export class ChatFeed {
  private readonly seen = new Map<string, boolean>();
  private readonly limit: number;

  constructor(limit = 512) { this.limit = limit; }

  update(lines: ChatLine[]): ChatLine[] {
    return lines.filter(line => {
      const readable = line.body !== undefined;
      const previous = this.seen.get(line.id);
      if (previous === true || previous === readable) return false;
      this.seen.set(line.id, readable);
      if (this.seen.size > this.limit) this.seen.delete(this.seen.keys().next().value!);
      return true;
    });
  }

  clear(): void { this.seen.clear(); }
}
