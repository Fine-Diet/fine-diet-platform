/**
 * Evaluates the planning workbook's own formulas.
 * The grammar is the subset those formulas use. IF and IFERROR are lazy.
 * An error inside OR or a comparison stays an error, matching the spreadsheet
 * behavior that made an unwrapped validation miss BLOCKED.
 */

export interface EvalCell {
  ref: string;
  text?: string;
  number?: number;
  bool?: boolean;
  formula?: string;
}

export interface EvalSheet {
  name: string;
  cells: EvalCell[];
}

export class SheetError {
  constructor(readonly code: string) {}
}

export type CellValue = number | string | boolean | null | SheetError;

interface RefToken {
  t: 'ref';
  sheet?: string;
  cell: string;
}
interface RangeToken {
  t: 'range';
  sheet?: string;
  start: string;
  end: string;
}
type Token =
  | { t: 'num'; n: number }
  | { t: 'str'; s: string }
  | { t: 'id'; s: string }
  | { t: 'op'; s: string }
  | { t: 'lp' }
  | { t: 'rp' }
  | { t: 'comma' }
  | RefToken
  | RangeToken;

type Expr =
  | { k: 'num'; n: number }
  | { k: 'str'; s: string }
  | { k: 'bool'; v: boolean }
  | { k: 'ref'; sheet?: string; cell: string }
  | { k: 'range'; sheet?: string; start: string; end: string }
  | { k: 'un'; op: string; a: Expr }
  | { k: 'bin'; op: string; a: Expr; b: Expr }
  | { k: 'call'; name: string; args: Expr[] };

const CELL = /^\$?[A-Z]+\$?\d+$/;

function normalizeRef(ref: string): string {
  return ref.replace(/\$/g, '');
}

function tokenize(input: string): Token[] {
  const source = input;
  let index = 0;
  const tokens: Token[] = [];

  function readRef(): string {
    const start = index;
    if (source[index] === '$') index += 1;
    while (/[A-Za-z]/.test(source[index] ?? '')) index += 1;
    if (source[index] === '$') index += 1;
    while (/\d/.test(source[index] ?? '')) index += 1;
    const ref = source.slice(start, index).toUpperCase();
    if (!CELL.test(ref)) throw new Error(`Not a cell reference: ${ref}`);
    return normalizeRef(ref);
  }

  while (index < source.length) {
    const char = source[index];
    if (char === ' ') {
      index += 1;
      continue;
    }
    if (char === '(') {
      tokens.push({ t: 'lp' });
      index += 1;
      continue;
    }
    if (char === ')') {
      tokens.push({ t: 'rp' });
      index += 1;
      continue;
    }
    if (char === ',') {
      tokens.push({ t: 'comma' });
      index += 1;
      continue;
    }
    if (char === '"') {
      index += 1;
      let text = '';
      while (index < source.length && source[index] !== '"') {
        text += source[index];
        index += 1;
      }
      index += 1;
      tokens.push({ t: 'str', s: text });
      continue;
    }
    if (char === "'") {
      index += 1;
      let name = '';
      while (index < source.length && source[index] !== "'") {
        name += source[index];
        index += 1;
      }
      index += 1;
      if (source[index] !== '!') throw new Error(`Missing ! after ${name}`);
      index += 1;
      const start = readRef();
      if (source[index] === ':') {
        index += 1;
        tokens.push({ t: 'range', sheet: name, start, end: readRef() });
      } else {
        tokens.push({ t: 'ref', sheet: name, cell: start });
      }
      continue;
    }
    const two = source.slice(index, index + 2);
    if (two === '<>' || two === '<=' || two === '>=') {
      tokens.push({ t: 'op', s: two });
      index += 2;
      continue;
    }
    if ('+-*/^&=<>'.includes(char)) {
      tokens.push({ t: 'op', s: char });
      index += 1;
      continue;
    }
    if (/\d/.test(char) || (char === '.' && /\d/.test(source[index + 1] ?? ''))) {
      const start = index;
      index += 1;
      while (/[\d.]/.test(source[index] ?? '')) index += 1;
      tokens.push({ t: 'num', n: Number(source.slice(start, index)) });
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const start = index;
      index += 1;
      while (/[A-Za-z0-9_.]/.test(source[index] ?? '')) index += 1;
      const word = source.slice(start, index);
      if (source[index] === '!') {
        index += 1;
        const cell = readRef();
        if (source[index] === ':') {
          index += 1;
          tokens.push({ t: 'range', sheet: word, start: cell, end: readRef() });
        } else {
          tokens.push({ t: 'ref', sheet: word, cell });
        }
        continue;
      }
      if (CELL.test(word.toUpperCase()) && source[index] !== '(') {
        const cell = normalizeRef(word.toUpperCase());
        if (source[index] === ':') {
          index += 1;
          tokens.push({ t: 'range', start: cell, end: readRef() });
        } else {
          tokens.push({ t: 'ref', cell });
        }
        continue;
      }
      tokens.push({ t: 'id', s: word.toUpperCase() });
      continue;
    }
    throw new Error(`Cannot read formula at ${source.slice(index, index + 12)}`);
  }
  return tokens;
}

class Parser {
  private index = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): Expr {
    const expr = this.comparison();
    if (this.index !== this.tokens.length) throw new Error('Unused formula tokens');
    return expr;
  }

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private take(): Token {
    const token = this.tokens[this.index];
    this.index += 1;
    return token;
  }

  private comparison(): Expr {
    let left = this.addition();
    while (this.peek()?.t === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes((this.peek() as { s: string }).s)) {
      const op = (this.take() as { s: string }).s;
      left = { k: 'bin', op, a: left, b: this.addition() };
    }
    return left;
  }

  private addition(): Expr {
    let left = this.product();
    while (this.peek()?.t === 'op' && ['+', '-'].includes((this.peek() as { s: string }).s)) {
      const op = (this.take() as { s: string }).s;
      left = { k: 'bin', op, a: left, b: this.product() };
    }
    return left;
  }

  private product(): Expr {
    let left = this.power();
    while (this.peek()?.t === 'op' && ['*', '/'].includes((this.peek() as { s: string }).s)) {
      const op = (this.take() as { s: string }).s;
      left = { k: 'bin', op, a: left, b: this.power() };
    }
    return left;
  }

  private power(): Expr {
    const left = this.unary();
    if (this.peek()?.t === 'op' && (this.peek() as { s: string }).s === '^') {
      this.take();
      return { k: 'bin', op: '^', a: left, b: this.unary() };
    }
    return left;
  }

  private unary(): Expr {
    if (this.peek()?.t === 'op' && (this.peek() as { s: string }).s === '-') {
      this.take();
      return { k: 'un', op: '-', a: this.unary() };
    }
    return this.primary();
  }

  private primary(): Expr {
    const token = this.take();
    if (!token) throw new Error('Formula ended early');
    if (token.t === 'num') return { k: 'num', n: token.n };
    if (token.t === 'str') return { k: 'str', s: token.s };
    if (token.t === 'ref') return { k: 'ref', sheet: token.sheet, cell: token.cell };
    if (token.t === 'range') return { k: 'range', sheet: token.sheet, start: token.start, end: token.end };
    if (token.t === 'id' && (token.s === 'TRUE' || token.s === 'FALSE')) return { k: 'bool', v: token.s === 'TRUE' };
    if (token.t === 'id') {
      if (this.peek()?.t !== 'lp') throw new Error(`Expected ( after ${token.s}`);
      this.take();
      const args: Expr[] = [];
      if (this.peek()?.t !== 'rp') {
        args.push(this.comparison());
        while (this.peek()?.t === 'comma') {
          this.take();
          args.push(this.comparison());
        }
      }
      if (this.peek()?.t !== 'rp') throw new Error(`Expected ) after ${token.s}`);
      this.take();
      return { k: 'call', name: token.s, args };
    }
    if (token.t === 'lp') {
      const inner = this.comparison();
      if (this.peek()?.t !== 'rp') throw new Error('Expected )');
      this.take();
      return inner;
    }
    throw new Error(`Unexpected ${token.t}`);
  }
}

function columnRow(ref: string): { column: string; row: number } {
  const match = ref.match(/^([A-Z]+)(\d+)$/);
  if (!match) throw new Error(`Bad ref ${ref}`);
  return { column: match[1], row: Number(match[2]) };
}

function expand(start: string, end: string): string[] {
  const from = columnRow(start);
  const to = columnRow(end);
  if (from.column !== to.column) throw new Error(`Range ${start}:${end} spans columns`);
  const refs: string[] = [];
  const low = Math.min(from.row, to.row);
  const high = Math.max(from.row, to.row);
  for (let row = low; row <= high; row += 1) refs.push(`${from.column}${row}`);
  return refs;
}

export function evaluateWorkbook(sheets: EvalSheet[]): (sheet: string, ref: string) => CellValue {
  const grid = new Map<string, EvalCell>();
  for (const sheet of sheets) {
    for (const cell of sheet.cells) grid.set(`${sheet.name}!${cell.ref}`, cell);
  }
  const cache = new Map<string, CellValue>();
  const stack = new Set<string>();

  function fail(code: string): SheetError {
    return new SheetError(code);
  }

  function isError(value: CellValue): value is SheetError {
    return value instanceof SheetError;
  }

  function numberOf(value: CellValue): number | SheetError {
    if (isError(value)) return value;
    if (typeof value === 'number') return value;
    if (value === null || value === '') return 0;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return fail('#VALUE!');
  }

  function truth(value: CellValue): boolean | SheetError {
    if (isError(value)) return value;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    return fail('#VALUE!');
  }

  function same(left: CellValue, right: CellValue): boolean | SheetError {
    if (isError(left)) return left;
    if (isError(right)) return right;
    if (left === null) return right === null || right === '' || right === 0;
    if (right === null) return left === '' || left === 0;
    return left === right;
  }

  function evalExpr(expr: Expr, sheet: string): CellValue {
    if (expr.k === 'num') return expr.n;
    if (expr.k === 'str') return expr.s;
    if (expr.k === 'bool') return expr.v;
    if (expr.k === 'ref') return cell(expr.sheet ?? sheet, expr.cell);
    if (expr.k === 'range') return fail('#VALUE!');
    if (expr.k === 'un') {
      const value = numberOf(evalExpr(expr.a, sheet));
      if (isError(value)) return value;
      return -value;
    }
    if (expr.k === 'bin') {
      if (expr.op === '&') {
        const left = evalExpr(expr.a, sheet);
        const right = evalExpr(expr.b, sheet);
        if (isError(left)) return left;
        if (isError(right)) return right;
        return `${left ?? ''}${right ?? ''}`;
      }
      const left = evalExpr(expr.a, sheet);
      const right = evalExpr(expr.b, sheet);
      if ('=<>'.includes(expr.op[0]) || expr.op === '<=') {
        if (expr.op === '=') {
          const equal = same(left, right);
          return equal;
        }
        if (expr.op === '<>') {
          const equal = same(left, right);
          if (isError(equal)) return equal;
          return !equal;
        }
        const a = numberOf(left);
        const b = numberOf(right);
        if (isError(a)) return a;
        if (isError(b)) return b;
        if (expr.op === '<') return a < b;
        if (expr.op === '>') return a > b;
        if (expr.op === '<=') return a <= b;
        return a >= b;
      }
      const a = numberOf(left);
      const b = numberOf(right);
      if (isError(a)) return a;
      if (isError(b)) return b;
      if (expr.op === '+') return a + b;
      if (expr.op === '-') return a - b;
      if (expr.op === '*') return a * b;
      if (expr.op === '/') return b === 0 ? fail('#DIV/0!') : a / b;
      return a ** b;
    }
    return call(expr.name, expr.args, sheet);
  }

  function valuesOf(expr: Expr, sheet: string): CellValue[] | SheetError {
    if (expr.k !== 'range') return fail('#VALUE!');
    return expand(expr.start, expr.end).map((ref) => cell(expr.sheet ?? sheet, ref));
  }

  function call(name: string, args: Expr[], sheet: string): CellValue {
    if (name === 'IF') {
      const condition = truth(evalExpr(args[0], sheet));
      if (isError(condition)) return condition;
      return evalExpr(condition ? args[1] : args[2], sheet);
    }
    if (name === 'IFERROR') {
      const value = evalExpr(args[0], sheet);
      return isError(value) ? evalExpr(args[1], sheet) : value;
    }
    if (name === 'ISNUMBER') {
      const value = evalExpr(args[0], sheet);
      if (isError(value)) return false;
      return typeof value === 'number';
    }
    if (name === 'NOT') {
      const value = truth(evalExpr(args[0], sheet));
      if (isError(value)) return value;
      return !value;
    }
    if (name === 'OR' || name === 'AND') {
      const bits: boolean[] = [];
      for (const arg of args) {
        const value = truth(evalExpr(arg, sheet));
        if (isError(value)) return value;
        bits.push(value);
      }
      return name === 'OR' ? bits.some(Boolean) : bits.every(Boolean);
    }
    if (name === 'ROUND') {
      const value = numberOf(evalExpr(args[0], sheet));
      const digits = numberOf(evalExpr(args[1], sheet));
      if (isError(value)) return value;
      if (isError(digits)) return digits;
      const factor = 10 ** digits;
      return Math.round(value * factor) / factor;
    }
    if (name === 'INT') {
      const value = numberOf(evalExpr(args[0], sheet));
      if (isError(value)) return value;
      return Math.floor(value);
    }
    if (name === 'POWER') {
      const base = numberOf(evalExpr(args[0], sheet));
      const exponent = numberOf(evalExpr(args[1], sheet));
      if (isError(base)) return base;
      if (isError(exponent)) return exponent;
      return base ** exponent;
    }
    if (name === 'COUNTIF' || name === 'SUMIF') {
      const range = valuesOf(args[0], sheet);
      if (isError(range)) return range;
      const criteria = evalExpr(args[1], sheet);
      if (isError(criteria)) return criteria;
      const sums = name === 'SUMIF' ? valuesOf(args[2], sheet) : range;
      if (isError(sums)) return sums;
      let total = 0;
      range.forEach((value, position) => {
        if (isError(value)) return;
        const matched = same(value, criteria);
        if (matched === true) {
          if (name === 'COUNTIF') total += 1;
          else {
            const amount = sums[position];
            if (typeof amount === 'number') total += amount;
          }
        }
      });
      return total;
    }
    return fail('#NAME?');
  }

  function cell(sheet: string, ref: string): CellValue {
    const key = `${sheet}!${normalizeRef(ref)}`;
    if (cache.has(key)) return cache.get(key) as CellValue;
    if (stack.has(key)) return fail('#REF!');
    const entry = grid.get(key);
    if (!entry) {
      cache.set(key, null);
      return null;
    }
    stack.add(key);
    let value: CellValue;
    try {
      if (entry.formula) value = evalExpr(new Parser(tokenize(entry.formula)).parse(), sheet);
      else if (entry.number != null) value = entry.number;
      else if (entry.bool != null) value = entry.bool;
      else if (entry.text != null) value = entry.text;
      else value = null;
    } catch (error) {
      value = fail(error instanceof Error ? error.message : '#VALUE!');
    }
    stack.delete(key);
    cache.set(key, value);
    return value;
  }

  return cell;
}
