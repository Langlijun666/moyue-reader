type Synthesize = (text: string, speed: number) => Promise<string>;

export class NeuralChunks {
  private paths = new Map<string, Promise<string>>();
  private pending = Promise.resolve();

  constructor(private readonly synthesize: Synthesize) {}

  reset() {
    this.paths = new Map();
  }

  get(index: number, text: string, speed: number): Promise<string> {
    const paths = this.paths;
    const key = `${index}:${speed}`;
    const existing = paths.get(key);
    if (existing) return existing;

    const next = this.pending.then(() => {
      if (paths !== this.paths) throw new Error("朗读片段已失效");
      return this.synthesize(text, speed);
    });
    this.pending = next.then(() => undefined, () => undefined);
    paths.set(key, next);
    // The native WAV cache is also bounded. Recreate older audio on demand.
    if (paths.size > 8) {
      const oldest = paths.keys().next().value;
      if (oldest !== undefined) paths.delete(oldest);
    }
    void next.catch(() => {
      if (paths.get(key) === next) paths.delete(key);
    });
    return next;
  }
}
