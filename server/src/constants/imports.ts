import os from "node:os";
import path from "node:path";
import type { Options } from "csv-parse";
import type { ImportState } from "../types.js";

// How many SDK calls an import has running at any moment.
const IMPORT_CONCURRENCY = 8;

// CRM contacts go up to this many to one call, crm.contacts.createMany.
const CONTACT_BATCH_SIZE = 100;

// A row a createMany call ran out of time for was never sent: it goes again after this.
const NOT_SENT_RETRY_MS = 1_000;

const MAX_IMPORT_ROWS = 1_000_000;

// 1 GB: a million rows of a dozen columns fit well inside it.
const MAX_IMPORT_BYTES = 1024 ** 3;

// A rate-limit answer that names no wait is waited out this long before the row is sent again.
const RATE_LIMIT_FALLBACK_WAIT_MS = 5_000;

// A row longer than this stops the read rather than filling memory, such as
// when a quote is opened and never closed.
const MAX_ROW_CHARACTERS = 100_000;

// The header is read from the file's first bytes: room for the longest row, at up to four bytes a character.
const HEADER_BYTES = MAX_ROW_CHARACTERS * 4;

// Rows per minute is shown once sending has run this long, so the first few calls don't skew it.
const RATE_SETTLE_MS = 3_000;

// Uploads and failed rows, on this server's disk while an import needs them.
const IMPORT_DIRECTORY = path.join(os.tmpdir(), "sample-app-imports");

// A byte-order mark is dropped, spaces around a value are trimmed, and empty lines are skipped.
const CSV_READ_OPTIONS: Options = { bom: true, trim: true, skip_empty_lines: true, max_record_size: MAX_ROW_CHARACTERS };

const RUNNING_IMPORT_STATES: ImportState[] = ["uploading", "counting", "sending", "stopping"];

// The columns the failed-rows file adds around each row's own.
const ROW_NUMBER_COLUMN = "row";
const ERROR_CODE_COLUMN = "errorCode";
const ERROR_MESSAGE_COLUMN = "errorMessage";

const TOO_MANY_REQUESTS_STATUS = 429;

const RETRY_AFTER_HEADER = "retry-after";

// The code a platform's own refusal through request() is recorded with: the same one crm.* uses.
const PLATFORM_REFUSED_CODE = "PLATFORM_REFUSED";

// How much of a platform's refusal is kept in the failed-rows file.
const REFUSAL_EXCERPT_LENGTH = 300;

// Keys a column can't name in a request body, since they would reach the body's prototype.
const RESERVED_BODY_KEYS = ["__proto__", "constructor", "prototype"];

// createMany, called straight through the Appnigma API until the SDK has it,
// at the address the SDK itself uses.
const CREATE_MANY_PATH = "/sdk/v1/crm/contacts/createMany";
const DEFAULT_API_URL = "https://engine.appnigma.ai";

export {
  CONTACT_BATCH_SIZE,
  CREATE_MANY_PATH,
  DEFAULT_API_URL,
  NOT_SENT_RETRY_MS,
  CSV_READ_OPTIONS,
  ERROR_CODE_COLUMN,
  ERROR_MESSAGE_COLUMN,
  HEADER_BYTES,
  IMPORT_CONCURRENCY,
  IMPORT_DIRECTORY,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  PLATFORM_REFUSED_CODE,
  RATE_LIMIT_FALLBACK_WAIT_MS,
  RATE_SETTLE_MS,
  REFUSAL_EXCERPT_LENGTH,
  RESERVED_BODY_KEYS,
  RETRY_AFTER_HEADER,
  ROW_NUMBER_COLUMN,
  RUNNING_IMPORT_STATES,
  TOO_MANY_REQUESTS_STATUS,
};
