import type { ImportProgress } from "@server-types";
import { Download, FileSpreadsheet, Hourglass, Square, Upload } from "lucide-react";
import { useState } from "react";
import { api, messageOf } from "../api/client";
import { FAILED_ROWS_URL, IMPORT_OBJECT_LABELS, IMPORT_STATES } from "../constants/imports";
import { countOf, durationOf } from "../lib/format";
import type { ImportFigure } from "../types/ui.types";
import { Notice } from "./Notice";
import { TonePill } from "./TonePill";

const shareOf = (part: number, whole: number | null): string => `${whole ? Math.min((part / whole) * 100, 100) : 0}%`;

// One import as it runs: rows sent, failed and left, how fast, and for how
// long. It can be stopped while it runs; once it has ended, its failed rows
// can be downloaded with each one's error code.
const ImportProgressCard = ({ current, onChange }: { current: ImportProgress; onChange: () => Promise<void> }) => {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const counted = current.totalRows !== null;
  const endedAt = current.finishedAt ? Date.parse(current.finishedAt) : Date.now();
  const waitSeconds = current.waitingUntil ? Math.ceil((Date.parse(current.waitingUntil) - Date.now()) / 1000) : 0;
  const goesTo = current.target.kind === "crm" ? IMPORT_OBJECT_LABELS[current.target.object] : `POST ${current.target.path}`;

  const figures: ImportFigure[] = [
    { label: "Sent", value: countOf(current.sentRows) },
    { label: "Failed", value: countOf(current.failedRows) },
    { label: current.state === "stopped" ? "Not sent" : "Left", value: current.leftRows === null ? "Counting…" : countOf(current.leftRows) },
    { label: "Rows a minute", value: current.rowsPerMinute === null ? "—" : countOf(current.rowsPerMinute) },
    { label: "Time", value: durationOf(endedAt - Date.parse(current.startedAt)) },
  ];

  const act = async (action: () => Promise<object>) => {
    setWorking(true);
    setError(null);
    try {
      await action();
      await onChange();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setWorking(false);
    }
  };

  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-wrap items-center gap-4 p-6">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand/10 text-brand">
          <FileSpreadsheet className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="section-title truncate">{current.fileName}</h2>
            <TonePill status={IMPORT_STATES[current.state]} />
          </div>
          <p className="mt-0.5 text-slate-500">
            {current.platformLabel} · <span className={current.target.kind === "request" ? "font-mono text-xs" : ""}>{goesTo}</span>
            {counted && ` · ${countOf(current.totalRows ?? 0)} rows`}
          </p>
        </div>
        {current.running && (
          <button type="button" onClick={() => void act(api.stopImport)} disabled={working || current.state === "stopping"} className="button-secondary">
            <Square className="h-3.5 w-3.5" /> {current.state === "stopping" ? "Stopping…" : "Stop"}
          </button>
        )}
      </div>

      <div className="px-6">
        <div className={`flex h-2.5 overflow-hidden rounded-full bg-slate-100 ${counted ? "" : "animate-pulse"}`}>
          <div className="bg-emerald-500 transition-all" style={{ width: shareOf(current.sentRows, current.totalRows) }} />
          <div className="bg-rose-400 transition-all" style={{ width: shareOf(current.failedRows, current.totalRows) }} />
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-4 p-6 sm:grid-cols-5">
        {figures.map((figure) => (
          <div key={figure.label}>
            <dt className="text-xs text-slate-500">{figure.label}</dt>
            <dd className="mt-0.5 text-lg font-semibold tracking-tight">{figure.value}</dd>
          </div>
        ))}
      </dl>

      <div className="space-y-3 px-6 pb-6">
        {waitSeconds > 0 && (
          <Notice tone="waiting">
            <span className="flex items-center gap-2">
              <Hourglass className="h-4 w-4" /> Asked to slow down, so sending starts again in {waitSeconds} s. Rows that waited are sent again, not counted as failed.
            </span>
          </Notice>
        )}
        {current.state === "done" && current.failedRows === 0 && <Notice tone="good">Every row was sent to {current.platformLabel}.</Notice>}
        {current.state === "done" && current.failedRows > 0 && (
          <Notice tone="waiting">
            {countOf(current.failedRows)} {current.failedRows === 1 ? "row was" : "rows were"} refused. Download them to see each one's error code, fix them and import them again.
          </Notice>
        )}
        {current.state === "stopped" && <Notice tone="quiet">Stopped. {countOf(current.leftRows ?? 0)} rows were not sent.</Notice>}
        {current.problem && <Notice tone="bad">{current.problem}</Notice>}
        {error && <Notice tone="bad">{error}</Notice>}
        {!current.running && (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void act(api.dismissImport)} disabled={working} className="button-primary">
              <Upload className="h-4 w-4" /> Import another file
            </button>
            {current.failedRows > 0 && (
              <a href={FAILED_ROWS_URL} download className="button-secondary">
                <Download className="h-4 w-4" /> Download failed rows
              </a>
            )}
          </div>
        )}
      </div>
    </section>
  );
};

export { ImportProgressCard };
