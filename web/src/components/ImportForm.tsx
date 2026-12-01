import type { SdkObject } from "@appnigma/sdk";
import type { ImportChoice, ImportOptions } from "@server-types";
import { Blocks, FileSpreadsheet, Upload } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, messageOf } from "../api/client";
import { IMPORT_COLUMN_NOTES, IMPORT_OBJECT_LABELS } from "../constants/imports";
import { countOf, fileSizeOf } from "../lib/format";
import { EmptyState } from "./EmptyState";
import { Notice } from "./Notice";
import { Picker } from "./Picker";
import { Segmented } from "./Segmented";
import { Skeleton } from "./Skeleton";

// Pick a connected integration and what each row makes there, then choose a
// CSV whose first row names the columns. On a CRM those are the object's own
// field names; anywhere else, the keys of the body each row is posted as.
const ImportForm = ({ uploading, error, onStart }: { uploading: boolean; error: string | null; onStart: (file: File, choice: ImportChoice) => Promise<void> }) => {
  const [options, setOptions] = useState<ImportOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [platform, setPlatform] = useState("");
  const [object, setObject] = useState<SdkObject>("contact");
  const [apiPath, setApiPath] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const loaded = await api.importOptions();
        setOptions(loaded);
        setPlatform(loaded.destinations[0]?.platform ?? "");
      } catch (failure) {
        setLoadError(messageOf(failure));
      }
    })();
  }, []);

  if (loadError) return <Notice tone="bad">{loadError}</Notice>;
  if (!options) return <Skeleton className="h-80 w-full" />;
  const destination = options.destinations.find((entry) => entry.platform === platform) ?? options.destinations[0];
  if (!destination) {
    return (
      <EmptyState
        icon={<Blocks className="h-5 w-5" />}
        title="Connect an integration first"
        detail="Rows are sent to an integration you have connected, such as your CRM."
        action={
          <Link to="/integrations" className="button-primary">
            Go to integrations
          </Link>
        }
      />
    );
  }

  // A CRM takes its own objects; any other platform takes a path on its API.
  const chosenObject = destination.objects.includes(object) ? object : destination.objects[0];
  const objectChoices = destination.objects.map((value) => ({ value, chip: IMPORT_OBJECT_LABELS[value] }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    if (!file) return setProblem("Choose a CSV file first.");
    if (file.size > options.maxBytes) return setProblem(`That file is ${fileSizeOf(file.size)}. One import takes up to ${fileSizeOf(options.maxBytes)}; split it and import each part.`);
    if (!chosenObject && !apiPath.trim()) return setProblem(`Say where on ${destination.label} each row goes.`);
    await onStart(file, { platform: destination.platform, name: file.name, object: chosenObject, path: chosenObject ? undefined : apiPath.trim() });
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="panel space-y-5 p-6">
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <span className="font-medium text-slate-800">Integration</span>
          <div className="mt-1">
            <Picker
              label="Integration"
              options={options.destinations.map((entry) => ({ value: entry.platform, chip: entry.label }))}
              value={destination.platform}
              onChange={setPlatform}
            />
          </div>
        </div>
        {chosenObject ? (
          <div>
            <span className="font-medium text-slate-800">Each row makes</span>
            <div className="mt-1.5">
              <Segmented label="Each row makes" options={objectChoices} value={chosenObject} onChange={setObject} />
            </div>
          </div>
        ) : (
          <label className="block">
            <span className="font-medium text-slate-800">Where each row goes</span>
            <span className="mt-1 flex items-center gap-2">
              <span className="font-mono text-xs text-slate-500">POST</span>
              <input className="input font-mono text-xs" placeholder="/api/v2/tickets" value={apiPath} onChange={(event) => setApiPath(event.target.value)} />
            </span>
            <span className="mt-1 block text-xs text-slate-500">A path on {destination.label}'s own API that makes one record from a JSON body.</span>
          </label>
        )}
      </div>

      <div className="rounded-xl bg-slate-50 p-4">
        <p className="font-medium text-slate-800">The first row names the columns</p>
        {chosenObject ? (
          <>
            <p className="mt-1 text-slate-500">Use the field names of a {chosenObject}, any of:</p>
            <p className="mt-2 flex flex-wrap gap-1.5">
              {options.columns[chosenObject].map((column) => (
                <code key={column} className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-xs text-slate-700">
                  {column}
                </code>
              ))}
            </p>
            <p className="mt-2 text-xs text-slate-500">{IMPORT_COLUMN_NOTES[chosenObject]} An empty cell leaves that field out.</p>
          </>
        ) : (
          <p className="mt-1 text-slate-500">
            Each column is a key of the body. A column such as <code className="text-xs">ticket.subject</code> goes inside <code className="text-xs">ticket</code>.
          </p>
        )}
      </div>

      <label className="flex cursor-pointer items-center gap-4 rounded-xl border border-dashed border-slate-300 bg-white px-5 py-6 transition hover:border-brand hover:bg-brand/[0.03]">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand/10 text-brand">
          <FileSpreadsheet className="h-5 w-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-slate-900">{file ? file.name : "Choose a CSV file"}</span>
          <span className="block text-xs text-slate-500">
            {file ? fileSizeOf(file.size) : `Up to ${countOf(options.maxRows)} rows and ${fileSizeOf(options.maxBytes)}`}
          </span>
        </span>
        <input
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setProblem(null);
          }}
        />
      </label>

      {(problem ?? error) && <Notice tone="bad">{problem ?? error}</Notice>}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={uploading} className="button-primary">
          <Upload className="h-4 w-4" /> {uploading && file ? `Uploading ${fileSizeOf(file.size)}…` : "Start import"}
        </button>
        <span className="text-xs text-slate-500">Rows go to the {destination.label} account you connected.</span>
      </div>
    </form>
  );
};

export { ImportForm };
