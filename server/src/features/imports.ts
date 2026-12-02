import { SDK_OBJECTS } from "@appnigma/sdk";
import type { PlatformEntry } from "@appnigma/sdk";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Router } from "express";
import type { Response } from "express";
import { z } from "zod";
import { appnigma } from "../appnigma.js";
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS } from "../constants/imports.js";
import { route } from "../errors.js";
import { platformSchema } from "../inputs.js";
import { dismissImport, failedRowsOf, importProgressOf, releaseImport, reserveImport, runImport, stopImport } from "../jobs/csv-import.js";
import { headerOf } from "../jobs/csv-rows.js";
import { importClient } from "../jobs/create-contacts.js";
import { columnProblemOf, CRM_IMPORT_COLUMNS, importableObjectsOf, importSenderFor } from "../jobs/import-records.js";
import { requireSignedIn, signedInWorkspace } from "../session.js";
import type { ImportChoice, ImportDestination, ImportOptions, ImportTarget } from "../types.js";
import { connectionOf } from "./integrations.js";

// The Import page: a CSV of up to a million rows, each row sent to a
// connected integration with one SDK call: crm.<object>.create on a CRM,
// request() on any other platform. The upload goes straight to this server's
// disk as it arrives, never into memory, and jobs/csv-import.ts sends it.

// A path on the platform's own API that makes one record from a JSON body,
// such as /api/v2/tickets. The SDK refuses one that steps out of the API too.
const apiPathSchema = z
  .string()
  .trim()
  .regex(/^\/(?!\/)\S{0,499}$/, "should be a path on the platform's API, such as /api/v2/tickets")
  .refine((path) => !path.split(/[/?#]/).includes(".."), "can't step out of the platform's API");

const importChoiceSchema = z
  .object({
    platform: platformSchema,
    name: z.string().trim().min(1).max(255),
    object: z.enum(SDK_OBJECTS).optional(),
    path: apiPathSchema.optional(),
  })
  .refine((choice) => (choice.object === undefined) !== (choice.path === undefined), "Choose either an object or a path");

const destinationOf = (entry: PlatformEntry): ImportDestination => ({
  platform: entry.platform,
  label: entry.label,
  logoUrl: entry.logoUrl,
  objects: importableObjectsOf(entry.coverage),
});

// Every integration this workspace has connected, each with the CRM objects it can make.
const destinationsOf = async (endCustomerId: string): Promise<ImportDestination[]> => {
  const { platforms } = await appnigma.platforms.list();
  const connected = await Promise.all(platforms.map(async (entry) => ((await connectionOf(endCustomerId, entry.platform)).status === "connected" ? [destinationOf(entry)] : [])));
  return connected.flat();
};

// What the page asked for, when this integration takes it: a CRM object it
// can make, or a path on a platform that makes none.
const targetOf = (choice: ImportChoice, destination: ImportDestination): ImportTarget | null => {
  if (choice.object) return destination.objects.includes(choice.object) ? { kind: "crm", object: choice.object } : null;
  if (choice.path && destination.objects.length === 0) return { kind: "request", path: choice.path };
  return null;
};

const refuse = (response: Response, status: number, message: string): void => {
  response.status(status).json({ error: { message } });
};

const importsRouter = Router();

importsRouter.use(requireSignedIn);

// What the page offers: the connected integrations, the columns each CRM object takes, and the limits.
importsRouter.get(
  "/options",
  route(async (_request, response) => {
    const options: ImportOptions = { destinations: await destinationsOf(signedInWorkspace()), columns: CRM_IMPORT_COLUMNS, maxRows: MAX_IMPORT_ROWS, maxBytes: MAX_IMPORT_BYTES };
    response.json(options);
  }),
);

// This workspace's import: running, or ended and not yet cleared.
importsRouter.get(
  "/",
  route(async (_request, response) => {
    response.json({ current: importProgressOf(signedInWorkspace()) });
  }),
);

// The file is the whole body, as it is. It is written to disk as it arrives,
// its first row is checked against the target's fields, and the import then
// runs in the background: the page follows it with GET /api/imports.
importsRouter.post(
  "/",
  route(async (request, response) => {
    const endCustomerId = signedInWorkspace();
    const choice = importChoiceSchema.parse(request.query);
    const size = Number(request.headers["content-length"]);
    if (!Number.isSafeInteger(size) || size <= 0) return refuse(response, 411, "Choose a CSV file to upload.");
    if (size > MAX_IMPORT_BYTES) return refuse(response, 413, "That file is larger than 1 GB. Split it and import each part.");
    const [entry, connection] = await Promise.all([appnigma.platforms.get({ platform: choice.platform }), connectionOf(endCustomerId, choice.platform)]);
    if (connection.status !== "connected") return refuse(response, 409, `Connect ${entry.label} first.`);
    const target = targetOf(choice, destinationOf(entry));
    if (!target) return refuse(response, 400, choice.object ? `${entry.label} can't make a ${choice.object} from an import.` : `Choose what to make in ${entry.label}: it takes contacts, companies or deals.`);
    const job = await reserveImport({ endCustomerId, platform: entry.platform, platformLabel: entry.label, target, fileName: choice.name });
    if (!job) return refuse(response, 409, "An import is already running. Stop it before starting another.");
    let columns: string[];
    try {
      await pipeline(request, createWriteStream(job.uploadPath));
      columns = await headerOf(job.uploadPath);
    } catch (error) {
      await releaseImport(job);
      throw error;
    }
    const problem = columnProblemOf(target, columns);
    if (problem) {
      await releaseImport(job);
      return refuse(response, 400, problem);
    }
    void runImport(job, columns, importSenderFor(importClient, { endCustomerId, platform: entry.platform, target, columns }));
    response.status(201).json({ current: importProgressOf(endCustomerId) });
  }),
);

importsRouter.post(
  "/stop",
  route(async (_request, response) => {
    response.json({ current: stopImport(signedInWorkspace()) });
  }),
);

importsRouter.delete(
  "/",
  route(async (_request, response) => {
    if (!(await dismissImport(signedInWorkspace()))) return refuse(response, 409, "The import is still running. Stop it first.");
    response.json({ dismissed: true });
  }),
);

// Each failed row with its own columns, its error code and what refused it.
importsRouter.get(
  "/failed-rows",
  route(async (_request, response) => {
    const file = failedRowsOf(signedInWorkspace());
    if (!file) return refuse(response, 404, "There are no failed rows to download.");
    response.download(file.path, file.downloadName);
  }),
);

export { importsRouter };
