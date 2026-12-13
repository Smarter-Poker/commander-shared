/**
 * Zero-dependency JS/JSX tokenizer + recursive-descent static analyzer ensuring
 * no file in `src/` or `scripts/` chains `.catch()` or `.finally()` directly on
 * a Supabase PostgREST query builder (PostgrestBuilder is a thenable that only
 * implements `.then()`, so direct `.catch()`/`.finally()` throws TypeError at
 * runtime or silently breaks with optional chaining).
 *
 * Upgraded from the earlier regex / 30-line paren heuristic to a full lexical +
 * expression-AST scanner that tracks:
 *   - variable-assigned & reassigned builders across lexical scopes
 *   - parenthesized expressions `((sb.from('t').select()))`
 *   - optional chaining `?.catch()` / `?.finally()` and computed `['catch']()`
 *   - arbitrary multi-line (>30 lines) chains with inline `//` and `/* *\/` comments
 *   - embedded expressions inside JSX `{ ... }` and template literals `${ ... }`
 *   - ALL PostgREST v2 client/query/filter/transform/builder methods
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_ROOT = fileURLToPath(new URL('../src', import.meta.url));
const SCRIPTS_ROOT = fileURLToPath(new URL('../scripts', import.meta.url));

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '_to_delete' || ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (/\.(js|jsx|mjs|cjs|ts|tsx)$/.test(ent.name)) out.push(full);
  }
  return out;
}

const NON_SUPABASE_FROM_RECEIVERS = new Set([
  'Array',
  'Buffer',
  'Object',
  'Set',
  'Map',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float16Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
]);

const POSTGREST_CHAIN_METHODS = new Set([
  // Client & query starters
  'schema',
  'from',
  'rpc',
  'select',
  'insert',
  'upsert',
  'update',
  'delete',
  // Filter methods
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'like',
  'likeAllOf',
  'likeAnyOf',
  'ilike',
  'ilikeAllOf',
  'ilikeAnyOf',
  'is',
  'isDistinct',
  'in',
  'contains',
  'containedBy',
  'rangeGt',
  'rangeGte',
  'rangeLt',
  'rangeLte',
  'rangeAdjacent',
  'overlaps',
  'textSearch',
  'match',
  'not',
  'or',
  'filter',
  // Transform & execution modifiers
  'order',
  'limit',
  'range',
  'abortSignal',
  'single',
  'maybeSingle',
  'csv',
  'geojson',
  'explain',
  'rollback',
  'returns',
  'maxAffected',
  'overrideTypes',
  // Base PostgrestBuilder modifiers
  'throwOnError',
  'setHeader',
  'setHeaders',
]);

const UNAMBIGUOUS_POSTGREST_METHODS = new Set([
  'rpc',
  'upsert',
  'maybeSingle',
  'single',
  'likeAllOf',
  'likeAnyOf',
  'ilike',
  'ilikeAllOf',
  'ilikeAnyOf',
  'isDistinct',
  'containedBy',
  'rangeGt',
  'rangeGte',
  'rangeLt',
  'rangeLte',
  'rangeAdjacent',
  'overlaps',
  'textSearch',
  'abortSignal',
  'geojson',
  'explain',
  'rollback',
  'maxAffected',
  'overrideTypes',
  'throwOnError',
]);

const KEYWORDS = new Set([
  'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'export', 'extends', 'false', 'finally',
  'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null',
  'of', 'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try',
  'typeof', 'var', 'void', 'while', 'with', 'yield', 'async',
]);

const REGEX_BEFORE_KEYWORDS = new Set([
  'return', 'case', 'throw', 'else', 'do', 'in', 'instanceof', 'of',
  'typeof', 'void', 'delete', 'new', 'await', 'yield', 'export', 'default',
]);

const JSX_BEFORE_KEYWORDS = new Set([
  'return', 'case', 'throw', 'else', 'default', 'await', 'yield',
]);

const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

const MULTI_CHAR_PUNCTS = [
  '>>>=', '===', '!==', '>>>', '**=', '<<=', '>>=', '&&=', '||=', '??=', '...',
  '==', '!=', '<=', '>=', '=>', '&&', '||', '??', '?.', '++', '--', '**', '<<', '>>',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
];

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

/**
 * Context-aware JS/JSX lexer that handles comments, strings, nested template
 * literals, regex literals vs division, and JSX tags/text with embedded `{...}`.
 */
export function tokenizeSource(src, { allowJsx = true } = {}) {
  const len = src.length;
  let pos = 0;
  let line = 1;

  const advance = (count = 1) => {
    for (let k = 0; k < count; k++) {
      if (src[pos] === '\n') line++;
      pos++;
    }
  };

  const skipWhitespaceAndComments = () => {
    while (pos < len) {
      const ch = src[pos];
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
        advance(1);
        continue;
      }
      if (ch === '/' && src[pos + 1] === '/') {
        advance(2);
        while (pos < len && src[pos] !== '\n') advance(1);
        continue;
      }
      if (ch === '/' && src[pos + 1] === '*') {
        advance(2);
        while (pos < len && !(src[pos] === '*' && src[pos + 1] === '/')) advance(1);
        if (pos < len) advance(2);
        continue;
      }
      if (pos === 0 && ch === '#' && src[pos + 1] === '!') {
        while (pos < len && src[pos] !== '\n') advance(1);
        continue;
      }
      break;
    }
  };

  const readString = (quote) => {
    const startLine = line;
    advance(1);
    let value = '';
    while (pos < len) {
      const ch = src[pos];
      if (ch === '\\') {
        advance(1);
        if (pos < len) {
          const esc = src[pos];
          if (esc === 'n') value += '\n';
          else if (esc === 'r') value += '\r';
          else if (esc === 't') value += '\t';
          else value += esc;
          advance(1);
        }
        continue;
      }
      if (ch === quote) {
        advance(1);
        break;
      }
      if (ch === '\n') {
        // Recover from unterminated single-line string
        break;
      }
      value += ch;
      advance(1);
    }
    return { type: 'string', value, line: startLine };
  };

  const readRegex = () => {
    const startPos = pos;
    const startLine = line;
    advance(1); // opening /
    let inCharClass = false;
    let closed = false;
    while (pos < len) {
      const ch = src[pos];
      if (ch === '\n' || ch === '\r') break;
      if (ch === '\\') {
        advance(1);
        if (pos < len && src[pos] !== '\n') advance(1);
        continue;
      }
      if (ch === '[') {
        inCharClass = true;
        advance(1);
        continue;
      }
      if (ch === ']') {
        inCharClass = false;
        advance(1);
        continue;
      }
      if (ch === '/' && !inCharClass) {
        advance(1);
        closed = true;
        break;
      }
      advance(1);
    }
    if (!closed) {
      // Backtrack and emit division operator instead
      pos = startPos;
      line = startLine;
      advance(1);
      return { type: 'punct', value: '/', line: startLine };
    }
    while (pos < len && isIdentStart(src[pos])) advance(1);
    return { type: 'regex', value: src.slice(startPos, pos), line: startLine };
  };

  const readTemplateSegment = (isHead) => {
    const startLine = line;
    let value = '';
    while (pos < len) {
      const ch = src[pos];
      if (ch === '\\') {
        advance(1);
        if (pos < len) {
          value += src[pos];
          advance(1);
        }
        continue;
      }
      if (ch === '`') {
        advance(1);
        return { type: isHead ? 'template_no_sub' : 'template_tail', value, line: startLine };
      }
      if (ch === '$' && src[pos + 1] === '{') {
        advance(2);
        return { type: isHead ? 'template_head' : 'template_middle', value, line: startLine };
      }
      value += ch;
      advance(1);
    }
    return { type: isHead ? 'template_no_sub' : 'template_tail', value, line: startLine };
  };

  // Attempts to read a JSX element or fragment starting at `<`.
  // Returns { type: 'jsx_expr', embedded: Token[][], line } or null (with state restored)
  // if the `<` is actually a comparison or TypeScript generic.
  const tryReadJsxElement = () => {
    const savedPos = pos;
    const savedLine = line;
    const startLine = line;
    const embedded = [];

    const readJsxNode = () => {
      if (src[pos] !== '<') return false;
      advance(1); // '<'

      // Fragment <>...</>
      if (src[pos] === '>') {
        advance(1);
        return readJsxChildren('');
      }

      if (!isIdentStart(src[pos])) return false;
      const tagStart = pos;
      while (pos < len && (isIdentPart(src[pos]) || src[pos] === '.' || src[pos] === '-' || src[pos] === ':')) {
        advance(1);
      }
      const tagName = src.slice(tagStart, pos);

      // Parse JSX opening tag attributes
      while (pos < len) {
        skipWhitespaceAndComments();
        if (pos >= len) return false;
        if (src[pos] === '/' && src[pos + 1] === '>') {
          advance(2);
          return true; // self-closing
        }
        if (src[pos] === '>') {
          advance(1);
          return readJsxChildren(tagName);
        }
        if (src[pos] === '{') {
          advance(1);
          embedded.push(lexBlockUntilCloseBrace());
          continue;
        }
        if (isIdentStart(src[pos])) {
          while (pos < len && (isIdentPart(src[pos]) || src[pos] === '-' || src[pos] === ':')) {
            advance(1);
          }
          skipWhitespaceAndComments();
          if (src[pos] === '=') {
            advance(1);
            skipWhitespaceAndComments();
            if (src[pos] === '"' || src[pos] === "'") {
              readString(src[pos]);
            } else if (src[pos] === '{') {
              advance(1);
              embedded.push(lexBlockUntilCloseBrace());
            } else if (src[pos] === '<') {
              if (!readJsxNode()) return false;
            } else {
              return false;
            }
          }
          continue;
        }
        // Unexpected punctuation inside opening tag (e.g., TS generic `<T, U>` or `<T extends X>`)
        return false;
      }
      return false;
    };

    const readJsxChildren = (expectedTag) => {
      while (pos < len) {
        const ch = src[pos];
        if (ch === '{') {
          advance(1);
          embedded.push(lexBlockUntilCloseBrace());
          continue;
        }
        if (ch === '<') {
          if (src[pos + 1] === '/') {
            advance(2);
            skipWhitespaceAndComments();
            const closeStart = pos;
            while (pos < len && (isIdentPart(src[pos]) || src[pos] === '.' || src[pos] === '-' || src[pos] === ':')) {
              advance(1);
            }
            const closeTag = src.slice(closeStart, pos);
            skipWhitespaceAndComments();
            if (src[pos] !== '>') return false;
            advance(1);
            if (closeTag !== expectedTag) return false;
            return true;
          }
          if (src[pos + 1] === '>' || isIdentStart(src[pos + 1])) {
            if (!readJsxNode()) return false;
            continue;
          }
        }
        advance(1); // JSX text (apostrophes, quotes, slashes are plain text here)
      }
      return false;
    };

    if (!readJsxNode()) {
      pos = savedPos;
      line = savedLine;
      return null;
    }
    return { type: 'jsx_expr', embedded, line: startLine };
  };

  const lexTokens = (stopOnUnmatchedCloseBrace = false) => {
    const tokens = [];
    // Stack entries: 'brace' | 'template' | 'paren_expr' | 'paren_ctrl'
    const stack = [];

    const prevToken = () => (tokens.length > 0 ? tokens[tokens.length - 1] : null);

    const canStartRegex = () => {
      const prev = prevToken();
      if (!prev) return true;
      if (prev.type === 'keyword') return REGEX_BEFORE_KEYWORDS.has(prev.value);
      if (prev.type === 'template_head' || prev.type === 'template_middle') return true;
      if (prev.type === 'punct') {
        if (prev.value === ')' && prev.closedControlParen) return true;
        if (prev.value === '}') return true;
        return prev.value !== ')' && prev.value !== ']' && prev.value !== '++' && prev.value !== '--';
      }
      return false;
    };

    const canStartJsx = () => {
      if (!allowJsx) return false;
      const prev = prevToken();
      if (!prev) return true;
      if (prev.type === 'keyword') return JSX_BEFORE_KEYWORDS.has(prev.value);
      if (prev.type === 'template_head' || prev.type === 'template_middle') return true;
      if (prev.type === 'punct') {
        if (prev.value === ')' && prev.closedControlParen) return true;
        return (
          prev.value === '(' || prev.value === '[' || prev.value === '{' ||
          prev.value === ',' || prev.value === ';' || prev.value === ':' ||
          prev.value === '?' || prev.value === '=>' || prev.value === '=' ||
          prev.value === '&&' || prev.value === '||' || prev.value === '??' ||
          prev.value === '!'
        );
      }
      return false;
    };

    while (pos < len) {
      skipWhitespaceAndComments();
      if (pos >= len) break;

      const ch = src[pos];
      const tokLine = line;

      // Closing brace handling (for JSX `{...}` blocks and template `${...}`)
      if (ch === '}') {
        if (stack.length > 0 && stack[stack.length - 1] === 'template') {
          stack.pop();
          advance(1);
          const seg = readTemplateSegment(false);
          tokens.push(seg);
          if (seg.type === 'template_middle') stack.push('template');
          continue;
        }
        if (stopOnUnmatchedCloseBrace && (stack.length === 0 || stack[stack.length - 1] !== 'brace')) {
          advance(1); // consume the matching JSX `}`
          return tokens;
        }
        if (stack.length > 0 && stack[stack.length - 1] === 'brace') stack.pop();
        advance(1);
        tokens.push({ type: 'punct', value: '}', line: tokLine });
        continue;
      }

      if (ch === '{') {
        stack.push('brace');
        advance(1);
        tokens.push({ type: 'punct', value: '{', line: tokLine });
        continue;
      }

      if (ch === '(') {
        const prev = prevToken();
        const isCtrl = prev && prev.type === 'keyword' && CONTROL_PAREN_KEYWORDS.has(prev.value);
        stack.push(isCtrl ? 'paren_ctrl' : 'paren_expr');
        advance(1);
        tokens.push({ type: 'punct', value: '(', line: tokLine });
        continue;
      }

      if (ch === ')') {
        let closedControlParen = false;
        if (stack.length > 0 && (stack[stack.length - 1] === 'paren_ctrl' || stack[stack.length - 1] === 'paren_expr')) {
          closedControlParen = stack.pop() === 'paren_ctrl';
        }
        advance(1);
        tokens.push({ type: 'punct', value: ')', line: tokLine, closedControlParen });
        continue;
      }

      if (ch === '"' || ch === "'") {
        tokens.push(readString(ch));
        continue;
      }

      if (ch === '`') {
        advance(1);
        const seg = readTemplateSegment(true);
        tokens.push(seg);
        if (seg.type === 'template_head') stack.push('template');
        continue;
      }

      if (ch === '<' && (src[pos + 1] === '>' || isIdentStart(src[pos + 1])) && canStartJsx()) {
        const jsxTok = tryReadJsxElement();
        if (jsxTok) {
          tokens.push(jsxTok);
          continue;
        }
      }

      if (ch === '/' && canStartRegex()) {
        tokens.push(readRegex());
        continue;
      }

      // Numeric literal
      if ((ch >= '0' && ch <= '9') || (ch === '.' && src[pos + 1] >= '0' && src[pos + 1] <= '9')) {
        const start = pos;
        if (ch === '0' && (src[pos + 1] === 'x' || src[pos + 1] === 'X' || src[pos + 1] === 'b' || src[pos + 1] === 'B' || src[pos + 1] === 'o' || src[pos + 1] === 'O')) {
          advance(2);
          while (pos < len && /[0-9a-fA-F_]/.test(src[pos])) advance(1);
        } else {
          while (pos < len && ((src[pos] >= '0' && src[pos] <= '9') || src[pos] === '_')) advance(1);
          if (src[pos] === '.' && src[pos + 1] !== '.') {
            advance(1);
            while (pos < len && ((src[pos] >= '0' && src[pos] <= '9') || src[pos] === '_')) advance(1);
          }
          if (src[pos] === 'e' || src[pos] === 'E') {
            advance(1);
            if (src[pos] === '+' || src[pos] === '-') advance(1);
            while (pos < len && ((src[pos] >= '0' && src[pos] <= '9') || src[pos] === '_')) advance(1);
          }
        }
        if (src[pos] === 'n') advance(1);
        tokens.push({ type: 'number', value: src.slice(start, pos), line: tokLine });
        continue;
      }

      // Identifier or keyword
      if (isIdentStart(ch)) {
        const start = pos;
        while (pos < len && isIdentPart(src[pos])) advance(1);
        const value = src.slice(start, pos);
        const prev = prevToken();
        const isPropName = prev && prev.type === 'punct' && (prev.value === '.' || prev.value === '?.');
        tokens.push({
          type: !isPropName && KEYWORDS.has(value) ? 'keyword' : 'ident',
          value,
          line: tokLine,
        });
        continue;
      }

      // Multi-char punctuators (special-case `?.` not followed by digit, since `a?.5:1` is ternary)
      let matched = null;
      for (const p of MULTI_CHAR_PUNCTS) {
        if (src.startsWith(p, pos)) {
          if (p === '?.' && src[pos + 2] >= '0' && src[pos + 2] <= '9') continue;
          matched = p;
          break;
        }
      }
      if (matched) {
        advance(matched.length);
        tokens.push({ type: 'punct', value: matched, line: tokLine });
        continue;
      }

      advance(1);
      tokens.push({ type: 'punct', value: ch, line: tokLine });
    }

    return tokens;
  };

  const lexBlockUntilCloseBrace = () => lexTokens(true);

  return lexTokens(false);
}

/**
 * Recursive-descent AST/expression analyzer over tokenized JS/JSX.
 * Tracks lexical scopes, builder variables, builder-returning local functions,
 * parenthesized expressions, optional chaining, and computed property calls.
 */
export function findSupabaseBuilderCatchViolations(source, filename = '<snippet>') {
  const allowJsx = !/\.(mjs|cjs)$/.test(filename);
  const rootTokens = tokenizeSource(source, { allowJsx });
  const violations = [];

  const NONE = Object.freeze({
    isBuilder: false,
    identName: null,
    lastProp: null,
    chainRoot: null,
    lastMethod: null,
    storageRoot: false,
  });

  const makeScope = (parent = null) => ({
    parent,
    vars: new Map(), // name -> classification
    funcs: new Map(), // name -> { returnsBuilder: boolean, lastMethod: string }
  });

  const lookupVar = (scope, name) => {
    for (let s = scope; s; s = s.parent) {
      if (s.vars.has(name)) return s.vars.get(name);
    }
    return null;
  };

  const lookupFunc = (scope, name) => {
    for (let s = scope; s; s = s.parent) {
      if (s.funcs.has(name)) return s.funcs.get(name);
    }
    return null;
  };

  const assignVar = (scope, name, info) => {
    for (let s = scope; s; s = s.parent) {
      if (s.vars.has(name)) {
        s.vars.set(name, info);
        return;
      }
    }
    scope.vars.set(name, info);
  };

  const analyzeTokenStream = (tokens, initialScope, fnMeta = null) => {
    let i = 0;
    const n = tokens.length;

    const peek = (offset = 0) => (i + offset < n ? tokens[i + offset] : null);
    const next = () => (i < n ? tokens[i++] : null);
    const isPunct = (val, offset = 0) => {
      const t = peek(offset);
      return Boolean(t && t.type === 'punct' && t.value === val);
    };
    const isKeyword = (val, offset = 0) => {
      const t = peek(offset);
      return Boolean(t && t.type === 'keyword' && t.value === val);
    };
    const matchPunct = (val) => {
      if (isPunct(val)) { i++; return true; }
      return false;
    };
    const matchKeyword = (val) => {
      if (isKeyword(val)) { i++; return true; }
      return false;
    };

    const skipBalanced = (openVal, closeVal, scope) => {
      if (!matchPunct(openVal)) return;
      let depth = 1;
      while (i < n && depth > 0) {
        if (isPunct(openVal)) { depth++; i++; }
        else if (isPunct(closeVal)) { depth--; i++; }
        else {
          parseExpr(scope);
          if (i < n && !isPunct(openVal) && !isPunct(closeVal)) i++;
        }
      }
    };

    const parseFunctionBody = (outerScope, paramNames = []) => {
      const fnScope = makeScope(outerScope);
      for (const p of paramNames) fnScope.vars.set(p, NONE);
      const localFnMeta = { returnsBuilder: false, lastMethod: null };

      if (isPunct('{')) {
        parseBlock(fnScope, localFnMeta);
      } else {
        // Concise arrow function body
        const res = parseAssignExpr(fnScope, localFnMeta);
        if (res.isBuilder) {
          localFnMeta.returnsBuilder = true;
          localFnMeta.lastMethod = res.lastMethod || res.chainRoot;
        }
      }
      return localFnMeta;
    };

    const parseParamList = (scope) => {
      const names = [];
      if (!matchPunct('(')) return names;
      let depth = 1;
      while (i < n && depth > 0) {
        if (isPunct('(')) { depth++; i++; continue; }
        if (isPunct(')')) { depth--; i++; continue; }
        if (isPunct('{') || isPunct('[')) {
          // Destructured param: scan default values and collect identifiers
          const open = next().value;
          const close = open === '{' ? '}' : ']';
          let d = 1;
          while (i < n && d > 0) {
            if (isPunct(open)) { d++; i++; }
            else if (isPunct(close)) { d--; i++; }
            else if (isPunct('=')) {
              i++;
              parseAssignExpr(scope, null);
            } else {
              const t = next();
              if (t && t.type === 'ident') names.push(t.value);
            }
          }
          continue;
        }
        if (isPunct('=')) {
          i++;
          parseAssignExpr(scope, null);
          continue;
        }
        const t = next();
        if (t && t.type === 'ident') names.push(t.value);
      }
      return names;
    };

    // Detect whether `(` at current index begins an arrow function `(...) =>`
    const isArrowFunctionAhead = () => {
      if (!isPunct('(')) return false;
      let j = i + 1;
      let depth = 1;
      while (j < n && depth > 0) {
        const t = tokens[j];
        if (t.type === 'punct' && t.value === '(') depth++;
        else if (t.type === 'punct' && t.value === ')') depth--;
        j++;
      }
      if (depth !== 0) return false;
      // Optional TS return type `: Type` before `=>` is skipped only if simple; direct `=>` is standard JS
      return Boolean(j < n && tokens[j].type === 'punct' && tokens[j].value === '=>');
    };

    const parseBlock = (scope, activeFnMeta) => {
      if (!matchPunct('{')) return;
      const blockScope = makeScope(scope);
      while (i < n && !isPunct('}')) {
        const before = i;
        parseStatement(blockScope, activeFnMeta);
        if (i === before) i++; // guarantee progress on exotic syntax
      }
      matchPunct('}');
    };

    const parseVarDecl = (scope, activeFnMeta) => {
      next(); // const | let | var
      while (i < n) {
        let boundName = null;
        if (peek()?.type === 'ident') {
          boundName = next().value;
        } else if (isPunct('{') || isPunct('[')) {
          const open = next().value;
          const close = open === '{' ? '}' : ']';
          let d = 1;
          while (i < n && d > 0) {
            if (isPunct(open)) { d++; i++; }
            else if (isPunct(close)) { d--; i++; }
            else if (isPunct('=')) { i++; parseAssignExpr(scope, activeFnMeta); }
            else { i++; }
          }
        } else {
          break;
        }

        // Optional TS type annotation `: Foo` before `=`
        if (isPunct(':')) {
          i++;
          while (i < n && !isPunct('=') && !isPunct(',') && !isPunct(';')) i++;
        }

        if (matchPunct('=')) {
          const rhs = parseAssignExpr(scope, activeFnMeta);
          if (boundName) {
            scope.vars.set(boundName, rhs);
            if (rhs._fnMeta) {
              scope.funcs.set(boundName, rhs._fnMeta);
            }
          }
        } else if (boundName) {
          scope.vars.set(boundName, NONE);
        }

        if (!matchPunct(',')) break;
      }
      matchPunct(';');
    };

    const parseStatement = (scope, activeFnMeta) => {
      const t = peek();
      if (!t) return;

      if (matchPunct(';')) return;
      if (isPunct('{')) {
        parseBlock(scope, activeFnMeta);
        return;
      }

      if (isKeyword('const') || isKeyword('let') || isKeyword('var')) {
        parseVarDecl(scope, activeFnMeta);
        return;
      }

      if (isKeyword('async') && isKeyword('function', 1)) {
        next(); // async
      }
      if (isKeyword('function')) {
        next(); // function
        matchPunct('*');
        let fnName = null;
        if (peek()?.type === 'ident') fnName = next().value;
        const params = parseParamList(scope);
        const meta = parseFunctionBody(scope, params);
        if (fnName) scope.funcs.set(fnName, meta);
        return;
      }

      if (isKeyword('class')) {
        next();
        if (peek()?.type === 'ident') next();
        if (matchKeyword('extends')) parseAssignExpr(scope, activeFnMeta);
        if (isPunct('{')) parseClassBody(scope);
        return;
      }

      if (isKeyword('return')) {
        next();
        if (!isPunct(';') && !isPunct('}') && peek() && peek().line === t.line) {
          const val = parseExpr(scope, activeFnMeta);
          if (activeFnMeta && val.isBuilder) {
            activeFnMeta.returnsBuilder = true;
            activeFnMeta.lastMethod = val.lastMethod || val.chainRoot;
          }
        } else if (!isPunct(';') && !isPunct('}') && peek()) {
          // Check multiline return (e.g. `return (\n ... \n)`)
          if (isPunct('(')) {
            const val = parseExpr(scope, activeFnMeta);
            if (activeFnMeta && val.isBuilder) {
              activeFnMeta.returnsBuilder = true;
              activeFnMeta.lastMethod = val.lastMethod || val.chainRoot;
            }
          }
        }
        matchPunct(';');
        return;
      }

      if (isKeyword('if') || isKeyword('while') || isKeyword('with')) {
        next();
        if (matchPunct('(')) {
          parseExpr(scope, activeFnMeta);
          matchPunct(')');
        }
        parseStatement(scope, activeFnMeta);
        if (matchKeyword('else')) parseStatement(scope, activeFnMeta);
        return;
      }

      if (isKeyword('for')) {
        next();
        matchKeyword('await');
        const forScope = makeScope(scope);
        if (matchPunct('(')) {
          if (isKeyword('const') || isKeyword('let') || isKeyword('var')) {
            parseVarDecl(forScope, activeFnMeta);
          } else if (!isPunct(';')) {
            parseExpr(forScope, activeFnMeta);
            matchPunct(';');
          } else {
            matchPunct(';');
          }
          if (matchKeyword('of') || matchKeyword('in')) {
            parseExpr(forScope, activeFnMeta);
          } else {
            if (!isPunct(';') && !isPunct(')')) parseExpr(forScope, activeFnMeta);
            matchPunct(';');
            if (!isPunct(')')) parseExpr(forScope, activeFnMeta);
          }
          matchPunct(')');
        }
        parseStatement(forScope, activeFnMeta);
        return;
      }

      if (isKeyword('try')) {
        next();
        parseBlock(scope, activeFnMeta);
        if (matchKeyword('catch')) {
          const catchScope = makeScope(scope);
          if (isPunct('(')) {
            const params = parseParamList(catchScope);
            for (const p of params) catchScope.vars.set(p, NONE);
          }
          parseBlock(catchScope, activeFnMeta);
        }
        if (matchKeyword('finally')) {
          parseBlock(scope, activeFnMeta);
        }
        return;
      }

      if (isKeyword('switch')) {
        next();
        if (matchPunct('(')) {
          parseExpr(scope, activeFnMeta);
          matchPunct(')');
        }
        if (matchPunct('{')) {
          const swScope = makeScope(scope);
          while (i < n && !isPunct('}')) {
            if (matchKeyword('case')) {
              parseExpr(swScope, activeFnMeta);
              matchPunct(':');
            } else if (matchKeyword('default')) {
              matchPunct(':');
            } else {
              const before = i;
              parseStatement(swScope, activeFnMeta);
              if (i === before) i++;
            }
          }
          matchPunct('}');
        }
        return;
      }

      if (isKeyword('do')) {
        next();
        parseStatement(scope, activeFnMeta);
        if (matchKeyword('while') && matchPunct('(')) {
          parseExpr(scope, activeFnMeta);
          matchPunct(')');
        }
        matchPunct(';');
        return;
      }

      if (isKeyword('throw')) {
        next();
        parseExpr(scope, activeFnMeta);
        matchPunct(';');
        return;
      }

      if (isKeyword('export')) {
        next();
        if (matchKeyword('default')) {
          if (isKeyword('function') || (isKeyword('async') && isKeyword('function', 1)) || isKeyword('class')) {
            parseStatement(scope, activeFnMeta);
          } else {
            parseExpr(scope, activeFnMeta);
            matchPunct(';');
          }
          return;
        }
        if (isKeyword('const') || isKeyword('let') || isKeyword('var') || isKeyword('function') || isKeyword('class') || (isKeyword('async') && isKeyword('function', 1))) {
          parseStatement(scope, activeFnMeta);
          return;
        }
        // export { ... } / export * from '...'
        while (i < n && !isPunct(';') && !(peek().line > t.line && isKeyword('import'))) {
          if (isPunct('{')) skipBalanced('{', '}', scope);
          else i++;
        }
        matchPunct(';');
        return;
      }

      if (isKeyword('import')) {
        // Dynamic import('...') is an expression, not an import declaration
        if (isPunct('(', 1)) {
          parseExpr(scope, activeFnMeta);
          matchPunct(';');
          return;
        }
        next();
        while (i < n && !isPunct(';')) {
          const cur = peek();
          if (cur.type === 'string') { i++; break; }
          if (isPunct('{')) {
            let d = 1; i++;
            while (i < n && d > 0) {
              if (isPunct('{')) d++;
              else if (isPunct('}')) d--;
              i++;
            }
            continue;
          }
          i++;
        }
        matchPunct(';');
        return;
      }

      if (isKeyword('break') || isKeyword('continue') || isKeyword('debugger')) {
        next();
        if (peek()?.type === 'ident' && peek().line === t.line) next();
        matchPunct(';');
        return;
      }

      // Labeled statement `label: stmt`
      if (t.type === 'ident' && isPunct(':', 1)) {
        i += 2;
        parseStatement(scope, activeFnMeta);
        return;
      }

      parseExpr(scope, activeFnMeta);
      matchPunct(';');
    };

    const parseClassBody = (scope) => {
      if (!matchPunct('{')) return;
      while (i < n && !isPunct('}')) {
        if (matchPunct(';')) continue;
        while (isKeyword('static') || isKeyword('async') || (peek()?.type === 'ident' && (peek().value === 'get' || peek().value === 'set') && peek(1)?.type === 'ident')) {
          i++;
        }
        matchPunct('*');
        if (isPunct('[')) {
          next();
          parseExpr(scope, null);
          matchPunct(']');
        } else if (peek()?.type === 'ident' || peek()?.type === 'keyword' || peek()?.type === 'string') {
          i++;
        }
        if (isPunct('(')) {
          const params = parseParamList(scope);
          parseFunctionBody(scope, params);
        } else if (matchPunct('=')) {
          parseAssignExpr(scope, null);
          matchPunct(';');
        } else if (!isPunct('}')) {
          i++;
        }
      }
      matchPunct('}');
    };

    const parseExpr = (scope, activeFnMeta = null) => {
      let res = parseAssignExpr(scope, activeFnMeta);
      while (matchPunct(',')) {
        res = parseAssignExpr(scope, activeFnMeta);
      }
      return res;
    };

    const parseAssignExpr = (scope, activeFnMeta = null) => {
      // Arrow function: `async (params) => ...` or `(params) => ...` or `async x => ...` or `x => ...`
      if (isKeyword('async')) {
        if (peek(1)?.type === 'ident' && isPunct('=>', 2)) {
          next();
          const param = next().value;
          next(); // =>
          const meta = parseFunctionBody(scope, [param]);
          return { ...NONE, _fnMeta: meta };
        }
        if (isPunct('(', 1)) {
          const saved = i;
          next(); // async
          if (isArrowFunctionAhead()) {
            const params = parseParamList(scope);
            matchPunct('=>');
            const meta = parseFunctionBody(scope, params);
            return { ...NONE, _fnMeta: meta };
          }
          i = saved;
        }
      }

      if (peek()?.type === 'ident' && isPunct('=>', 1)) {
        const param = next().value;
        next(); // =>
        const meta = parseFunctionBody(scope, [param]);
        return { ...NONE, _fnMeta: meta };
      }

      if (isArrowFunctionAhead()) {
        const params = parseParamList(scope);
        matchPunct('=>');
        const meta = parseFunctionBody(scope, params);
        return { ...NONE, _fnMeta: meta };
      }

      const lhs = parseConditionalExpr(scope, activeFnMeta);
      if (isPunct('=')) {
        next();
        const rhs = parseAssignExpr(scope, activeFnMeta);
        if (lhs.identName && !lhs.hasMemberAccess) {
          assignVar(scope, lhs.identName, rhs);
          if (rhs._fnMeta) scope.funcs.set(lhs.identName, rhs._fnMeta);
        }
        return rhs;
      }
      if (
        isPunct('+=') || isPunct('-=') || isPunct('*=') || isPunct('/=') ||
        isPunct('%=') || isPunct('**=') || isPunct('&&=') || isPunct('||=') ||
        isPunct('??=') || isPunct('&=') || isPunct('|=') || isPunct('^=') ||
        isPunct('<<=') || isPunct('>>=') || isPunct('>>>=')
      ) {
        const op = next().value;
        const rhs = parseAssignExpr(scope, activeFnMeta);
        if (lhs.identName && !lhs.hasMemberAccess && (op === '??=' || op === '||=' || op === '&&=')) {
          const combined = rhs.isBuilder ? rhs : lhs;
          assignVar(scope, lhs.identName, combined);
          return combined;
        }
        return NONE;
      }
      return lhs;
    };

    const parseConditionalExpr = (scope, activeFnMeta) => {
      const testExpr = parseBinaryExpr(scope, activeFnMeta);
      if (!matchPunct('?')) return testExpr;
      const consequent = parseAssignExpr(scope, activeFnMeta);
      matchPunct(':');
      const alternate = parseAssignExpr(scope, activeFnMeta);
      if (consequent.isBuilder) return consequent;
      if (alternate.isBuilder) return alternate;
      return NONE;
    };

    const BINARY_OPS = new Set([
      '||', '&&', '??', '|', '^', '&', '==', '!=', '===', '!==',
      '<', '>', '<=', '>=', '+', '-', '*', '/', '%', '**', '<<', '>>', '>>>',
    ]);

    const parseBinaryExpr = (scope, activeFnMeta) => {
      let left = parseUnaryExpr(scope, activeFnMeta);
      while (i < n) {
        const t = peek();
        const isOp = (t.type === 'punct' && BINARY_OPS.has(t.value))
          || (t.type === 'keyword' && (t.value === 'in' || t.value === 'instanceof'));
        if (!isOp) break;
        const op = next().value;
        const right = parseUnaryExpr(scope, activeFnMeta);
        if (op === '||' || op === '??') {
          left = left.isBuilder ? left : (right.isBuilder ? right : NONE);
        } else if (op === '&&') {
          left = right.isBuilder ? right : NONE;
        } else {
          left = NONE;
        }
      }
      return left;
    };

    const parseUnaryExpr = (scope, activeFnMeta) => {
      if (matchKeyword('await')) {
        parseUnaryExpr(scope, activeFnMeta);
        return NONE;
      }
      if (matchKeyword('yield')) {
        matchPunct('*');
        if (!isPunct(';') && !isPunct(')') && !isPunct('}') && !isPunct(',')) {
          parseAssignExpr(scope, activeFnMeta);
        }
        return NONE;
      }
      if (
        isKeyword('typeof') || isKeyword('void') || isKeyword('delete') ||
        isPunct('!') || isPunct('~') || isPunct('+') || isPunct('-') ||
        isPunct('++') || isPunct('--')
      ) {
        next();
        parseUnaryExpr(scope, activeFnMeta);
        return NONE;
      }
      if (matchKeyword('new')) {
        // Handle `new.target`
        if (isPunct('.')) {
          next();
          if (peek()?.type === 'ident') next();
          return NONE;
        }
        parsePostfixExpr(scope, activeFnMeta);
        return NONE;
      }
      return parsePostfixExpr(scope, activeFnMeta);
    };

    const parsePostfixExpr = (scope, activeFnMeta) => {
      let cur = parsePrimaryExpr(scope, activeFnMeta);
      let pendingMember = null; // { obj, prop, optional, line }

      while (i < n) {
        // Optional or dot member access: `.prop` or `?.prop`
        if (isPunct('.') || (isPunct('?.') && !isPunct('(', 1) && !isPunct('[', 1))) {
          const optTok = next();
          const optional = optTok.value === '?.';
          const propTok = peek();
          let propName = null;
          if (propTok && (propTok.type === 'ident' || propTok.type === 'keyword')) {
            propName = next().value;
          }
          const isStorageAccess = propName === 'storage';
          pendingMember = {
            obj: cur,
            prop: propName,
            optional,
            line: propTok ? propTok.line : optTok.line,
          };
          cur = {
            ...NONE,
            hasMemberAccess: true,
            lastProp: propName,
            storageRoot: isStorageAccess,
          };
          continue;
        }

        // Computed member access: `[expr]` or `?.[expr]`
        if (isPunct('[') || (isPunct('?.') && isPunct('[', 1))) {
          const optTok = isPunct('?.') ? next() : null;
          const optional = Boolean(optTok);
          const bracketTok = next(); // '['
          let staticProp = null;
          if ((peek()?.type === 'string' || peek()?.type === 'template_no_sub') && isPunct(']', 1)) {
            staticProp = peek().value;
          }
          parseExpr(scope, activeFnMeta);
          matchPunct(']');
          pendingMember = staticProp !== null
            ? { obj: cur, prop: staticProp, optional, line: bracketTok.line }
            : null;
          cur = {
            ...NONE,
            hasMemberAccess: true,
            lastProp: staticProp,
            storageRoot: staticProp === 'storage',
          };
          continue;
        }

        // Call expression: `(args)` or `?.(args)`
        if (isPunct('(') || (isPunct('?.') && isPunct('(', 1))) {
          const callOptional = isPunct('?.');
          if (callOptional) next();
          const openParen = next(); // '('
          while (i < n && !isPunct(')')) {
            matchPunct('...');
            parseAssignExpr(scope, activeFnMeta);
            if (!matchPunct(',')) break;
          }
          matchPunct(')');

          const callLine = pendingMember ? pendingMember.line : openParen.line;

          if (pendingMember && pendingMember.prop) {
            const { obj, prop, optional } = pendingMember;
            const dot = optional || callOptional ? '?.' : '.';

            if (prop === 'catch' || prop === 'finally') {
              if (obj.isBuilder) {
                const prevName = obj.lastMethod || obj.chainRoot || 'query';
                violations.push({
                  file: filename,
                  line: callLine,
                  method: prop,
                  detail: `${filename}:${callLine} (.${prevName}()${dot}${prop}())`,
                });
              }
              cur = NONE;
            } else if (prop === 'then') {
              // Calling `.then()` on a PostgrestBuilder yields a native Promise
              cur = NONE;
            } else if (obj.identName === 'Promise') {
              // Promise.resolve / Promise.all / Promise.allSettled / Promise.race / Promise.any
              cur = NONE;
            } else if (prop === 'from') {
              const nonSupabase =
                (obj.identName && NON_SUPABASE_FROM_RECEIVERS.has(obj.identName)) ||
                obj.storageRoot ||
                obj.lastProp === 'storage';
              cur = nonSupabase
                ? NONE
                : { ...NONE, isBuilder: true, chainRoot: 'from', lastMethod: 'from' };
            } else if (prop === 'rpc') {
              cur = { ...NONE, isBuilder: true, chainRoot: 'rpc', lastMethod: 'rpc' };
            } else if (prop === 'schema') {
              cur = { ...NONE, isBuilder: true, chainRoot: 'schema', lastMethod: 'schema' };
            } else if (obj.isBuilder && POSTGREST_CHAIN_METHODS.has(prop)) {
              cur = { ...NONE, isBuilder: true, chainRoot: obj.chainRoot, lastMethod: prop };
            } else if (!obj.isBuilder && UNAMBIGUOUS_POSTGREST_METHODS.has(prop)) {
              cur = { ...NONE, isBuilder: true, chainRoot: prop, lastMethod: prop };
            } else {
              cur = NONE;
            }
          } else if (cur.identName) {
            const fnInfo = lookupFunc(scope, cur.identName);
            if (fnInfo?.returnsBuilder) {
              cur = { ...NONE, isBuilder: true, chainRoot: cur.identName, lastMethod: fnInfo.lastMethod || cur.identName };
            } else {
              cur = NONE;
            }
          } else {
            cur = NONE;
          }

          pendingMember = null;
          continue;
        }

        // Tagged template literal following expression
        if (peek()?.type === 'template_no_sub') {
          next();
          pendingMember = null;
          cur = NONE;
          continue;
        }
        if (peek()?.type === 'template_head') {
          parseTemplateLiteral(scope, activeFnMeta);
          pendingMember = null;
          cur = NONE;
          continue;
        }

        // Postfix ++ / --
        if (isPunct('++') || isPunct('--')) {
          next();
          pendingMember = null;
          cur = NONE;
          continue;
        }

        break;
      }

      return cur;
    };

    const parseTemplateLiteral = (scope, activeFnMeta) => {
      next(); // template_head
      while (i < n) {
        parseExpr(scope, activeFnMeta);
        const seg = peek();
        if (!seg) break;
        if (seg.type === 'template_middle') {
          next();
          continue;
        }
        if (seg.type === 'template_tail') {
          next();
          break;
        }
        break;
      }
      return NONE;
    };

    const parsePrimaryExpr = (scope, activeFnMeta) => {
      const t = peek();
      if (!t) return NONE;

      // Parenthesized expression preserves builder-ness: `(sb.from('x').select()).catch()`
      if (matchPunct('(')) {
        const inner = parseExpr(scope, activeFnMeta);
        matchPunct(')');
        return inner;
      }

      // JSX element with embedded `{ ... }` expressions
      if (t.type === 'jsx_expr') {
        next();
        for (const embeddedTokens of t.embedded) {
          analyzeTokenStream(embeddedTokens, scope, activeFnMeta);
        }
        return NONE;
      }

      // Template literal
      if (t.type === 'template_no_sub') {
        next();
        return NONE;
      }
      if (t.type === 'template_head') {
        return parseTemplateLiteral(scope, activeFnMeta);
      }

      // Array literal
      if (matchPunct('[')) {
        while (i < n && !isPunct(']')) {
          if (matchPunct(',')) continue;
          matchPunct('...');
          parseAssignExpr(scope, activeFnMeta);
          matchPunct(',');
        }
        matchPunct(']');
        return NONE;
      }

      // Object literal
      if (matchPunct('{')) {
        while (i < n && !isPunct('}')) {
          if (matchPunct('...')) {
            parseAssignExpr(scope, activeFnMeta);
            matchPunct(',');
            continue;
          }
          if (isKeyword('async') && peek(1) && !isPunct(':', 1) && !isPunct(',', 1) && !isPunct('}', 1)) {
            next();
          }
          matchPunct('*');
          if (isPunct('[')) {
            next();
            parseExpr(scope, activeFnMeta);
            matchPunct(']');
          } else if (peek()?.type === 'ident' || peek()?.type === 'keyword' || peek()?.type === 'string' || peek()?.type === 'number') {
            next();
          } else {
            break;
          }
          if (isPunct('(')) {
            const params = parseParamList(scope);
            parseFunctionBody(scope, params);
          } else if (matchPunct(':')) {
            parseAssignExpr(scope, activeFnMeta);
          }
          if (!matchPunct(',')) break;
        }
        matchPunct('}');
        return NONE;
      }

      // Function expression
      if (isKeyword('async') && isKeyword('function', 1)) next();
      if (matchKeyword('function')) {
        matchPunct('*');
        if (peek()?.type === 'ident') next();
        const params = parseParamList(scope);
        const meta = parseFunctionBody(scope, params);
        return { ...NONE, _fnMeta: meta };
      }

      // Class expression
      if (matchKeyword('class')) {
        if (peek()?.type === 'ident') next();
        if (matchKeyword('extends')) parseAssignExpr(scope, activeFnMeta);
        if (isPunct('{')) parseClassBody(scope);
        return NONE;
      }

      // Dynamic `import(specifier)`
      if (isKeyword('import')) {
        next();
        return NONE;
      }

      // Identifier lookup in lexical scope
      if (t.type === 'ident') {
        next();
        const bound = lookupVar(scope, t.value);
        if (bound && bound.isBuilder) {
          return { ...bound, identName: t.value, hasMemberAccess: false };
        }
        return { ...NONE, identName: t.value, hasMemberAccess: false };
      }

      // Literals & `this` / `super`
      if (
        t.type === 'string' || t.type === 'number' || t.type === 'regex' ||
        isKeyword('true') || isKeyword('false') || isKeyword('null') ||
        isKeyword('this') || isKeyword('super')
      ) {
        next();
        return NONE;
      }

      return NONE;
    };

    while (i < n) {
      const before = i;
      parseStatement(initialScope, fnMeta);
      if (i === before) i++;
    }
  };

  analyzeTokenStream(rootTokens, makeScope(null), null);
  return violations;
}

test('no file in commander-shared src/ or scripts/ chains .catch() or .finally() directly on a Supabase PostgREST query builder', () => {
  const files = [...walk(SRC_ROOT), ...walk(SCRIPTS_ROOT)];
  assert.ok(files.length > 100, `expected >100 JS/JSX files across src/ and scripts/, found ${files.length}`);

  const violations = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    const found = findSupabaseBuilderCatchViolations(src, rel);
    for (const v of found) violations.push(v.detail);
  }
  assert.deepEqual(
    violations,
    [],
    `Direct Supabase query-builder .catch()/.finally() calls throw TypeError at runtime: ${violations.join(', ')}`,
  );
});

test('AST/static detector catches ALL PostgREST v2 direct, parenthesized, optional-chained, multi-line, JSX, and variable-assigned .catch()/.finally() violations', () => {
  const positiveCases = [
    ['direct .from().select().catch()', `supabase.from('t').select('*').catch(() => {});`],
    ['direct .from().select().finally()', `supabase.from('t').select('*').finally(() => {});`],
    ['optional-chained ?.catch()', `supabase.from('t').select('*')?.catch(() => {});`],
    ['optional-chained ?.finally()', `supabase.from('t').select('*')?.finally(() => {});`],
    ['computed ["catch"]()', `supabase.from('t').select('*')['catch'](() => {});`],
    ['computed ["finally"]()', `supabase.from('t').select('*')["finally"](() => {});`],
    ['parenthesized builder expression', `(supabase.from('t').select('*')).catch(() => {});`],
    ['double-parenthesized builder expression', `((getSupabase().from('t').insert(row))).finally(() => {});`],
    ['variable-assigned builder', `const q = supabase.from('t').select('*'); q.catch(() => {});`],
    ['reassigned / chained variable builder', `let q = supabase.from('t').select('*'); q = q.eq('a', 1); q.finally(() => {});`],
    ['conditional block variable builder', `let q; if (ok) { q = supabase.from('t').select('*'); } q?.catch(() => {});`],
    ['ternary builder expression', `const q = flag ? supabase.from('a').select() : supabase.from('b').select(); q.catch(() => {});`],
    ['local builder-returning helper', `function buildQ() { return supabase.from('t').select('*'); } buildQ().catch(() => {});`],
    ['.schema().from() + PostgREST v2 likeAllOf/overrideTypes/setHeader', `supabase.schema('public').from('t').select('*').likeAllOf('name', ['%a%']).overrideTypes().setHeader('x-k', '1').catch(() => {});`],
    ['.rpc().single().catch()', `supabase.rpc('fn_x', { a: 1 }).single().catch(() => {});`],
    ['.upsert().maybeSingle().finally()', `supabase.from('t').upsert(row).maybeSingle().finally(() => {});`],
    ['.update().eq().catch()', `supabase.from('t').update({ a: 1 }).eq('id', 1).catch(() => {});`],
    ['.delete().eq().finally()', `supabase.from('t').delete().eq('id', 1).finally(() => {});`],
    ['untyped param calling unambiguous .maybeSingle().catch()', `function run(q) { return q.maybeSingle().catch(() => {}); }`],
    ['multi-line >35-line query with inline comments', [
      `const res = await supabase`,
      `  .from('commander_members')`,
      `  // comment 1`,
      `  /* block comment with .catch() inside */`,
      ...Array.from({ length: 36 }, (_, idx) => `  .eq('col_${idx}', ${idx}) // line ${idx}`),
      `  .maybeSingle()`,
      `  .catch(() => null);`,
    ].join('\n')],
    ['JSX embedded handler with apostrophe in sibling text', `export function C() { return <button onClick={() => supabase.from('t').select('*').catch(() => {})}>Club's Button</button>; }`],
    ['template literal interpolation containing builder .catch()', 'const s = `${supabase.from(\'t\').select(\'*\').catch(() => {})}`;'],
  ];

  for (const [label, snippet] of positiveCases) {
    const found = findSupabaseBuilderCatchViolations(snippet, 'fixture.jsx');
    assert.ok(found.length >= 1, `expected violation for case: ${label}\nsnippet: ${snippet}`);
  }
});

test('AST/static detector produces zero false positives on real Promises, .then().catch(), Storage, Auth, Array/Buffer.from, comments, and strings', () => {
  const negativeCases = [
    ['.then().catch() on PostgREST builder', `supabase.from('t').select('*').then((r) => r).catch(() => null);`],
    ['.then().finally() on PostgREST builder', `supabase.from('t').select('*').then((r) => r).finally(() => {});`],
    ['Promise.resolve(builder).catch()', `Promise.resolve(supabase.from('t').select('*')).catch(() => null);`],
    ['Promise.all([builder]).catch()', `Promise.all([supabase.from('t').select('*')]).catch(() => null);`],
    ['variable holding .then() Promise', `const p = supabase.from('t').select('*').then((r) => r); p.catch(() => null);`],
    ['reassigned variable converted to Promise', `let q = supabase.from('t').select('*'); q = Promise.resolve(q); q.catch(() => null);`],
    ['try/catch around await builder', `try { await supabase.from('t').select('*'); } catch (e) { console.warn(e); } finally { done(); }`],
    ['fetch().then().catch()', `fetch('/api/x').then((r) => r.json().catch(() => null)).catch(() => null);`],
    ['Array.from() and Buffer.from()', `const a = Array.from(items).filter(Boolean); const b = Buffer.from('abc', 'utf8');`],
    ['supabase.storage.from().download().catch()', `supabase.storage.from('avatars').download('a.png').catch(() => null);`],
    ['supabase.auth.signOut().catch()', `supabase.auth.signOut().catch(() => null);`],
    ['line comment mentioning builder .catch()', `// Never do supabase.from('t').select('*').catch(() => {})`],
    ['block comment mentioning builder .finally()', `/* supabase.rpc('x').finally(() => {}) */`],
    ['string literal mentioning builder .catch()', `const msg = "supabase.from('t').select('*').catch(() => {})";`],
    ['shadowed local variable inside inner block', `const q = supabase.from('t').select('*'); { const q = fetch('/x'); q.catch(() => null); }`],
    ['JSX text with apostrophe + safe fetch .catch()', `export function C() { return <div onClick={() => fetch('/api').catch(() => null)}>Club's Panel / View</div>; }`],
  ];

  for (const [label, snippet] of negativeCases) {
    const found = findSupabaseBuilderCatchViolations(snippet, 'fixture.jsx');
    assert.deepEqual(found, [], `unexpected false positive for case: ${label}\nfound: ${JSON.stringify(found)}`);
  }
});

test('AST/static detector preserves lexical/parser sync to EOF across complex real JSX and JS files', () => {
  const realFiles = [
    'src/components/commander/shared/CommanderLayout.jsx',
    'src/components/commander/members/MemberDetailPanel.jsx',
    'src/components/commander/members/AddMemberModal.jsx',
    'src/components/commander/admin/ArenaLedger.jsx',
    'src/lib/gates/premiumFeatureGate.js',
  ];
  for (const rel of realFiles) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const withCanary = `${src}\n;supabase.from('canary_eof_check').select('*').catch(() => {});\n`;
    const found = findSupabaseBuilderCatchViolations(withCanary, rel);
    assert.equal(found.length, 1, `expected EOF canary to be caught in ${rel}, got ${JSON.stringify(found)}`);
  }
});

test('runtime proof: PostgREST query builders are thenables without .catch() or .finally()', async () => {
  let supabaseJs = null;
  try {
    supabaseJs = await import('@supabase/supabase-js');
  } catch {
    supabaseJs = null;
  }

  if (supabaseJs && typeof supabaseJs.createClient === 'function') {
    const client = supabaseJs.createClient('https://example.supabase.co', 'public-anon-key-placeholder');
    const queryBuilder = client.from('commander_members').select('id').eq('id', '1').maybeSingle();
    assert.equal(typeof queryBuilder.then, 'function');
    assert.equal(typeof queryBuilder.catch, 'undefined');
    assert.equal(typeof queryBuilder.finally, 'undefined');
    assert.throws(() => queryBuilder.catch(() => {}), TypeError);
    assert.throws(() => queryBuilder.finally(() => {}), TypeError);

    const rpcBuilder = client.rpc('fn_test', {});
    assert.equal(typeof rpcBuilder.then, 'function');
    assert.equal(typeof rpcBuilder.catch, 'undefined');
    assert.equal(typeof rpcBuilder.finally, 'undefined');
    assert.throws(() => rpcBuilder.catch(() => {}), TypeError);
    assert.throws(() => rpcBuilder.finally(() => {}), TypeError);
    return;
  }

  // Dependency-free CI fallback: verify peerDependency contract and prove why
  // a PostgrestBuilder-shaped thenable (`.then` only) throws on `.catch`/`.finally`.
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.peerDependencies?.['@supabase/supabase-js'], '@supabase/supabase-js must remain declared in peerDependencies');

  const thenableBuilder = {
    then(onFulfilled, onRejected) {
      return Promise.resolve({ data: null, error: null }).then(onFulfilled, onRejected);
    },
  };
  assert.equal(typeof thenableBuilder.then, 'function');
  assert.equal(typeof thenableBuilder.catch, 'undefined');
  assert.equal(typeof thenableBuilder.finally, 'undefined');
  assert.throws(() => thenableBuilder.catch(() => {}), TypeError);
  assert.throws(() => thenableBuilder.finally(() => {}), TypeError);
  const safeResult = await Promise.resolve(thenableBuilder).catch(() => 'fallback');
  assert.deepEqual(safeResult, { data: null, error: null });
});

test('MemberDetailPanel forwards verified staff PIN override headers and body and aligns desk/manager roles with server', () => {
  const panelSrc = fs.readFileSync(path.join(SRC_ROOT, 'components/commander/members/MemberDetailPanel.jsx'), 'utf8');
  assert.match(panelSrc, /purpose:\s*'override'/);
  assert.match(panelSrc, /override_staff_session:\s*pinData\.staff\?\.sig \? pinData\.staff : undefined/);
  assert.match(panelSrc, /putHeaders\['x-staff-override'\] = JSON\.stringify\(pinData\.staff\)/);
  assert.match(panelSrc, /CASHIER_VIEW_ROLES = \['owner', 'manager', 'admin', 'gm', 'dualrate', 'floor', 'cashier'\]/);
  assert.match(panelSrc, /MANAGER_ROLES = \['owner', 'manager', 'admin'\]/);
});
