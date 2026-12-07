// What avenx-core provides to action bodies and template expressions at run
// time, beyond the ES2023 library the JavaScript service loads. The server adds
// `declare var name: any;` for any other allowed global or bare helper of the
// project's avenx-core (see ambient.js). Not the DOM, not Node: what avenx-core
// refuses (`window`, `fetch`, `setTimeout`, …) is deliberately not declared.
// `props` is declared in each component's generated file.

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
