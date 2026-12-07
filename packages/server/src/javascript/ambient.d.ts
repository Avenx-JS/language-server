// What avenx-core provides to action bodies and template expressions at run
// time, beyond the ES2023 library the JavaScript service loads. The server adds
// `declare var name: any;` for any other allowed global or bare helper of the
// project's avenx-core (see ambient.js). `props` is declared in each
// component's generated file.
//
// No DOM and no Node library. Action bodies reach the page's globals, so the
// browser APIs they use most are declared below, briefly; template
// expressions may not name them, and completion filters them out there
// (globals.js).

declare var console: {
  log(...data: any[]): void;
  info(...data: any[]): void;
  warn(...data: any[]): void;
  error(...data: any[]): void;
  debug(...data: any[]): void;
  table(data: any, properties?: string[]): void;
  group(...label: any[]): void;
  groupEnd(): void;
  time(label?: string): void;
  timeEnd(label?: string): void;
};

/** Dispatches a component event to the parent: `@name` on the component's tag receives it. */
declare function $emit(event: string, detail?: unknown): void;

/** The elements marked with `data-ax-ref`, by name. */
declare var $refs: Record<string, any>;

// Browser APIs, for action and resource bodies.

/** The answer to a `fetch`. */
interface Response {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly url: string;
  readonly headers: { get(name: string): string | null; has(name: string): boolean };
  json(): Promise<any>;
  text(): Promise<string>;
  blob(): Promise<any>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Requests a resource over the network. */
declare function fetch(
  input: string | { url: string },
  init?: { method?: string; headers?: Record<string, string>; body?: any; signal?: any; [option: string]: any },
): Promise<Response>;
/** Runs `handler` once after `timeout` milliseconds. */
declare function setTimeout(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): number;
/** Runs `handler` every `timeout` milliseconds. */
declare function setInterval(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): number;
declare function clearTimeout(id: number | undefined): void;
declare function clearInterval(id: number | undefined): void;
/** Runs `callback` before the next repaint. */
declare function requestAnimationFrame(callback: (time: number) => void): number;
declare function cancelAnimationFrame(handle: number): void;
declare function queueMicrotask(callback: () => void): void;
/** A deep copy of `value`. */
declare function structuredClone<T>(value: T): T;
declare function alert(message?: any): void;
declare function confirm(message?: string): boolean;
declare function prompt(message?: string, defaultValue?: string): string | null;
declare var window: any;
declare var document: any;
declare var localStorage: {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
  readonly length: number;
};
declare var sessionStorage: typeof localStorage;
declare var location: any;
declare var navigator: any;
declare var history: any;
declare var XMLHttpRequest: any;
declare var WebSocket: any;
