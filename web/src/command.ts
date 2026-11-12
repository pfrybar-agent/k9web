/** Parsed command state. Parsing never changes the current context, namespace or view. */
export interface Command {
  name: string;
  namespace?: string;
  context?: string;
  labelSelector?: string;
  /** View-host filter syntax: regex, !inverse regex, or -f fuzzy text. */
  filter?: string;
  topic?: string;
}

function tokenize(line: string): string[] {
  const words: string[] = [];
  let word = '';
  let quote = '';
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === quote) quote = '';
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = '';
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) throw new Error('Unmatched quote in command');
  if (started) words.push(word);
  return words;
}

const NAMESPACE = /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/;
const LABEL = /(?:!=|==|=|\s(?:in|notin)\s*\()/;
const CONTEXT_COMMANDS = new Set(['ctx', 'context', 'contexts']);
const NO_ARGS = new Set(['q', 'quit', 'q!', 'help', '?', 'aliases', 'pulses', 'pu']);

export function parseCommand(raw: string): Command | null {
  const words = tokenize(raw.trim().replace(/^:/, ''));
  if (!words.length) return null;
  const result: Command = { name: words.shift()!.toLowerCase() };
  const assign = (key: 'namespace' | 'context' | 'filter' | 'labelSelector', value: string) => {
    if (!value) throw new Error(`Missing ${key} argument`);
    if (result[key] !== undefined) throw new Error(`Duplicate ${key} argument`);
    result[key] = value;
  };
  const namespace = (value: string) => {
    if (value !== 'all' && !NAMESPACE.test(value)) throw new Error(`Invalid namespace: ${value}`);
    assign('namespace', value);
  };
  for (let i = 0; i < words.length; i++) {
    const arg = words[i];
    const next = () => {
      const value = words[++i];
      if (!value || /^[-/@]/.test(value)) throw new Error(`Missing value for ${arg}`);
      return value;
    };
    if (NO_ARGS.has(result.name)) throw new Error(`${result.name} does not accept arguments`);
    if (CONTEXT_COMMANDS.has(result.name)) {
      if (/^[-/]/.test(arg)) throw new Error(`Unknown argument: ${arg}`);
      assign('context', arg.startsWith('@') ? arg.slice(1) : arg);
    } else if (result.name === 'xray' && !result.topic && !/^[-/@]/.test(arg)) {
      result.topic = arg.toLowerCase();
    } else if (arg === '-n') namespace(next());
    else if (arg.startsWith('-n=')) namespace(arg.slice(3));
    else if (arg === '-A' || arg === 'all') namespace('all');
    else if (arg === '-l') assign('labelSelector', next());
    else if (arg.startsWith('-l') && arg.length > 2) assign('labelSelector', arg.slice(2));
    else if (arg === '-f') assign('filter', '-f ' + next());
    else if (arg.startsWith('-f') && arg.length > 2) assign('filter', '-f ' + arg.slice(2));
    else if (arg.startsWith('/')) assign('filter', arg.slice(1));
    else if (arg.startsWith('@')) assign('context', arg.slice(1));
    else if (arg.startsWith('-')) throw new Error(`Unknown argument: ${arg}`);
    else if (LABEL.test(arg)) assign('labelSelector', arg);
    else namespace(arg);
  }
  return result;
}
