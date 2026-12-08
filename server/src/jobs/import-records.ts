import { SDK_OBJECTS, SdkError, SdkRateLimitError } from "@appnigma/sdk";
import type { JsonObject, JsonValue, PlatformCoverage, PlatformRequestOutput, SdkObject } from "@appnigma/sdk";
import { z, ZodError } from "zod";
import {
  PLATFORM_REFUSED_CODE,
  RATE_LIMIT_FALLBACK_WAIT_MS,
  REFUSAL_EXCERPT_LENGTH,
  RESERVED_BODY_KEYS,
  RETRY_AFTER_HEADER,
  TOO_MANY_REQUESTS_STATUS,
} from "../constants/imports.js";
import { errorAnswerOf } from "../errors.js";
import type { ImportClient, ImportTarget, RowOutcome, RowPlan, RowSender, SentRow } from "../types.js";

// What one CSV row becomes, and the one SDK call that sends it. Each column
// is a field of the object, by the field's own name; an empty cell leaves
// that field out.

const SENT: SentRow = { kind: "sent" };

const text = z.string().optional();

// A number that doesn't read as one, such as "1,000", is refused for its row.
const number = z.coerce.number().optional();

// One email or phone a cell, the record's primary one.
const primaryEmail = z
  .string()
  .transform((value) => [{ value, type: "work" as const, primary: true }])
  .optional();

const primaryPhone = z
  .string()
  .transform((value) => [{ value, type: "work" as const, primary: true }])
  .optional();

const contactFields = z.object({
  firstName: text,
  lastName: text,
  fullName: text,
  emails: primaryEmail,
  phones: primaryPhone,
  companyId: text,
  ownerId: text,
});

const companyFields = z.object({ name: text, domain: text, ownerId: text });

// matchKey isn't a field of the deal but of its create: your own id for it,
// so importing the same file again updates each deal instead of adding a second.
const dealFields = z.object({
  name: text,
  amount: number,
  currency: text,
  status: z.enum(["open", "won", "lost"]).optional(),
  stage: text,
  pipeline: text,
  probability: number,
  closeDate: text,
  companyId: text,
  ownerId: text,
  matchKey: text,
});

const CRM_IMPORT_COLUMNS: Record<SdkObject, string[]> = {
  contact: Object.keys(contactFields.shape),
  company: Object.keys(companyFields.shape),
  deal: Object.keys(dealFields.shape),
};

// The CRM objects a platform can make. Coverage that couldn't be read just
// now still offers all three: their calls answer for themselves.
const importableObjectsOf = (coverage: PlatformCoverage[] | null): SdkObject[] =>
  coverage === null ? [...SDK_OBJECTS] : coverage.filter((entry) => entry.actions.includes("create")).map((entry) => entry.object);

const listed = (names: string[]): string => names.map((name) => `"${name}"`).join(", ");

const crmColumnProblemOf = (object: SdkObject, columns: string[]): string | null => {
  const known = CRM_IMPORT_COLUMNS[object];
  const unknown = columns.filter((column) => !known.includes(column));
  if (unknown.length === 0) return null;
  return `${listed(unknown)} ${unknown.length === 1 ? "is not a field" : "are not fields"} of a ${object}. The columns can be: ${known.join(", ")}.`;
};

// A column of a request body is a key, or a path of keys such as ticket.subject.
const requestColumnProblemOf = (columns: string[]): string | null => {
  const unusable = columns.find((column) => column.split(".").some((key) => key === "" || RESERVED_BODY_KEYS.includes(key)));
  if (unusable !== undefined) return `"${unusable}" can't be a key of the body. Name each column with a key, or a path of keys such as ticket.subject.`;
  const holder = columns.find((column) => columns.some((other) => other.startsWith(`${column}.`)));
  if (holder !== undefined) return `"${holder}" is a value and also holds other columns. Rename it or the columns inside it.`;
  return null;
};

// Whether the first row names the columns this target takes. Checked before
// any row is sent, so a file with a wrong column sends nothing at all.
const columnProblemOf = (target: ImportTarget, columns: string[]): string | null => {
  if (columns.length === 0) return "The file is empty. Its first row should name the columns.";
  if (columns.includes("")) return "A column in the first row has no name. Name every column.";
  const repeated = columns.filter((column, index) => columns.indexOf(column) !== index);
  if (repeated.length > 0) return `${listed([...new Set(repeated)])} appear more than once in the first row.`;
  return target.kind === "crm" ? crmColumnProblemOf(target.object, columns) : requestColumnProblemOf(columns);
};

// The row's cells by column, leaving out the empty ones.
const fieldsOf = (columns: string[], cells: string[]): Record<string, string> => {
  const fields: Record<string, string> = {};
  for (const [index, column] of columns.entries()) {
    const cell = cells[index];
    if (cell) fields[column] = cell;
  }
  return fields;
};

const isJsonObject = (value: JsonValue | undefined): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

// A request body from the row: a column such as ticket.subject goes inside
// ticket, for an API that takes a nested body.
const bodyOf = (fields: Record<string, string>): JsonObject => {
  const body: JsonObject = {};
  for (const [column, value] of Object.entries(fields)) {
    const keys = column.split(".");
    const last = keys.pop() ?? column;
    let level = body;
    for (const key of keys) {
      const inner = level[key];
      if (isJsonObject(inner)) {
        level = inner;
      } else {
        const created: JsonObject = {};
        level[key] = created;
        level = created;
      }
    }
    level[last] = value;
  }
  return body;
};

// Retry-After is seconds, or a time to wait until.
const retryAfterOf = (headers: Record<string, string>): number => {
  const value = Object.entries(headers).find(([name]) => name.toLowerCase() === RETRY_AFTER_HEADER)?.[1]?.trim() ?? "";
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1000;
  const until = Date.parse(value);
  return Number.isNaN(until) ? RATE_LIMIT_FALLBACK_WAIT_MS : Math.max(until - Date.now(), 0);
};

const excerptOf = (body: JsonValue | string | null): string => {
  const words = typeof body === "string" ? body : JSON.stringify(body);
  return words.length > REFUSAL_EXCERPT_LENGTH ? `${words.slice(0, REFUSAL_EXCERPT_LENGTH)}…` : words;
};

// request() hands back the platform's own answer, refusals included, so its
// status says what came of the row: made, asked to slow down, or refused.
const requestOutcomeOf = (answer: PlatformRequestOutput): RowOutcome => {
  if (answer.status >= 200 && answer.status < 300) return SENT;
  if (answer.status === TOO_MANY_REQUESTS_STATUS) return { kind: "wait", milliseconds: retryAfterOf(answer.headers) };
  return { kind: "refused", code: PLATFORM_REFUSED_CODE, message: `The platform answered ${answer.status}: ${excerptOf(answer.body)}` };
};

const createRecord = async (appnigma: ImportClient, plan: RowPlan, object: SdkObject, fields: Record<string, string>): Promise<void> => {
  const owner = { endCustomerId: plan.endCustomerId, platform: plan.platform };
  if (object === "contact") {
    await appnigma.crm.contacts.create({ ...owner, record: contactFields.parse(fields) });
  } else if (object === "company") {
    await appnigma.crm.companies.create({ ...owner, record: companyFields.parse(fields) });
  } else {
    const { matchKey, ...record } = dealFields.parse(fields);
    await appnigma.crm.deals.create({ ...owner, record, matchKey });
  }
};

// Sends one row with one SDK call: crm.<object>.create on a CRM, a POST with
// request() anywhere else. Each row is its own boundary: a rate-limit answer
// says how long to wait before sending it again, and any other refusal is
// kept against the row, in plain words, while the import goes on.
const rowSenderFor =
  (appnigma: ImportClient, plan: RowPlan): RowSender =>
  async (cells) => {
    const fields = fieldsOf(plan.columns, cells);
    const { target } = plan;
    try {
      if (target.kind === "request") {
        const answer = await appnigma.request({ endCustomerId: plan.endCustomerId, platform: plan.platform, method: "POST", path: target.path, body: bodyOf(fields) });
        return requestOutcomeOf(answer);
      }
      await createRecord(appnigma, plan, target.object, fields);
      return SENT;
    } catch (error) {
      if (error instanceof SdkRateLimitError) return { kind: "wait", milliseconds: error.retryAfterSeconds === null ? RATE_LIMIT_FALLBACK_WAIT_MS : error.retryAfterSeconds * 1000 };
      const { message, log } = errorAnswerOf(error);
      // The SDK's refusals are the row's; anything else is this app's own and goes to the log too.
      if (log && !(error instanceof SdkError)) console.error(log);
      const code = error instanceof SdkError ? error.code : error instanceof ZodError ? "INVALID_INPUT" : "INTERNAL_ERROR";
      return { kind: "refused", code, message };
    }
  };

export { columnProblemOf, CRM_IMPORT_COLUMNS, importableObjectsOf, rowSenderFor };
