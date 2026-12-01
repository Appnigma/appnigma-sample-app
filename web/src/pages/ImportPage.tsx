import type { ImportChoice } from "@server-types";
import { Upload } from "lucide-react";
import { useCallback, useState } from "react";
import { api, messageOf } from "../api/client";
import { EmptyState } from "../components/EmptyState";
import { ImportForm } from "../components/ImportForm";
import { ImportProgressCard } from "../components/ImportProgressCard";
import { PageSkeleton } from "../components/Skeleton";
import { IMPORT_REFRESH_MS } from "../constants/imports";
import { usePolling } from "../hooks/use-polling";

// Upload a CSV and each row becomes a record in one of the workspace's
// connected integrations, sent by this app's server through the SDK. The
// page follows the import while it runs, and keeps it after it ends until
// another file is imported.
const ImportPage = () => {
  const load = useCallback(() => api.currentImport(), []);
  const { data, error, reload } = usePolling(load, IMPORT_REFRESH_MS);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // The form stays up while its own file uploads, so a refusal shows next to it.
  const start = async (file: File, choice: ImportChoice) => {
    setUploading(true);
    setUploadError(null);
    try {
      await api.startImport(file, choice);
    } catch (failure) {
      setUploadError(messageOf(failure));
    }
    await reload();
    setUploading(false);
  };

  if (error && !data) return <EmptyState icon={<Upload className="h-5 w-5" />} title="We could not load your import" detail={error} />;
  if (!data) return <PageSkeleton />;
  const current = uploading ? null : data.current;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="page-title">Import</h1>
        <p className="page-subtitle">Upload a CSV and each row becomes a record in one of your connected integrations.</p>
      </div>
      {current ? <ImportProgressCard current={current} onChange={reload} /> : <ImportForm uploading={uploading} error={uploadError} onStart={start} />}
    </div>
  );
};

export { ImportPage };
