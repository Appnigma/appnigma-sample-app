import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { IMPORT_CONCURRENCY, IMPORT_DIRECTORY, MAX_IMPORT_ROWS, RATE_SETTLE_MS, RUNNING_IMPORT_STATES } from "../constants/imports.js";
import { errorAnswerOf } from "../errors.js";
import type { FailedRowsFile, FailedRowsWriter, ImportJob, ImportProgress, NewImport, NumberedRow, RowReader, RowsSender } from "../types.js";
import { countRows, openFailedRows, withRows } from "./csv-rows.js";

// The import job: an uploaded CSV's rows, sent through the SDK a few calls at
// a time, CRM contacts up to a hundred to a call and everything else one. It
// counts the rows first, so the page can say how many are left, then sends
// them as they are read from disk. A rate-limit answer holds every sender off
// for as long as it says; any other refusal is written to a failed-rows file
// and the next row goes on. Each workspace has one import at
// a time, kept in memory here: your product would keep it in its own
// database and queue.

const imports = new Map<string, ImportJob>();

const isRunning = (job: ImportJob): boolean => RUNNING_IMPORT_STATES.includes(job.state);

const removeFilesOf = async (job: ImportJob): Promise<void> => {
  await Promise.all([rm(job.uploadPath, { force: true }), rm(job.failedRowsPath, { force: true })]);
};

// What an earlier run of the server left is of no use, so the folder starts empty.
const clearImportFiles = async (): Promise<void> => {
  await rm(IMPORT_DIRECTORY, { recursive: true, force: true });
  await mkdir(IMPORT_DIRECTORY, { recursive: true });
};

// Holds the workspace's one import for a new upload: null while another is
// still running. One that has ended makes way, its files with it.
const reserveImport = async (details: NewImport): Promise<ImportJob | null> => {
  const earlier = imports.get(details.endCustomerId);
  if (earlier && isRunning(earlier)) return null;
  const fileStem = path.join(IMPORT_DIRECTORY, randomUUID());
  const job: ImportJob = {
    ...details,
    uploadPath: `${fileStem}.csv`,
    failedRowsPath: `${fileStem}-failed-rows.csv`,
    state: "uploading",
    totalRows: null,
    sentRows: 0,
    failedRows: 0,
    startedAt: Date.now(),
    sendingStartedAt: null,
    finishedAt: null,
    pausedUntil: 0,
    problem: null,
    stop: new AbortController(),
  };
  imports.set(details.endCustomerId, job);
  if (earlier) await removeFilesOf(earlier);
  await mkdir(IMPORT_DIRECTORY, { recursive: true });
  return job;
};

// An upload that never arrived whole, or a file refused before any row was sent.
const releaseImport = async (job: ImportJob): Promise<void> => {
  if (imports.get(job.endCustomerId) === job) imports.delete(job.endCustomerId);
  await removeFilesOf(job);
};

// Waits, or stops waiting as soon as the import is stopped.
const pause = (milliseconds: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const end = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, milliseconds);
    signal.addEventListener("abort", end, { once: true });
  });

// A rate-limit answer is not the rows' fault: every sender holds off as long
// as it said, then the rows it named are sent again, as many times as it
// takes. Each row that is answered is counted, or written to the failed rows.
// Rows not yet sent when the import is stopped stay as left.
const sendUntilAnswered = async (job: ImportJob, sender: RowsSender, rows: NumberedRow[], failures: FailedRowsWriter): Promise<void> => {
  let pending = rows;
  while (pending.length > 0 && !job.stop.signal.aborted) {
    const wait = job.pausedUntil - Date.now();
    if (wait > 0) await pause(wait, job.stop.signal);
    if (job.stop.signal.aborted) return;
    const outcomes = await sender.send(pending.map((row) => row.cells));
    const waiting: NumberedRow[] = [];
    for (const [index, row] of pending.entries()) {
      const outcome = outcomes[index] ?? { kind: "refused", code: "INTERNAL_ERROR", message: "The call answered without this row." };
      if (outcome.kind === "wait") {
        job.pausedUntil = Math.max(job.pausedUntil, Date.now() + outcome.milliseconds);
        waiting.push(row);
      } else if (outcome.kind === "sent") {
        job.sentRows += 1;
      } else {
        job.failedRows += 1;
        await failures.add(row, outcome);
      }
    }
    pending = waiting;
  }
};

// One sender: takes the next rows, as many as go to one call, sends them and
// records what came of each, until the rows run out or the import is
// stopped. A call already made when it is stopped is let finish, so every
// row sent is counted.
const sendEach = async (job: ImportJob, nextRow: RowReader, sender: RowsSender, failures: FailedRowsWriter): Promise<void> => {
  while (!job.stop.signal.aborted) {
    const rows: NumberedRow[] = [];
    while (rows.length < sender.batchSize()) {
      const row = await nextRow();
      if (!row) break;
      rows.push(row);
    }
    if (rows.length === 0) return;
    await sendUntilAnswered(job, sender, rows, failures);
  }
};

const sendRows = async (job: ImportJob, columns: string[], sender: RowsSender, concurrency: number): Promise<void> => {
  const failures = await openFailedRows(job.failedRowsPath, columns);
  try {
    await withRows(job.uploadPath, async (nextRow) => {
      await Promise.all(Array.from({ length: concurrency }, () => sendEach(job, nextRow, sender, failures)));
    });
  } finally {
    await failures.close();
  }
};

const countAndSend = async (job: ImportJob, columns: string[], sender: RowsSender, concurrency: number): Promise<void> => {
  try {
    job.state = "counting";
    job.totalRows = await countRows(job.uploadPath, job.stop.signal);
    if (job.totalRows > MAX_IMPORT_ROWS) {
      job.problem = `This file has ${job.totalRows.toLocaleString("en-US")} rows, more than the ${MAX_IMPORT_ROWS.toLocaleString("en-US")} one import takes. Split it and import each part.`;
      job.state = "failed";
      return;
    }
    if (job.stop.signal.aborted) {
      job.state = "stopped";
      return;
    }
    job.state = "sending";
    job.sendingStartedAt = Date.now();
    await sendRows(job, columns, sender, concurrency);
    job.state = job.stop.signal.aborted ? "stopped" : "done";
  } finally {
    // The upload is only needed while its rows are read.
    await rm(job.uploadPath, { force: true });
  }
};

// Runs one import to its end. It never throws: a file that can't be read, or
// anything else that stops it, is kept as the import's problem, in plain words.
const runImport = async (job: ImportJob, columns: string[], sender: RowsSender, concurrency = IMPORT_CONCURRENCY): Promise<void> => {
  try {
    await countAndSend(job, columns, sender, concurrency);
  } catch (error) {
    // Stopping ends the read part-way, which reads as an abort: that is the stop, not a failure.
    if (job.stop.signal.aborted) {
      job.state = "stopped";
    } else {
      const { message, log } = errorAnswerOf(error);
      if (log) console.error(`Import for ${job.endCustomerId} stopped: ${log}`);
      job.problem = message;
      job.state = "failed";
    }
  }
  job.finishedAt = Date.now();
};

const progressOf = (job: ImportJob): ImportProgress => {
  const handled = job.sentRows + job.failedRows;
  const sendingFor = job.sendingStartedAt === null ? 0 : (job.finishedAt ?? Date.now()) - job.sendingStartedAt;
  const running = isRunning(job);
  return {
    platform: job.platform,
    platformLabel: job.platformLabel,
    target: job.target,
    fileName: job.fileName,
    state: job.state,
    running,
    totalRows: job.totalRows,
    sentRows: job.sentRows,
    failedRows: job.failedRows,
    leftRows: job.totalRows === null ? null : job.totalRows - handled,
    rowsPerMinute: sendingFor >= RATE_SETTLE_MS ? Math.round((handled * 60_000) / sendingFor) : null,
    waitingUntil: running && job.pausedUntil > Date.now() ? new Date(job.pausedUntil).toISOString() : null,
    startedAt: new Date(job.startedAt).toISOString(),
    finishedAt: job.finishedAt === null ? null : new Date(job.finishedAt).toISOString(),
    problem: job.problem,
  };
};

const importProgressOf = (endCustomerId: string): ImportProgress | null => {
  const job = imports.get(endCustomerId);
  return job ? progressOf(job) : null;
};

// Stopping starts no new call. Calls already made finish and are counted;
// rows not yet sent stay as left.
const stopImport = (endCustomerId: string): ImportProgress | null => {
  const job = imports.get(endCustomerId);
  if (!job) return null;
  if (isRunning(job)) {
    job.stop.abort();
    if (job.state === "sending") job.state = "stopping";
  }
  return progressOf(job);
};

// Clears an import that has ended, and its failed-rows file. False while it is still running.
const dismissImport = async (endCustomerId: string): Promise<boolean> => {
  const job = imports.get(endCustomerId);
  if (!job) return true;
  if (isRunning(job)) return false;
  imports.delete(endCustomerId);
  await removeFilesOf(job);
  return true;
};

// The failed rows of an import that has ended, named after the file they came from.
const failedRowsOf = (endCustomerId: string): FailedRowsFile | null => {
  const job = imports.get(endCustomerId);
  if (!job || isRunning(job) || job.failedRows === 0) return null;
  return { path: job.failedRowsPath, downloadName: `${path.parse(job.fileName).name}-failed-rows.csv` };
};

export { clearImportFiles, dismissImport, failedRowsOf, importProgressOf, releaseImport, reserveImport, runImport, stopImport };
