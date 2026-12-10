// Go to definition and hover through imports (bridges, guards, components,
// other modules) over a real LSP connection (in-process).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DefinitionRequest, DidOpenTextDocumentNotification, HoverRequest } from 'vscode-languageserver/node';
import { hoverFeature } from '../../src/features/hover.js';
import { documentsFeature } from '../../src/features/documents.js';
import { navigationFeature } from '../../src/features/navigation.js';
import { projectsFeature } from '../../src/features/projects.js';
import { createFixture } from '../helpers/fixture.js';
import { startInProcess, waitFor } from '../helpers/lsp.js';
import { cursorIn } from '../helpers/project.js';

const SESSION = [
  "import { bridge } from 'avenx-core/runtime';",
  "import prefs from './prefs.bridge.js';",
  '',
  'export default bridge({',
  '  state: {',
  '    /** Whether someone is signed in. */',
  '    signedIn: false,',
  '    user: { name: "Ada" },',
  '  },',
  '',
  '  get isEmpty() {',
  '    return !this.signedIn;',
  '  },',
  '',
  '  /** Signs in. */',
  '  signIn(user, remember) {',
  '    this.signedIn = true;',
  '  },',
  '',
  '  get theme() {',
  '    return prefs.theme;',
  '  },',
  '});',
  '',
].join('\n');

const NAV = [
  "import session from '../global/session.bridge.js';",
  "import { formatDate, VERSION as version } from '../lib/format.js';",
  "import * as everything from '../lib/format.js';",
  "import missing from './missing.bridge.js';",
  "import pkg from 'some-package';",
  '',
  '<state title="Nav" />',
  '',
  '<action name="leave">',
  '  session.signIn(null, false);',
  '  session.nope();',
  '</action>',
  '',
  '<nav>',
  '  <p>{{ session.signedIn }} {{ session.user.name }} {{ session?.isEmpty }}</p>',
  '  <p>{{ formatDate(title) }} {{ title.length }}</p>',
  '</nav>',
  '',
].join('\n');

const FILES = {
  'avenx.config.json': {},
  'src/global/session.bridge.js': SESSION,
  'src/global/prefs.bridge.js':
    "import { bridge } from 'avenx-core/runtime';\nexport default bridge({ state: { theme: 'dark' } });\n",
  'src/lib/format.js': 'export const VERSION = 1;\n\nexport function formatDate(date) {\n  return String(date);\n}\n',
  'src/components/nav.component.js': NAV,
  'src/components/card.component.js': '<p>card</p>\n',
  'src/guards/auth.guard.js':
    "import { AvenxGuard } from 'avenx-core/runtime';\n\nexport default class AuthGuard extends AvenxGuard {}\n",
  'src/main.app.js': [
    "import Card from './components/card.component.js';",
    "import AuthGuard from './guards/auth.guard.js';",
    "import session from './global/session.bridge.js';",
    '',
    'app.register("Card", Card);',
    "app.route({ path: '/', guards: [AuthGuard] });",
    '',
    'function wrap(Card) {',
    '  return Card.name;',
    '}',
    'const label = (AuthGuard) => AuthGuard.name;',
    'const { session: mine } = { session };',
    'const [first] = [session];',
    '// Card in a comment',
    "const text = 'Card in a string';",
    'const options = { Card: 1 };',
    '',
  ].join('\n'),
};

let fixture;
let session;
const opened = new Map();

beforeEach(async () => {
  fixture = createFixture(FILES);
  session = startInProcess({ features: [documentsFeature, projectsFeature, navigationFeature, hoverFeature] });
  await session.initialize({ workspaceFolders: [{ uri: fixture.uri(''), name: 'p' }] });
  await waitFor(() => session.logs.some((log) => /Found \d+ Avenx project/.test(log.message)));
});
afterEach(() => {
  opened.clear();
  session?.dispose();
  fixture.dispose();
});

/**
 * Opens a fixture file (once) and returns the request params for the cursor at `at`.
 * @param {string} file
 * @param {string} at A snippet of the file with `|` at the cursor.
 */
async function at(file, at) {
  const uri = fixture.uri(file);
  if (!opened.has(uri)) {
    opened.set(uri, true);
    await session.client.sendNotification(DidOpenTextDocumentNotification.type, {
      textDocument: { uri, languageId: 'avenx', version: 1, text: FILES[file] },
    });
  }
  return { textDocument: { uri }, position: cursorIn(FILES[file], at, file) };
}

/** Where definition leads: `file:line:character` (relative). */
async function definition(file, snippet) {
  const result = await session.client.sendRequest(DefinitionRequest.type, await at(file, snippet));
  return (
    result &&
    result.map(
      ({ uri, range }) => `${uri.slice(fixture.uri('').length + 1)}:${range.start.line}:${range.start.character}`,
    )
  );
}

async function hover(file, snippet) {
  const result = await session.client.sendRequest(HoverRequest.type, await at(file, snippet));
  return result?.contents.value ?? null;
}

const NAV_FILE = 'src/components/nav.component.js';
const BRIDGE = 'src/global/session.bridge.js';

describe('a bridge imported by a component', () => {
  it('leads from the import, its uses and its specifier to the bridge', async () => {
    const exportDefault = [`${BRIDGE}:3:0`];
    expect(await definition(NAV_FILE, 'import sess|ion')).toEqual(exportDefault);
    expect(await definition(NAV_FILE, '{{ sess|ion.signedIn')).toEqual(exportDefault);
    expect(await definition(NAV_FILE, '  sess|ion.signIn(null')).toEqual(exportDefault);
    expect(await definition(NAV_FILE, "'../global/sess|ion.bridge.js'")).toEqual([`${BRIDGE}:0:0`]);
  });

  it('leads from a member to its declaration, in templates and actions', async () => {
    expect(await definition(NAV_FILE, 'session.signed|In }}')).toEqual([`${BRIDGE}:6:4`]);
    expect(await definition(NAV_FILE, 'session?.is|Empty')).toEqual([`${BRIDGE}:10:6`]);
    expect(await definition(NAV_FILE, 'session.sign|In(null')).toEqual([`${BRIDGE}:15:2`]);
  });

  it('does not guess', async () => {
    expect(await definition(NAV_FILE, 'session.no|pe()')).toBeNull(); // not a member
    expect(await definition(NAV_FILE, 'session.user.na|me')).toBeNull(); // a member of a member
    expect(await definition(NAV_FILE, 'title.len|gth')).toBeNull();
    expect(await definition(NAV_FILE, "import miss|ing from './missing")).toBeNull(); // no such file
    expect(await definition(NAV_FILE, "'some-pack|age'")).toBeNull(); // a package
  });

  it('describes the bridge and its members on hover', async () => {
    const bridge = await hover(NAV_FILE, '{{ sess|ion.signedIn');
    expect(bridge).toContain('(bridge) session');
    expect(bridge).toContain('Shared state from `src/global/session.bridge.js`.');
    expect(bridge).toContain('**State:** `signedIn`, `user`');
    expect(bridge).toContain('**Getters:** `isEmpty`');
    expect(bridge).toContain('**Actions:** `signIn()`');
    expect(await hover(NAV_FILE, "'../global/sess|ion.bridge.js'")).toContain('(bridge) session');

    const state = await hover(NAV_FILE, 'session.signed|In }}');
    expect(state).toContain('(bridge state) session.signedIn: boolean = false');
    expect(state).toContain('Whether someone is signed in.');
    expect(await hover(NAV_FILE, 'session.us|er.name')).toContain(
      '(bridge state) session.user: object = { name: "Ada" }',
    );
    expect(await hover(NAV_FILE, 'session?.is|Empty')).toContain('(bridge getter) session.isEmpty');
    const action = await hover(NAV_FILE, 'session.sign|In(null');
    expect(action).toContain('(bridge action) session.signIn(user, remember)');
    expect(action).toContain('Signs in.');
    expect(await hover(NAV_FILE, 'session.no|pe()')).toBeNull();
  });

  it('keeps names the component declares first', async () => {
    const shadowed = NAV.replace('<state title="Nav" />', '<state title="Nav" session="local" />');
    FILES[NAV_FILE] = shadowed;
    try {
      expect(await hover(NAV_FILE, '{{ sess|ion.signedIn')).toContain('(state) session: string');
      expect(await definition(NAV_FILE, '{{ sess|ion.signedIn')).toEqual([`${NAV_FILE}:6:19`]);
    } finally {
      FILES[NAV_FILE] = NAV;
    }
  });
});

describe('other imports', () => {
  it('leads to named exports and to the module of a namespace import', async () => {
    expect(await definition(NAV_FILE, '{{ format|Date(title)')).toEqual(['src/lib/format.js:2:16']);
    expect(await definition(NAV_FILE, 'VERSION as vers|ion')).toEqual(['src/lib/format.js:0:13']);
    expect(await definition(NAV_FILE, 'import * as every|thing')).toEqual(['src/lib/format.js:0:0']);
    expect(await hover(NAV_FILE, 'import { format|Date')).toBe(
      '```ts\n(import) formatDate\n```\n\nFrom `src/lib/format.js`.',
    );
  });

  it('works in *.app.js, bridges and guards', async () => {
    expect(await definition('src/main.app.js', 'import Ca|rd')).toEqual(['src/components/card.component.js:0:0']);
    expect(await definition('src/main.app.js', 'import Auth|Guard')).toEqual(['src/guards/auth.guard.js:2:0']);
    expect(await hover('src/main.app.js', 'import sess|ion')).toContain('(bridge) session');
    expect(await hover('src/main.app.js', 'app.regis|ter')).toBeNull();
    // A bridge importing another bridge.
    expect(await definition(BRIDGE, 'import pre|fs')).toEqual(['src/global/prefs.bridge.js:1:0']);
    expect(await definition(BRIDGE, "from 'avenx-core/run|time'")).toBeNull();
  });

  it('leads from a use of an imported name to the same place as the import', async () => {
    const APP = 'src/main.app.js';
    expect(await definition(APP, 'app.register("Card", Ca|rd)')).toEqual(['src/components/card.component.js:0:0']);
    expect(await definition(APP, 'guards: [Auth|Guard]')).toEqual(['src/guards/auth.guard.js:2:0']);
    expect(await definition(APP, '{ session: mine } = { sess|ion }')).toEqual([`${BRIDGE}:3:0`]);
    expect(await definition(APP, '[first] = [sess|ion]')).toEqual([`${BRIDGE}:3:0`]);
    // A bridge member, used in another bridge.
    expect(await definition(BRIDGE, 'return prefs.the|me')).toEqual(['src/global/prefs.bridge.js:1:33']);
    expect(await definition(BRIDGE, 'return pre|fs.theme')).toEqual(['src/global/prefs.bridge.js:1:0']);
  });

  it('does not resolve names that shadow an import, nor strings, comments and keys', async () => {
    const APP = 'src/main.app.js';
    expect(await definition(APP, 'function wrap(Ca|rd)')).toBeNull();
    expect(await definition(APP, 'return Ca|rd.name')).toBeNull();
    expect(await definition(APP, 'const label = (Auth|Guard)')).toBeNull();
    expect(await definition(APP, '=> Auth|Guard.name')).toBeNull();
    expect(await definition(APP, '// Ca|rd in a comment')).toBeNull();
    expect(await definition(APP, "'Ca|rd in a string'")).toBeNull();
    expect(await definition(APP, '{ Ca|rd: 1 }')).toBeNull();
  });
});
