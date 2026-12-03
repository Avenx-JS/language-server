// Generates the Avenx projects the benchmarks and the fuzz test run against.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Kebab-case file name to the PascalCase tag the compiler registers.
 * @param {string} name
 * @returns {string}
 */
export const pascal = (name) =>
  name
    .split('-')
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('');

/**
 * A component in the style of the avenx-js fixtures: state, a computed value,
 * actions, a loop, a condition, a child component and style blocks.
 * @param {number} index
 * @param {string | null} child Kebab-case name of a component it renders.
 * @returns {{ js: string, css: string }}
 */
export function component(index, child) {
  const tag = child ? `\n    <${pascal(child)} label="{{ title }}" count="{{ count }}" />` : '';
  const js = `<state title="Item ${index}" count="0" open="false" items="[]" />

<computed name="total" value="count * 2 + items.length" />

<action name="increment">
  this.state.count++;
</action>

<action name="toggle">
  this.state.open = !this.state.open;
</action>

<action name="onMount">
  this.state.items = [{ id: 1, name: 'a' }, { id: 2, name: 'b' }];
</action>

<section @css card>
  <h2 @css title>{{ title }} ({{ total }})</h2>
  <button @css button @click="increment()">+</button>
  <button @click="toggle()">{{ open ? 'Close' : 'Open' }}</button>
  <@if (open)>
    <ul>
      <@for item in items>
        <li data-ax-key="item.id">{{ item.name }} {{ index }}</li>
      </@for>
    </ul>
  <@else>
    <p>Closed</p>
  </@if>${tag}
</section>
`;
  const css = `<@css>
  card { padding: 8px; }
  title { font-weight: bold; }
  button { margin: 4px; }
</@css>
`;
  return { js, css };
}

/**
 * A component of about `lines` lines: many state keys, actions and template
 * blocks, so that completion and checks have something to chew on.
 * @param {number} lines
 * @returns {string}
 */
export function largeComponent(lines = 300) {
  const keys = 40;
  const state = Array.from({ length: keys }, (_, i) => `  field${i}="${i}"`).join('\n');
  const parts = [`<state\n${state}\n  rows="[]"\n/>\n`];
  for (let i = 0; i < 10; i++) {
    parts.push(`<computed name="sum${i}" value="field${i} + field${i + 1}" />`);
  }
  for (let i = 0; i < 10; i++) {
    parts.push(
      `\n<action name="update${i}">\n  this.state.field${i} = this.state.field${i} + 1;\n  this.state.rows = [];\n</action>`,
    );
  }
  parts.push('\n<div @css root>');
  let block = 0;
  while (parts.join('\n').split('\n').length < lines - 2) {
    const i = block % keys;
    parts.push(
      `  <section @css panel>`,
      `    <h3>{{ field${i} }} / {{ sum${block % 10} }}</h3>`,
      `    <button @click="update${block % 10}()">Update</button>`,
      `    <@if (field${i} > 3)>`,
      `      <@for row in rows>`,
      `        <p>{{ row }} {{ index }} {{ field${(i + 1) % keys} }}</p>`,
      `      </@for>`,
      `    </@if>`,
      `  </section>`,
    );
    block++;
  }
  parts.push('</div>\n');
  return parts.join('\n');
}

/**
 * Writes an Avenx project into a new temporary folder.
 * @param {object} [options]
 * @param {number} [options.components] How many components (each with a stylesheet).
 * @param {number} [options.largeLines] Lines of `src/components/large/large.component.js`.
 * @returns {{ root: string, large: string, page: string, componentPath: (i: number) => string, dispose: () => void }}
 */
export function createProject({ components = 200, largeLines = 300 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'avenx-bench-'));
  const write = (relative, text) => {
    const path = join(root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  write('avenx.config.json', JSON.stringify({ srcDir: 'src', distDir: 'dist' }, null, 2));
  write('package.json', JSON.stringify({ name: 'avenx-bench', private: true, type: 'module' }, null, 2));
  write('src/main.app.js', "import { AvenxApp } from 'avenx-core';\n\nnew AvenxApp().mount('#app');\n");

  const name = (i) => `item-${i}`;
  const componentPath = (i) => join(root, 'src', 'components', name(i), `${name(i)}.component.js`);
  for (let i = 0; i < components; i++) {
    // Every tenth component renders the next one, so the registry has edges.
    const { js, css } = component(i, i % 10 === 0 && i + 1 < components ? name(i + 1) : null);
    write(`src/components/${name(i)}/${name(i)}.component.js`, js);
    write(`src/components/${name(i)}/${name(i)}.component.css`, css);
  }
  const large = write('src/components/large/large.component.js', largeComponent(largeLines));
  write(
    'src/components/large/large.component.css',
    '<@css>\n  root { display: grid; }\n  panel { padding: 4px; }\n</@css>\n',
  );
  const uses = Array.from({ length: Math.min(components, 5) }, (_, i) => `  <${pascal(name(i))} />`).join('\n');
  const page = write(
    'src/pages/home/home.page.js',
    `<state ready="true" />\n\n<main>\n${uses}\n  <Large />\n</main>\n`,
  );

  return { root, large, page, componentPath, dispose: () => rmSync(root, { recursive: true, force: true }) };
}
