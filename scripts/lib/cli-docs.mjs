import ts from 'typescript';

const OPTION_METHODS = new Set(['option', 'requiredOption', 'addOption']);

const normalize = (value) => value.trim().replace(/\s+/g, ' ');

/** Parse `-o, --out <file>` or `--json` into a comparable option signature. */
function parseOptionFlags(flags) {
  let short = null;
  let long = null;
  let value = 'none';
  for (const token of flags.split(/[,\s]+/).filter(Boolean)) {
    if (/^--[A-Za-z0-9][A-Za-z0-9-]*$/.test(token)) long = token;
    else if (/^-[A-Za-z]$/.test(token)) short = token;
    else if (token.startsWith('<')) value = 'required';
    else if (token.startsWith('[')) value = 'optional';
  }
  const name = long ?? short;
  return name ? { name, short, value } : null;
}

function optionMethod(node) {
  if (!ts.isCallExpression(node)) return null;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || !OPTION_METHODS.has(callee.name.text)) {
    return null;
  }
  return callee.name.text;
}

function evaluateNumber(node, constants) {
  if (ts.isNumericLiteral(node)) return Number(node.text.replace(/_/g, ''));
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const value = evaluateNumber(node.operand, constants);
    return value === null ? null : -value;
  }
  if (ts.isParenthesizedExpression(node)) return evaluateNumber(node.expression, constants);
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const holder = constants[node.expression.text];
    const value = holder?.[node.name.text];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }
  if (ts.isBinaryExpression(node)) {
    const left = evaluateNumber(node.left, constants);
    const right = evaluateNumber(node.right, constants);
    if (left === null || right === null) return null;
    if (node.operatorToken.kind === ts.SyntaxKind.SlashToken) return left / right;
    if (node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return left * right;
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return left + right;
    if (node.operatorToken.kind === ts.SyntaxKind.MinusToken) return left - right;
  }
  return null;
}

function booleanText(node) {
  if (node.kind === ts.SyntaxKind.TrueKeyword) return 'on';
  if (node.kind === ts.SyntaxKind.FalseKeyword) return 'off';
  return null;
}

/** Literal, boolean, empty-list, constant or simple arithmetic default. */
function defaultText(node, constants) {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return defaultText(node.expression, constants);
  const boolean = booleanText(node);
  if (boolean !== null) return boolean;
  if (ts.isArrayLiteralExpression(node)) return node.elements.length === 0 ? 'none' : null;
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'String' &&
    node.arguments.length === 1
  ) {
    const value = evaluateNumber(node.arguments[0], constants);
    return value === null ? null : String(value);
  }
  const value = evaluateNumber(node, constants);
  return value === null ? null : String(value);
}

function optionDefault(node, signature, constants) {
  if (!node) return { value: signature.value === 'none' ? 'off' : null, error: false };
  const value = defaultText(node, constants);
  return value === null ? { value: null, error: true } : { value, error: false };
}

/** Read flags and the default from an option registration call, or null if unreadable. */
function parseOptionCall(node, constants, sourceFile, parserNames = new Set()) {
  const method = optionMethod(node);
  if (method !== 'option' && method !== 'requiredOption') return null;
  const flags = node.arguments[0];
  if (!flags || !ts.isStringLiteralLike(flags)) return null;
  const signature = parseOptionFlags(flags.text);
  if (!signature) return null;
  const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  let defaultNode = null;
  if (node.arguments.length >= 4) {
    defaultNode = node.arguments[3];
  } else if (node.arguments.length === 3) {
    const third = node.arguments[2];
    const parserFunction =
      ts.isArrowFunction(third) ||
      ts.isFunctionExpression(third) ||
      (ts.isIdentifier(third) && parserNames.has(third.text));
    if (!parserFunction) defaultNode = third;
  }
  const evaluated = optionDefault(defaultNode, signature, constants);
  return {
    ...signature,
    defaultValue: evaluated.value,
    defaultError: evaluated.error
      ? `CLI source: cannot evaluate default for option \`${signature.name}\` on line ${line + 1}`
      : null,
  };
}

function commandFromCall(node) {
  if (!ts.isCallExpression(node)) return null;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'command') return null;
  const name = node.arguments[0];
  if (!name || !ts.isStringLiteralLike(name)) return null;
  return { name: normalize(name.text), node };
}

function collectNode(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => collectNode(child, visit));
}

/** Local function names and imported bindings that can be Commander parser callbacks. */
function parserCallbackNames(sourceFile) {
  const names = new Set();
  collectNode(sourceFile, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      names.add(node.name.text);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      names.add(node.name.text);
    } else if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) {
      names.add(node.name.text);
    } else if (ts.isImportClause(node) && node.name) {
      names.add(node.name.text);
    }
  });
  return names;
}

function parseOptionCalls(sourceFile, optionCalls, constants) {
  const parserNames = parserCallbackNames(sourceFile);
  const parsedOptions = new Map();
  const defaultProblems = [];
  for (const node of optionCalls) {
    const parsed = parseOptionCall(node, constants, sourceFile, parserNames);
    parsedOptions.set(node, parsed);
    if (parsed?.defaultError) defaultProblems.push(parsed.defaultError);
  }
  return { parsedOptions, defaultProblems };
}

/** Read numeric fields of named object constants from a TypeScript source file. */
export function readNumericConstants(source, names) {
  const sourceFile = ts.createSourceFile(
    'constants.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const wanted = new Set(names);
  const constants = {};
  collectNode(sourceFile, (node) => {
    if (
      !ts.isVariableDeclaration(node) ||
      !ts.isIdentifier(node.name) ||
      !wanted.has(node.name.text) ||
      !node.initializer ||
      !ts.isObjectLiteralExpression(node.initializer)
    ) {
      return;
    }
    const values = {};
    for (const property of node.initializer.properties) {
      if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue;
      const value = evaluateNumber(property.initializer, {});
      if (value !== null) values[property.name.text] = value;
    }
    constants[node.name.text] = values;
  });
  return constants;
}

function builtinOption(flags) {
  const signature = parseOptionFlags(flags);
  return signature ? { ...signature, defaultValue: 'off', defaultError: null } : null;
}

/** Names of Command objects constructed inside createProgram (fallback: program). */
function rootProgramNames(sourceFile) {
  const names = new Set();
  collectNode(sourceFile, (node) => {
    if (!ts.isFunctionDeclaration(node) || node.name?.text !== 'createProgram') return;
    collectNode(node, (child) => {
      if (
        ts.isVariableDeclaration(child) &&
        ts.isIdentifier(child.name) &&
        child.initializer &&
        ts.isNewExpression(child.initializer) &&
        ts.isIdentifier(child.initializer.expression) &&
        child.initializer.expression.text === 'Command'
      ) {
        names.add(child.name.text);
      }
    });
  });
  if (names.size === 0) names.add('program');
  return names;
}

function callMethod(node) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
    return null;
  }
  return node.expression.name.text;
}

/** True when a call is on the root program chain, not a subcommand or another object. */
function isRootProgramCall(node, rootNames) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
    return false;
  }
  let current = node.expression;
  while (true) {
    const owner = current.expression;
    if (ts.isIdentifier(owner)) return rootNames.has(owner.text);
    if (ts.isCallExpression(owner) && ts.isPropertyAccessExpression(owner.expression)) {
      if (owner.expression.name.text === 'command') return false;
      current = owner.expression;
      continue;
    }
    return false;
  }
}

/** Global options and built-ins registered by the root CLI program. */
function globalSourceModel(source, constants) {
  const sourceFile = ts.createSourceFile(
    'index.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const rootNames = rootProgramNames(sourceFile);
  const problems = [];
  const options = new Map();
  const optionCalls = [];
  const configCalls = [];
  collectNode(sourceFile, (node) => {
    if (!ts.isCallExpression(node) || !isRootProgramCall(node, rootNames)) return;
    const method = callMethod(node);
    if (OPTION_METHODS.has(method)) optionCalls.push(node);
    else if (method === 'version' || method === 'helpOption') configCalls.push(node);
  });
  optionCalls.sort((first, second) => first.getStart(sourceFile) - second.getStart(sourceFile));
  configCalls.sort((first, second) => first.getStart(sourceFile) - second.getStart(sourceFile));
  const { parsedOptions, defaultProblems } = parseOptionCalls(sourceFile, optionCalls, constants);
  problems.push(...defaultProblems);
  let versionFlags = null;
  let helpFlags = '-h, --help';
  let helpDisabled = false;
  for (const node of configCalls) {
    const called = callMethod(node);
    if (called === 'version') {
      const flags = node.arguments[1];
      versionFlags = flags && ts.isStringLiteralLike(flags) ? flags.text : '-V, --version';
    } else {
      const first = node.arguments[0];
      if (first && first.kind === ts.SyntaxKind.FalseKeyword) helpDisabled = true;
      else if (first && ts.isStringLiteralLike(first)) helpFlags = first.text;
    }
  }
  for (const node of optionCalls) {
    const method = callMethod(node);
    const parsed = parsedOptions.get(node);
    if (!parsed) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      problems.push(`CLI source: cannot read option call .${method}() on line ${line + 1}`);
      continue;
    }
    if (options.has(parsed.name)) {
      problems.push(`CLI source: global option \`${parsed.name}\` is registered more than once`);
      continue;
    }
    options.set(parsed.name, parsed);
  }
  const addBuiltin = (flags) => {
    const option = builtinOption(flags);
    if (!option || options.has(option.name)) return;
    options.set(option.name, option);
  };
  if (!helpDisabled) addBuiltin(helpFlags);
  if (versionFlags !== null) addBuiltin(versionFlags);
  return { options, problems };
}

function collectHelperOptions(name, helpers, options, seen, attributed, report, ownerLabel) {
  if (seen.has(name)) return;
  const helper = helpers.get(name);
  if (!helper) return;
  seen.add(name);
  for (const node of helper.nodes) attributed.add(node);
  for (const [option, parsed] of helper.options) {
    if (options.has(option)) {
      report(`CLI source: \`${ownerLabel}\` registers option \`${option}\` more than once`);
    } else {
      options.set(option, parsed);
    }
  }
  for (const call of helper.calls) {
    collectHelperOptions(call, helpers, options, seen, attributed, report, ownerLabel);
  }
}

/** Options registered on a command chain, including options from wrapper helpers. */
function optionCallsForCommand(
  commandCall,
  parsedOptions,
  helpers,
  attributed,
  report,
  ownerLabel,
) {
  const options = new Map();
  const wrappers = [];
  const add = (node, parsed) => {
    attributed.add(node);
    if (options.has(parsed.name)) {
      report(`CLI source: \`${ownerLabel}\` registers option \`${parsed.name}\` more than once`);
      return;
    }
    options.set(parsed.name, parsed);
  };
  let current = commandCall;
  while (current.parent) {
    const parent = current.parent;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === current &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent
    ) {
      const method = parent.name.text;
      if (method === 'action') break;
      if (method === 'option' || method === 'requiredOption' || method === 'addOption') {
        const callNode = parent.parent;
        const parsed = parsedOptions.get(callNode);
        if (parsed) add(callNode, parsed);
      }
      current = parent.parent;
      continue;
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(current)) {
      if (ts.isIdentifier(parent.expression)) wrappers.push(parent.expression.text);
      current = parent;
      continue;
    }
    break;
  }
  for (const wrapper of wrappers) {
    collectHelperOptions(wrapper, helpers, options, new Set(), attributed, report, ownerLabel);
  }
  return options;
}

function tableCells(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return null;
  return trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** Lines of the first fenced code block in a command section (the synopsis). */
function firstCodeBlock(body) {
  const lines = [];
  let inside = false;
  for (const line of body) {
    if (/^```/.test(line.trim())) {
      if (inside) break;
      inside = true;
      continue;
    }
    if (inside) lines.push(line);
  }
  return lines;
}

/** Read option rows from one reference section and attribute them to its commands. */
function collectSectionOptions(body, keys, keyOf, report) {
  const result = new Map(keys.map((key) => [key, new Map()]));
  let currentKey = keys.length === 1 ? keys[0] : null;
  let defaultColumn = null;
  let missingSubheading = false;
  for (const line of body) {
    if (keys.length > 1) {
      const subheading = /^### (.+)$/.exec(line);
      if (subheading) {
        const subKeys = [...subheading[1].matchAll(/`([^`]+)`/g)]
          .map((entry) => keyOf(entry[1]))
          .filter((key) => keys.includes(key));
        if (subKeys.length === 1) {
          currentKey = subKeys[0];
          defaultColumn = null;
          continue;
        }
      }
    }
    const cells = tableCells(line);
    if (!cells) {
      defaultColumn = null;
      continue;
    }
    if (/^option$/i.test(cells[0] ?? '')) {
      const index = cells.findIndex((cell) => /^default$/i.test(cell));
      defaultColumn = index === -1 ? null : index;
      continue;
    }
    const optionCell = /^`([^`]+)`$/.exec(cells[0] ?? '')?.[1];
    const signature = optionCell ? parseOptionFlags(optionCell) : null;
    if (!signature) continue;
    if (!currentKey) {
      missingSubheading = true;
      continue;
    }
    const target = result.get(currentKey);
    if (target.has(signature.name)) {
      report(
        `CLI reference: \`${currentKey}\` section documents option \`${signature.name}\` more than once`,
      );
      continue;
    }
    const defaultCell = defaultColumn === null ? null : (cells[defaultColumn] ?? '');
    const defaultValue = defaultCell ? (/^`([^`]+)`$/.exec(defaultCell)?.[1] ?? defaultCell) : null;
    target.set(signature.name, { signature, defaultValue });
  }
  if (missingSubheading) {
    report(
      `CLI reference: option rows in the section for ${keys.map((key) => `\`${key}\``).join(' / ')} need a command subheading`,
    );
  }
  return result;
}

function compareOption(scope, option, expected, entry, problems) {
  const actual = entry.signature;
  if (actual.short !== expected.short) {
    const expectation = expected.short
      ? `must include short alias \`${expected.short}\``
      : 'must not include a short alias';
    problems.push(`${scope} option \`${option}\` ${expectation}`);
  }
  if (actual.value !== expected.value) {
    const expectation =
      expected.value === 'none'
        ? 'must not take a value'
        : expected.value === 'optional'
          ? 'must take an optional value'
          : 'must take a value';
    problems.push(`${scope} option \`${option}\` ${expectation}`);
  }
  if (expected.defaultValue !== null && entry.defaultValue !== expected.defaultValue) {
    problems.push(`${scope} option \`${option}\` default must be \`${expected.defaultValue}\``);
  }
}

/** Validate that CLI reference commands, arguments, headings, options and CI rows cover the source. */
export function cliDocumentationProblems(
  commandsSource,
  reference,
  constants = {},
  globalSource = '',
) {
  const problems = [];
  const sourceFile = ts.createSourceFile(
    'commands.ts',
    commandsSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const commands = [];
  const optionCalls = [];
  const functions = [];
  collectNode(sourceFile, (node) => {
    const command = commandFromCall(node);
    if (command) commands.push(command);
    if (optionMethod(node)) optionCalls.push(node);
    if (ts.isFunctionDeclaration(node) && node.name) {
      functions.push({ name: node.name.text, node });
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      functions.push({ name: node.name.text, node: node.initializer });
    }
  });
  const { parsedOptions, defaultProblems } = parseOptionCalls(sourceFile, optionCalls, constants);
  problems.push(...defaultProblems);

  const commandRanges = commands.map((command) => ({
    start: command.node.getStart(sourceFile),
    end: command.node.end,
  }));
  const helperNodes = new Map();
  for (const fn of functions) {
    const start = fn.node.getStart(sourceFile);
    const end = fn.node.end;
    if (commandRanges.some((range) => range.start >= start && range.end <= end)) continue;
    if (!helperNodes.has(fn.name)) helperNodes.set(fn.name, fn.node);
  }
  const attributed = new Set();
  const helpers = new Map();
  for (const [name, node] of helperNodes) {
    const options = new Map();
    const calls = new Set();
    const nodes = [];
    collectNode(node, (child) => {
      const method = optionMethod(child);
      if (method === 'option' || method === 'requiredOption') {
        const parsed = parsedOptions.get(child);
        if (parsed) {
          nodes.push(child);
          if (options.has(parsed.name)) {
            problems.push(
              `CLI source: helper \`${name}\` registers option \`${parsed.name}\` more than once`,
            );
          } else {
            options.set(parsed.name, parsed);
          }
        }
      } else if (
        ts.isCallExpression(child) &&
        ts.isIdentifier(child.expression) &&
        child.expression.text !== name &&
        helperNodes.has(child.expression.text)
      ) {
        calls.add(child.expression.text);
      }
    });
    helpers.set(name, { options, calls: [...calls], nodes });
  }

  const all = [];
  const nested = new Set();
  const commandOptions = new Map();
  const commandSignatures = new Map();
  for (const command of commands) {
    const rawName = command.name;
    const name = rawName.split(/\s+/)[0];
    const receiver = command.node.expression.expression;
    const isNested = ts.isIdentifier(receiver) && receiver.text === 'session';
    all.push(name);
    if (isNested) nested.add(name);
    const key = isNested ? `session ${name}` : name;
    const signature = isNested ? `session ${rawName}` : rawName;
    if (!commandSignatures.has(key)) commandSignatures.set(key, signature);
    const options = optionCallsForCommand(
      command.node,
      parsedOptions,
      helpers,
      attributed,
      (message) => problems.push(message),
      key,
    );
    const existing = commandOptions.get(key) ?? new Map();
    for (const [option, parsed] of options) existing.set(option, parsed);
    commandOptions.set(key, existing);
  }
  for (const node of optionCalls) {
    if (attributed.has(node)) continue;
    const method = optionMethod(node);
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    if ((method === 'option' || method === 'requiredOption') && parsedOptions.get(node)) {
      problems.push(
        `CLI source: option call .${method}() on line ${line + 1} is not attached to a command`,
      );
    } else {
      problems.push(`CLI source: cannot read option call .${method}() on line ${line + 1}`);
    }
  }

  const topLevel = [...new Set(all.filter((name) => !nested.has(name)))];
  const sessionSubcommands = [...new Set(all.filter((name) => nested.has(name)))];
  const keyOf = (cell) => {
    const tokens = normalize(cell).split(' ');
    if (tokens[0] === 'session' && tokens[1] && !/^[<[]/.test(tokens[1])) {
      return `session ${tokens[1]}`;
    }
    return tokens[0];
  };
  const firstCells = (text) => [...text.matchAll(/^\|\s*`([^`]+)`/gm)].map((match) => match[1]);

  const glanceSection = /## Commands at a glance([\s\S]*?)(?:\n## |$)/.exec(reference)?.[1] ?? '';
  const glanceCells = new Map();
  for (const cell of firstCells(glanceSection)) {
    const key = keyOf(cell);
    if (!glanceCells.has(key)) glanceCells.set(key, new Set());
    glanceCells.get(key).add(normalize(cell));
  }
  for (const command of topLevel) {
    if (command === 'session') {
      if (![...glanceCells.keys()].some((key) => key.startsWith('session '))) {
        problems.push('CLI reference: Commands at a glance has no session subcommand row');
      }
      continue;
    }
    const found = glanceCells.get(command);
    if (!found) {
      problems.push(`CLI reference: Commands at a glance is missing \`${command}\``);
      continue;
    }
    const expected = commandSignatures.get(command);
    if (!found.has(expected)) {
      problems.push(
        `CLI reference: Commands at a glance has wrong signature for \`${command}\`: expected \`${expected}\`, found \`${[...found].join(' / ')}\``,
      );
    }
  }
  for (const command of sessionSubcommands) {
    const key = `session ${command}`;
    const found = glanceCells.get(key);
    if (!found) {
      problems.push(`CLI reference: Commands at a glance is missing \`${key}\``);
      continue;
    }
    const expected = commandSignatures.get(key);
    if (!found.has(expected)) {
      problems.push(
        `CLI reference: Commands at a glance has wrong signature for \`${key}\`: expected \`${expected}\`, found \`${[...found].join(' / ')}\``,
      );
    }
  }

  const sections = [];
  let section = { heading: '', body: [] };
  for (const line of reference.split(/\r?\n/)) {
    if (/^## /.test(line)) {
      sections.push(section);
      section = { heading: line.slice(3).trim(), body: [] };
    } else {
      section.body.push(line);
    }
  }
  sections.push(section);
  const headingSpans = sections.flatMap(({ heading }) =>
    [...heading.matchAll(/`([^`]+)`/g)].map((entry) => normalize(entry[1])),
  );
  const headingCommands = (heading) =>
    [...heading.matchAll(/`([^`]+)`/g)].map((entry) => keyOf(entry[1]));
  for (const command of [...topLevel, ...sessionSubcommands.map((name) => `session ${name}`)]) {
    if (command === 'session') continue;
    const expected = commandSignatures.get(command);
    const spans = headingSpans.filter((span) => keyOf(span) === command);
    if (spans.length === 0) {
      problems.push(`CLI reference: missing command section for \`${command}\``);
    } else if (!spans.includes(expected)) {
      problems.push(
        `CLI reference: heading for \`${command}\` has wrong signature: expected \`${expected}\`, found \`${spans.join(' / ')}\``,
      );
    }
  }

  const jsonSection = /### JSON document([\s\S]*?)(?:\n## |$)/.exec(reference)?.[1] ?? '';
  const results = new Set(firstCells(jsonSection).map(keyOf));
  const refusedInCi = new Set(['mcp', 'studio', 'demo', 'session']);
  const requiredResults = [
    ...topLevel.filter((command) => !refusedInCi.has(command)),
    ...sessionSubcommands.filter((command) => command !== 'save').map((name) => `session ${name}`),
  ];
  for (const command of requiredResults) {
    if (!results.has(command)) {
      problems.push(`CLI reference: JSON result table is missing \`${command}\``);
    }
  }

  const registeredKeys = [
    ...topLevel.filter((name) => name !== 'session'),
    ...sessionSubcommands.map((name) => `session ${name}`),
  ];
  const registered = new Set(registeredKeys);
  const documentedOptions = new Map();
  const documentedSections = new Set();
  for (const { heading, body } of sections) {
    const keys = [...new Set(headingCommands(heading).filter((key) => registered.has(key)))];
    if (keys.length === 0) continue;
    for (const key of keys) {
      if (documentedSections.has(key)) {
        problems.push(`CLI reference: duplicate command section for \`${key}\``);
      }
      documentedSections.add(key);
    }
    const synopsis = new Map();
    for (const line of firstCodeBlock(body)) {
      const match = /^journey\s+(.+)$/.exec(line.trim());
      if (!match) continue;
      const signature = normalize(
        match[1]
          .split(/\s+/)
          .filter((token) => token !== '[options]')
          .join(' '),
      );
      const key = keyOf(signature);
      if (!synopsis.has(key)) synopsis.set(key, new Set());
      synopsis.get(key).add(signature);
    }
    for (const key of keys) {
      if (!commandSignatures.has(key)) continue;
      const found = synopsis.get(key);
      const expected = commandSignatures.get(key);
      if (found && !found.has(expected)) {
        problems.push(
          `CLI reference: synopsis for \`${key}\` has wrong signature: expected \`${expected}\`, found \`${[...found].join(' / ')}\``,
        );
      }
    }
    const sectionOptions = collectSectionOptions(body, keys, keyOf, (message) => {
      problems.push(message);
    });
    for (const [key, options] of sectionOptions) {
      const existing = documentedOptions.get(key) ?? new Map();
      for (const [name, entry] of options) existing.set(name, entry);
      documentedOptions.set(key, existing);
    }
  }
  for (const key of registeredKeys) {
    if (!headingSpans.some((span) => keyOf(span) === key)) continue;
    const scope = `CLI reference: \`${key}\``;
    const expected = commandOptions.get(key) ?? new Map();
    const documented = documentedOptions.get(key) ?? new Map();
    for (const [option, signature] of expected) {
      const entry = documented.get(option);
      if (!entry) {
        problems.push(`${scope} section is missing option \`${option}\``);
        continue;
      }
      compareOption(scope, option, signature, entry, problems);
    }
    for (const [option] of documented) {
      if (!expected.has(option)) {
        problems.push(`${scope} section documents unknown option \`${option}\``);
      }
    }
  }

  if (globalSource) {
    const globalModel = globalSourceModel(globalSource, constants);
    problems.push(...globalModel.problems);
    const globalSection = sections.find(({ heading }) => /^Global options$/i.test(heading));
    if (!globalSection) problems.push('CLI reference: missing Global options section');
    const documentedGlobal = globalSection
      ? (collectSectionOptions(
          globalSection.body,
          ['Global options'],
          () => 'Global options',
          (message) => problems.push(message),
        ).get('Global options') ?? new Map())
      : new Map();
    for (const [option, signature] of globalModel.options) {
      const entry = documentedGlobal.get(option);
      if (!entry) {
        problems.push(`CLI reference: Global options section is missing option \`${option}\``);
        continue;
      }
      compareOption('CLI reference: Global', option, signature, entry, problems);
    }
    for (const [option] of documentedGlobal) {
      if (!globalModel.options.has(option)) {
        problems.push(
          `CLI reference: Global options section documents unknown option \`${option}\``,
        );
      }
    }
  }
  return problems;
}
