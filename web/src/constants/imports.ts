import type { SdkObject } from "@appnigma/sdk";
import type { ImportState } from "@server-types";
import type { PlainStatus } from "../types/ui.types";

// How often the Import page reads how its import is going.
const IMPORT_REFRESH_MS = 1_500;

const FAILED_ROWS_URL = "/api/imports/failed-rows";

const IMPORT_STATES: Record<ImportState, PlainStatus> = {
  uploading: { label: "Uploading", tone: "waiting" },
  counting: { label: "Counting rows", tone: "waiting" },
  sending: { label: "Sending", tone: "good" },
  stopping: { label: "Stopping", tone: "waiting" },
  done: { label: "Finished", tone: "good" },
  stopped: { label: "Stopped", tone: "quiet" },
  failed: { label: "Couldn't finish", tone: "bad" },
};

const IMPORT_OBJECT_LABELS: Record<SdkObject, string> = { contact: "Contacts", company: "Companies", deal: "Deals" };

// What a cell holds, for the columns that aren't plain text.
const IMPORT_COLUMN_NOTES: Record<SdkObject, string> = {
  contact: "emails and phones take one each. A contact whose email is already there is updated, not added twice.",
  company: "A company whose domain is already there is updated, not added twice.",
  deal: "amount and probability are numbers, status is open, won or lost, and matchKey is your own id for the deal, so importing it again updates it.",
};

export { FAILED_ROWS_URL, IMPORT_COLUMN_NOTES, IMPORT_OBJECT_LABELS, IMPORT_REFRESH_MS, IMPORT_STATES };
