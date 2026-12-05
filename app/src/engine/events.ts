import type { EngineEvent } from "./types";

type Listener = (event: EngineEvent) => void;
type StatusListener = (connected: boolean) => void;

/** WebSocket event stream with automatic reconnect. */
export class EventStream {
  private socket: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private statusListeners = new Set<StatusListener>();
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(private readonly url: string) {}

  start(): void {
    this.closed = false;
    this.open();
  }

  stop(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.socket?.close();
    this.socket = null;
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private open(): void {
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.onopen = () => {
      this.retry = 0;
      this.statusListeners.forEach((l) => l(true));
    };
    socket.onmessage = (message) => {
      try {
        const event = JSON.parse(String(message.data)) as EngineEvent;
        this.listeners.forEach((l) => l(event));
      } catch {
        // ignore malformed messages
      }
    };
    socket.onclose = () => {
      this.statusListeners.forEach((l) => l(false));
      if (this.closed) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      this.timer = setTimeout(() => this.open(), delay);
    };
  }
}
