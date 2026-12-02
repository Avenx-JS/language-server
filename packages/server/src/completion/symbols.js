/**
 * The symbols a component declares, read from its regions: what its
 * expressions and actions can name.
 */

/**
 * @typedef {object} ComponentSymbol
 * @property {string} name As the template and actions write it.
 * @property {'state' | 'computed' | 'action' | 'resource' | 'ref' | 'loop'} kind What declares it.
 * @property {string} [value] state: the initial value as written; computed: its
 *   expression; loop: the `@for` header.
 */

/**
 * @typedef {object} ComponentSymbols
 * @property {ComponentSymbol[]} state Keys of the first `<state>`; later ones are not read.
 * @property {ComponentSymbol[]} computed Names of the `<computed>` declarations.
 * @property {ComponentSymbol[]} actions Without lifecycle actions, which the runtime calls.
 * @property {ComponentSymbol[]} resources Names of the `<resource>` declarations.
 * @property {ComponentSymbol[]} refs `data-ax-ref` names of the template.
 */

/**
 * @param {import('../regions/model.js').RegionMap} map
 * @param {ReadonlyArray<string>} lifecycleHooks
 * @returns {ComponentSymbols}
 */
export function collectSymbols(map, lifecycleHooks) {
  const { text } = map;
  const value = (attribute) =>
    attribute.valueStart === -1 ? undefined : text.slice(attribute.valueStart, attribute.valueEnd);
  const named = (element) => element.attributes.find((attribute) => attribute.name === 'name');
  const hooks = new Set(lifecycleHooks);
  const symbols = { state: [], computed: [], actions: [], resources: [], refs: [] };
  const seen = new Set();
  const add = (list, symbol) => {
    const key = `${symbol.kind}:${symbol.name}`;
    if (symbol.name && !seen.has(key)) {
      seen.add(key);
      list.push(symbol);
    }
  };

  let stateRead = false;
  for (const region of map.regions) {
    const element = region.type === 'declaration' ? region.element : null;
    if (!element) {
      continue;
    }
    if (region.kind === 'state' && !stateRead) {
      stateRead = true;
      for (const attribute of element.attributes) {
        add(symbols.state, { name: attribute.name, kind: 'state', value: value(attribute) });
      }
    } else if (region.kind === 'computed') {
      const name = named(element);
      const expression = element.attributes.find((attribute) => attribute.name === 'value');
      if (name) {
        add(symbols.computed, { name: value(name), kind: 'computed', value: expression && value(expression) });
      }
    } else if (region.kind === 'action') {
      const name = named(element) && value(named(element));
      if (name && !hooks.has(name)) {
        add(symbols.actions, { name, kind: 'action' });
      }
    } else if (region.kind === 'resource') {
      const name = named(element);
      if (name) {
        add(symbols.resources, { name: value(name), kind: 'resource' });
      }
    }
  }

  for (const element of map.elements) {
    const ref = element.attributes.find((attribute) => attribute.name === 'data-ax-ref');
    if (ref && value(ref)) {
      add(symbols.refs, { name: value(ref).trim(), kind: 'ref' });
    }
  }
  return symbols;
}

/**
 * The loop variables in scope at `offset`: those of every `<@for>` whose
 * block contains it, innermost last. `index` is bound in every loop.
 * @param {import('../regions/model.js').RegionMap} map
 * @param {number} offset
 * @returns {ComponentSymbol[]}
 */
export function loopVariablesAt(map, offset) {
  const variables = [];
  for (const element of map.elements) {
    if (element.name !== '@for' || !(element.start < offset && offset < element.end)) {
      continue;
    }
    const header = map.text.slice(element.start, element.openEnd);
    for (const name of [...forVariables(header, element), 'index']) {
      variables.push({ name, kind: 'loop', value: header });
    }
  }
  // The innermost binding wins on a name clash.
  const byName = new Map(variables.map((variable) => [variable.name, variable]));
  return [...byName.values()];
}

/**
 * The names a `<@for>` header binds:
 * `<@for item in items>`, `<@for (item of items)>`, `<@for (item, i) in items>`,
 * `<@for [key, value] in map>`, `<@for { id, name } in rows>`, `<@for item="user" in="users">`.
 * @param {string} header The open tag.
 * @param {import('../regions/model.js').Element} element
 * @returns {string[]}
 */
export function forVariables(header, element) {
  const item = element.attributes.find((attribute) => attribute.name === 'item' && attribute.valueStart !== -1);
  if (item) {
    return [header.slice(item.valueStart - element.start, item.valueEnd - element.start).trim()].filter(isIdentifier);
  }
  const body = header.replace(/^<@for\b/, '').replace(/>$/, '');
  const match =
    /^\s*\(?\s*(\[[^\]]*\]|\{[^}]*\}|[A-Za-z_$][\w$]*)(?:\s*,\s*([A-Za-z_$][\w$]*))?\s*\)?\s+(?:in|of)\b/.exec(body);
  if (!match) {
    return [];
  }
  // `[a, b]` / `{ id, name: label, x = 1 }`: the bound name of each part.
  const destructured = /^[[{]/.test(match[1]);
  const parts = destructured ? match[1].slice(1, -1).split(',') : [match[1]];
  const names = parts.map((part) => part.split(':').pop().split('=')[0].trim());
  return [...names, match[2]].filter(isIdentifier);
}

/**
 * @param {unknown} name
 * @returns {boolean}
 */
const isIdentifier = (name) => typeof name === 'string' && /^[A-Za-z_$][\w$]*$/.test(name);
