import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { finished, pipeline } from "node:stream/promises";
import { parse } from "csv-parse";
import { parse as parseText } from "csv-parse/sync";
import { CSV_READ_OPTIONS, ERROR_CODE_COLUMN, ERROR_MESSAGE_COLUMN, HEADER_BYTES, ROW_NUMBER_COLUMN } from "../constants/imports.js";
import type { FailedRowsWriter, RowReader } from "../types.js";

// Reading an uploaded CSV a piece at a time, and writing the rows that
// failed. Neither ever holds the whole file: a million rows take the same
// memory as ten.

// A failed-rows file this app wrote puts the row's number before its own
// columns (at least one) and the refusal after them. Those three are dropped
// on the way in, so the file can be fixed and imported again as it is.
const isFailedRowsHeader = (header: string[]): boolean =>
  header.length > 3 && header[0] === ROW_NUMBER_COLUMN && header.at(-2) === ERROR_CODE_COLUMN && header.at(-1) === ERROR_MESSAGE_COLUMN;

const ownCellsFor = (header: string[]): ((cells: string[]) => string[]) =>
  isFailedRowsHeader(header) ? (cells) => cells.slice(1, -2) : (cells) => cells;

// The first row: the column names. Only the start of the file is read.
const headerOf = async (file: string): Promise<string[]> => {
  const pieces: Buffer[] = [];
  for await (const piece of createReadStream(file, { start: 0, end: HEADER_BYTES - 1 })) pieces.push(piece);
  const [header = []] = parseText(Buffer.concat(pieces), { ...CSV_READ_OPTIONS, to: 1 });
  return ownCellsFor(header)(header);
};

// How many rows follow the header, in one pass that keeps none of them.
const countRows = async (file: string, signal: AbortSignal): Promise<number> => {
  const parser = parse(CSV_READ_OPTIONS);
  parser.resume();
  await pipeline(createReadStream(file), parser, { signal });
  return Math.max(parser.info.records - 1, 0);
};

// Hands read the file's rows after the header, one at a time and only as fast
// as it asks for them, so the file is read in pieces as the rows are sent.
// Several senders can ask at once; each row goes to exactly one of them.
const withRows = async (file: string, read: (nextRow: RowReader) => Promise<void>): Promise<void> => {
  await pipeline(createReadStream(file), parse(CSV_READ_OPTIONS), async (records: AsyncIterable<string[]>) => {
    const rows = records[Symbol.asyncIterator]();
    const header = await rows.next();
    const ownCellsOf = ownCellsFor(header.done ? [] : header.value);
    let numbered = 0;
    const nextRow: RowReader = async () => {
      const next = await rows.next();
      if (next.done) return null;
      numbered += 1;
      return { number: numbered, cells: ownCellsOf(next.value) };
    };
    try {
      await read(nextRow);
    } finally {
      // Ends the read when it stopped before the last row, as a stopped import does.
      await rows.return?.();
    }
  });
};

// One CSV line: a value with a comma, a quote or a line break is quoted, its quotes doubled.
const csvLineOf = (cells: string[]): string => `${cells.map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell)).join(",")}\n`;

// The failed rows, written to disk as they happen: each one's number, its
// own columns as uploaded, and the code and words of what refused it.
const openFailedRows = async (file: string, columns: string[]): Promise<FailedRowsWriter> => {
  const output = createWriteStream(file);
  await once(output, "open");
  let writeFailure: Error | null = null;
  // Kept so a disk that fills up fails this import, not the whole server.
  output.on("error", (error) => {
    writeFailure = error;
  });
  const write = async (cells: string[]): Promise<void> => {
    if (writeFailure) throw writeFailure;
    if (!output.write(csvLineOf(cells))) await once(output, "drain");
  };
  await write([ROW_NUMBER_COLUMN, ...columns, ERROR_CODE_COLUMN, ERROR_MESSAGE_COLUMN]);
  return {
    add: (row, refusal) => write([String(row.number), ...row.cells, refusal.code, refusal.message]),
    close: async () => {
      output.end();
      await finished(output);
    },
  };
};

export { countRows, headerOf, openFailedRows, withRows };
