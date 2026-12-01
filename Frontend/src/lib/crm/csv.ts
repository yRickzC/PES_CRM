type CsvRow = { line: number; cells: string[] };
export type CsvTable = { headers: string[]; rows: CsvRow[] };

const delimiters = [",", ";", "\t"] as const;
type Delimiter = typeof delimiters[number];

function detectDelimiter(source: string): Delimiter {
  const counts: Record<Delimiter, number> = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const character of source.trimStart()) {
    if (character === '"') quoted = !quoted;
    else if (!quoted) {
      if (character === "\n") break;
      if (character === "," || character === ";" || character === "\t") counts[character]++;
    }
  }
  return delimiters.reduce((best, candidate) => counts[candidate] > counts[best] ? candidate : best);
}

function parseRows(source: string, delimiter: Delimiter, firstLine: number): CsvRow[] {
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let value = "";
  let line = firstLine;
  let start = line;
  let state: "plain" | "quoted" | "closed" = "plain";
  const endCell = () => {
    cells.push(value.trim());
    value = "";
    state = "plain";
  };
  const endRow = () => {
    endCell();
    if (cells.some(Boolean)) rows.push({ line: start, cells });
    cells = [];
    start = ++line;
  };

  for (let index = 0; index < source.length; index++) {
    const character = source[index]!;
    if (state === "quoted") {
      if (character === '"' && source[index + 1] === '"') {
        value += '"';
        index++;
      } else if (character === '"') {
        state = "closed";
      } else {
        value += character;
        if (character === "\n") line++;
      }
    } else if (character === delimiter) {
      endCell();
    } else if (character === "\n") {
      endRow();
    } else if (character === '"' && state === "plain" && !value.trim()) {
      value = "";
      state = "quoted";
    } else if (character === '"' || (state === "closed" && character.trim())) {
      throw new Error("Aspas inválidas no registro da linha " + start + ".");
    } else if (state === "plain") {
      value += character;
    }
  }
  if (state === "quoted") throw new Error("Aspas sem fechamento no registro da linha " + start + ".");
  endRow();
  return rows;
}

export function parseCsv(text: string, emptyMessage: string): CsvTable {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const separatorHint = /^sep=([,;\t])(?:\n|$)/i.exec(normalized);
  const source = separatorHint ? normalized.slice(separatorHint[0].length) : normalized;
  const delimiter = separatorHint ? separatorHint[1] as Delimiter : detectDelimiter(source);
  const [header, ...rows] = parseRows(source, delimiter, separatorHint ? 2 : 1);
  if (!header || header.cells.length < 2) {
    throw new Error("O CSV precisa de um cabeçalho com pelo menos duas colunas.");
  }
  if (!rows.length) throw new Error(emptyMessage);
  return { headers: header.cells, rows };
}

export function csvDate(value: string): string | undefined {
  if (!value) return "";
  const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const iso = br ? br[3] + "-" + br[2]!.padStart(2, "0") + "-" + br[1]!.padStart(2, "0") : value;
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(iso)) return undefined;
  const date = new Date(iso + "T00:00:00Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : undefined;
}

export function decodeCsv(contents: ArrayBuffer): string {
  const signature = new Uint8Array(contents, 0, Math.min(2, contents.byteLength));
  if (signature[0] === 0xff && signature[1] === 0xfe) return new TextDecoder("utf-16le").decode(contents);
  if (signature[0] === 0xfe && signature[1] === 0xff) return new TextDecoder("utf-16be").decode(contents);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(contents);
  } catch {
    return new TextDecoder("windows-1252").decode(contents);
  }
}
