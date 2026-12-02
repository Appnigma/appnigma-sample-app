import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { SdkInputError, SdkNotAvailableError, SdkNotFoundError, SdkPlatformRefusedError, SdkRateLimitError } from "@appnigma/sdk";
import type { CrmCompany, CrmContact, CrmContactInput, CrmCreateManyResult, CrmDeal, PlatformRequestInput, PlatformRequestOutput } from "@appnigma/sdk";
import { CsvError } from "csv-parse";
import { dismissImport, failedRowsOf, importProgressOf, releaseImport, reserveImport, runImport, stopImport } from "../src/jobs/csv-import.js";
import { headerOf, withRows } from "../src/jobs/csv-rows.js";
import { columnProblemOf, importSenderFor, oneRowAtATime, rowSenderFor } from "../src/jobs/import-records.js";
import type { ImportClient, ImportJob, ImportProgress, ImportTarget, RowsSender } from "../src/types.js";

// The import job, with the SDK answered here instead of by Appnigma: every
// call is made on the client below, and nothing leaves this machine.

const CONTACT_TARGET: ImportTarget = { kind: "crm", object: "contact" };

const CONTACT_COLUMNS = ["firstName", "lastName", "emails"];

const baseRecord = { id: "1", platform: "hubspot", createdAt: null, updatedAt: null, customFields: {}, raw: {} };

const contactOf = (record: CrmContactInput): CrmContact => ({
  ...baseRecord,
  firstName: record.firstName ?? null,
  lastName: record.lastName ?? null,
  fullName: null,
  emails: record.emails ?? [],
  phones: [],
  companyId: null,
  ownerId: null,
});

const company: CrmCompany = { ...baseRecord, name: null, domain: null, ownerId: null };

const deal: CrmDeal = {
  ...baseRecord,
  name: null,
  amount: null,
  currency: null,
  status: null,
  stage: null,
  pipeline: null,
  probability: null,
  closeDate: null,
  closedAt: null,
  companyId: null,
  ownerId: null,
};

const OK_ANSWER: PlatformRequestOutput = { status: 201, headers: {}, body: { id: "1" } };

// A client whose contact creates and requests answer with the functions given.
const clientAnswering = (createContact: (record: CrmContactInput) => Promise<void>, request: (input: PlatformRequestInput) => Promise<PlatformRequestOutput> = async () => OK_ANSWER): ImportClient => ({
  crm: {
    contacts: {
      create: async (input) => {
        await createContact(input.record);
        return { record: contactOf(input.record) };
      },
      // One contact at a time, as a CRM that can't take many at once would be sent them.
      createMany: async () => {
        throw new SdkNotAvailableError({ code: "DATA_TYPE_NOT_AVAILABLE", message: "This CRM can't take many contacts at once" });
      },
    },
    companies: { create: async () => ({ record: company }) },
    deals: { create: async () => ({ record: deal }) },
  },
  request,
});

const delay = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

const csvOf = (rows: string[][]): string => rows.map((row) => `${row.join(",")}\n`).join("");

const contactRows = (count: number): string[][] => Array.from({ length: count }, (_, index) => [`Person${index}`, "Lovelace", `person${index}@example.com`]);

const reserve = async (endCustomerId: string, target: ImportTarget = CONTACT_TARGET): Promise<ImportJob> => {
  const job = await reserveImport({ endCustomerId, platform: "hubspot", platformLabel: "HubSpot", target, fileName: "people.csv" });
  assert.ok(job, "the import could not be reserved");
  return job;
};

// Writes the file as an upload would and runs the import to its end.
const importFile = async (endCustomerId: string, fileText: string, columns: string[], sender: RowsSender, concurrency = 4): Promise<{ job: ImportJob; progress: ImportProgress }> => {
  const job = await reserve(endCustomerId);
  await writeFile(job.uploadPath, fileText);
  await runImport(job, columns, sender, concurrency);
  const progress = importProgressOf(endCustomerId);
  assert.ok(progress, "the import is gone");
  return { job, progress };
};

const senderFor = (client: ImportClient, endCustomerId: string, columns: string[] = CONTACT_COLUMNS, target: ImportTarget = CONTACT_TARGET): RowsSender =>
  oneRowAtATime(rowSenderFor(client, { endCustomerId, platform: "hubspot", target, columns }));

// A client whose createMany answers each call with the function given, and counts the calls.
const batchClientAnswering = (answerFor: (records: CrmContactInput[], call: number) => CrmCreateManyResult<CrmContact>[]): { client: ImportClient; calls: CrmContactInput[][] } => {
  const calls: CrmContactInput[][] = [];
  const client = clientAnswering(async () => undefined);
  client.crm.contacts.createMany = async (input) => {
    calls.push(input.records);
    return { results: answerFor(input.records, calls.length) };
  };
  return { client, calls };
};

const batchSenderFor = (client: ImportClient, endCustomerId: string): RowsSender => importSenderFor(client, { endCustomerId, platform: "hubspot", target: CONTACT_TARGET, columns: CONTACT_COLUMNS });

test("rows are handed over as the file is read, before its end has been parsed", async () => {
  const job = await reserve("Pieces");
  // Well over one 64 KB piece of rows, then a quote that never closes at the very end.
  await writeFile(job.uploadPath, `${csvOf([CONTACT_COLUMNS, ...contactRows(50_000)])}"never closed`);
  let received = 0;
  const reading = withRows(job.uploadPath, async (nextRow) => {
    while (await nextRow()) received += 1;
  });
  await assert.rejects(reading, CsvError);
  assert.ok(received > 40_000, `only ${received} rows came before the broken end`);
  await releaseImport(job);
});

test("the header is read from the start of the file, its byte-order mark and spaces dropped", async () => {
  const job = await reserve("Header");
  await writeFile(job.uploadPath, `﻿ firstName , emails \nAda,ada@example.com\n"broken`);
  assert.deepEqual(await headerOf(job.uploadPath), ["firstName", "emails"]);
  await releaseImport(job);
});

test("no more calls run at once than the cap, and every row is counted", async () => {
  let running = 0;
  let mostAtOnce = 0;
  const client = clientAnswering(async () => {
    running += 1;
    mostAtOnce = Math.max(mostAtOnce, running);
    await delay(2 + Math.random() * 3);
    running -= 1;
  });
  const { job, progress } = await importFile("Cap", csvOf([CONTACT_COLUMNS, ...contactRows(200)]), CONTACT_COLUMNS, senderFor(client, "Cap"), 5);
  assert.equal(mostAtOnce, 5);
  assert.equal(progress.state, "done");
  assert.deepEqual([progress.totalRows, progress.sentRows, progress.failedRows, progress.leftRows], [200, 200, 0, 0]);
  assert.equal(existsSync(job.uploadPath), false, "the upload is kept after the import");
  assert.equal(failedRowsOf("Cap"), null);
  await dismissImport("Cap");
});

test("a rate-limit answer holds every sender off as long as it says, then sends the row again without counting it as failed", async () => {
  const attempts: { email: string; at: number }[] = [];
  let limitedAnsweredAt = 0;
  const client = clientAnswering(async (record) => {
    const email = record.emails?.[0]?.value ?? "";
    attempts.push({ email, at: Date.now() });
    if (email === "person1@example.com" && limitedAnsweredAt === 0) {
      limitedAnsweredAt = Date.now();
      throw new SdkRateLimitError({ code: "RATE_LIMITED", message: "Slow down", status: 429, retryAfterSeconds: 0.25 });
    }
    await delay(5);
  });
  const { progress } = await importFile("Limited", csvOf([CONTACT_COLUMNS, ...contactRows(6)]), CONTACT_COLUMNS, senderFor(client, "Limited"), 2);
  assert.deepEqual([progress.state, progress.sentRows, progress.failedRows, progress.leftRows], ["done", 6, 0, 0]);
  const retried = attempts.filter((attempt) => attempt.email === "person1@example.com");
  assert.equal(retried.length, 2);
  const [first, second] = retried;
  assert.ok(first && second);
  assert.ok(second.at - first.at >= 240, `sent again after ${second.at - first.at} ms`);
  const startedDuringWait = attempts.filter((attempt) => attempt.at > limitedAnsweredAt && attempt.at < limitedAnsweredAt + 240);
  assert.deepEqual(startedDuringWait, [], "a call started while the platform had asked to wait");
  await dismissImport("Limited");
});

test("any other refusal is kept against its row with its code, the import goes on, and the failed rows can be downloaded", async () => {
  const client = clientAnswering(async (record) => {
    const email = record.emails?.[0]?.value ?? "";
    if (!email.includes("@")) {
      throw new SdkInputError({ code: "INVALID_INPUT", message: "record.emails.0.value is not an email", status: 400, details: { problems: [{ field: "record.emails.0.value", problem: "is not an email" }] } });
    }
    if (email.startsWith("taken")) throw new SdkPlatformRefusedError({ code: "PLATFORM_REFUSED", message: "Contact already exists", status: 422, details: { status: 409 } });
  });
  const rows = [
    ["Ada", "Lovelace", "ada@example.com"],
    ['"Hopper, Grace"', "Hopper", "not-an-email"],
    ["Alan", "Turing", "alan@example.com"],
    ["Edsger", '"says ""hi"""', "taken@example.com"],
    ["Barbara", "Liskov", "barbara@example.com"],
  ];
  const { progress } = await importFile("Refused", csvOf([CONTACT_COLUMNS, ...rows]), CONTACT_COLUMNS, senderFor(client, "Refused"), 1);
  assert.deepEqual([progress.state, progress.sentRows, progress.failedRows, progress.leftRows], ["done", 3, 2, 0]);
  const failed = failedRowsOf("Refused");
  assert.ok(failed);
  assert.equal(failed.downloadName, "people-failed-rows.csv");
  assert.equal(
    await readFile(failed.path, "utf8"),
    [
      "row,firstName,lastName,emails,errorCode,errorMessage",
      '2,"Hopper, Grace",Hopper,not-an-email,INVALID_INPUT,is not an email.',
      '4,Edsger,"says ""hi""",taken@example.com,PLATFORM_REFUSED,The platform said no: Contact already exists',
      "",
    ].join("\n"),
  );
  await dismissImport("Refused");
  assert.equal(existsSync(failed.path), false, "dismissing keeps the failed rows");
});

test("a failed-rows file imports again as it is: its row numbers and refusals are left out of every row", async () => {
  const job = await reserve("Again");
  const failedRows = ["row,firstName,lastName,emails,errorCode,errorMessage", '2,"Hopper, Grace",Hopper,grace@example.com,INVALID_INPUT,is not an email.'];
  await writeFile(job.uploadPath, csvOf(failedRows.map((line) => [line])));
  const columns = await headerOf(job.uploadPath);
  assert.deepEqual(columns, CONTACT_COLUMNS);
  assert.equal(columnProblemOf(CONTACT_TARGET, columns), null);
  const sent: CrmContactInput[] = [];
  const client = clientAnswering(async (record) => {
    sent.push(record);
  });
  await runImport(job, columns, senderFor(client, "Again", columns), 1);
  assert.equal(importProgressOf("Again")?.sentRows, 1);
  assert.deepEqual(
    sent.map((record) => [record.firstName, record.lastName, record.emails?.[0]?.value]),
    [["Hopper, Grace", "Hopper", "grace@example.com"]],
  );
  await dismissImport("Again");
});

test("a value that is not of the field's type is refused for its row without a call", async () => {
  const target: ImportTarget = { kind: "crm", object: "deal" };
  const columns = ["name", "amount", "matchKey"];
  const created: string[] = [];
  const base = clientAnswering(async () => undefined);
  const client: ImportClient = {
    ...base,
    crm: {
      ...base.crm,
      deals: {
        create: async (input) => {
          created.push(`${input.record.name} ${input.record.amount} ${input.matchKey}`);
          return { record: deal };
        },
      },
    },
  };
  const job = await reserve("Typed", target);
  await writeFile(job.uploadPath, csvOf([columns, ["Renewal", "1200", "INV-1"], ["Upsell", "lots", "INV-2"]]));
  await runImport(job, columns, senderFor(client, "Typed", columns, target), 1);
  const progress = importProgressOf("Typed");
  assert.deepEqual([progress?.sentRows, progress?.failedRows], [1, 1]);
  assert.deepEqual(created, ["Renewal 1200 INV-1"]);
  const failed = failedRowsOf("Typed");
  assert.ok(failed);
  assert.match(await readFile(failed.path, "utf8"), /^2,Upsell,lots,INV-2,INVALID_INPUT,"amount /m);
  await dismissImport("Typed");
});

test("stopping starts no new call, lets the calls already made finish, and leaves the rest as left", async () => {
  let calls = 0;
  let stopped = false;
  let startedAfterStop = 0;
  const client = clientAnswering(async () => {
    if (stopped) startedAfterStop += 1;
    calls += 1;
    if (calls === 20) {
      stopImport("Stopped");
      stopped = true;
    }
    await delay(5);
  });
  const { job, progress } = await importFile("Stopped", csvOf([CONTACT_COLUMNS, ...contactRows(1000)]), CONTACT_COLUMNS, senderFor(client, "Stopped"), 4);
  assert.equal(progress.state, "stopped");
  assert.equal(startedAfterStop, 0);
  assert.equal(progress.sentRows, calls);
  assert.equal((progress.leftRows ?? 0) + progress.sentRows + progress.failedRows, 1000);
  assert.ok((progress.leftRows ?? 0) > 900);
  assert.equal(existsSync(job.uploadPath), false, "the upload is kept after a stop");
  await dismissImport("Stopped");
});

test("stopping ends a rate-limit wait at once, without counting the row as failed", async () => {
  const client = clientAnswering(async () => {
    throw new SdkRateLimitError({ code: "PLATFORM_RATE_LIMITED", message: "Slow down", status: 429, retryAfterSeconds: 60 });
  });
  const job = await reserve("Waiting");
  await writeFile(job.uploadPath, csvOf([CONTACT_COLUMNS, ...contactRows(3)]));
  const started = Date.now();
  const running = runImport(job, CONTACT_COLUMNS, senderFor(client, "Waiting"), 2);
  await delay(50);
  assert.ok(importProgressOf("Waiting")?.waitingUntil, "the page isn't told sending waits");
  stopImport("Waiting");
  await running;
  const progress = importProgressOf("Waiting");
  assert.deepEqual([progress?.state, progress?.sentRows, progress?.failedRows, progress?.leftRows], ["stopped", 0, 0, 3]);
  assert.ok(Date.now() - started < 1000, "the stop waited out the rate limit");
  await dismissImport("Waiting");
});

test("a file that can't be read sends nothing and says which line", async () => {
  let calls = 0;
  const client = clientAnswering(async () => {
    calls += 1;
  });
  const { progress } = await importFile("Unreadable", "firstName,lastName,emails\nAda,Lovelace,ada@example.com\nAlan,Turing\n", CONTACT_COLUMNS, senderFor(client, "Unreadable"));
  assert.equal(progress.state, "failed");
  assert.equal(calls, 0);
  assert.match(progress.problem ?? "", /line 3/);
  await dismissImport("Unreadable");
});

test("one import at a time: another is refused while one runs", async () => {
  const first = await reserve("Busy");
  assert.equal(await reserveImport({ endCustomerId: "Busy", platform: "hubspot", platformLabel: "HubSpot", target: CONTACT_TARGET, fileName: "again.csv" }), null);
  assert.equal(await dismissImport("Busy"), false);
  await writeFile(first.uploadPath, csvOf([CONTACT_COLUMNS]));
  await runImport(first, CONTACT_COLUMNS, senderFor(clientAnswering(async () => undefined), "Busy"));
  assert.equal(importProgressOf("Busy")?.totalRows, 0);
  assert.ok(await reserveImport({ endCustomerId: "Busy", platform: "hubspot", platformLabel: "HubSpot", target: CONTACT_TARGET, fileName: "again.csv" }));
  await dismissImport("Busy");
});

test("a request() row is posted as its body, waits out a platform's 429 and keeps any other status as a refusal", async () => {
  const target: ImportTarget = { kind: "request", path: "/api/v2/tickets" };
  const columns = ["ticket.subject", "ticket.priority", "external_id"];
  const bodies: string[] = [];
  let limited = false;
  const request = async (input: PlatformRequestInput): Promise<PlatformRequestOutput> => {
    bodies.push(`${input.method} ${input.path} ${JSON.stringify(input.body)}`);
    if (!limited) {
      limited = true;
      return { status: 429, headers: { "Retry-After": "0.1" }, body: null };
    }
    if (JSON.stringify(input.body).includes("urgent")) return { status: 422, headers: {}, body: { error: "priority is not one of low, normal, high" } };
    return OK_ANSWER;
  };
  const client = clientAnswering(async () => undefined, request);
  const job = await reserve("Tickets", target);
  await writeFile(job.uploadPath, csvOf([columns, ["Printer on fire", "high", "T-1"], ["Coffee", "urgent", ""]]));
  await runImport(job, columns, senderFor(client, "Tickets", columns, target), 1);
  const progress = importProgressOf("Tickets");
  assert.deepEqual([progress?.sentRows, progress?.failedRows], [1, 1]);
  assert.deepEqual(bodies, [
    'POST /api/v2/tickets {"ticket":{"subject":"Printer on fire","priority":"high"},"external_id":"T-1"}',
    'POST /api/v2/tickets {"ticket":{"subject":"Printer on fire","priority":"high"},"external_id":"T-1"}',
    'POST /api/v2/tickets {"ticket":{"subject":"Coffee","priority":"urgent"}}',
  ]);
  const failed = failedRowsOf("Tickets");
  assert.ok(failed);
  assert.match(await readFile(failed.path, "utf8"), /^2,Coffee,urgent,,PLATFORM_REFUSED,"The platform answered 422: \{""error"":""priority/m);
  await dismissImport("Tickets");
});

test("the first row has to name fields the target takes, before anything is sent", () => {
  assert.equal(columnProblemOf(CONTACT_TARGET, ["firstName", "emails"]), null);
  assert.match(columnProblemOf(CONTACT_TARGET, ["firstName", "email"]) ?? "", /"email" is not a field of a contact\. The columns can be: firstName, lastName/);
  assert.match(columnProblemOf(CONTACT_TARGET, ["emails", "emails"]) ?? "", /"emails" appear more than once/);
  assert.match(columnProblemOf(CONTACT_TARGET, []) ?? "", /empty/);
  assert.equal(columnProblemOf({ kind: "crm", object: "deal" }, ["name", "amount", "matchKey"]), null);
  const request: ImportTarget = { kind: "request", path: "/v1/items" };
  assert.equal(columnProblemOf(request, ["name", "ticket.subject"]), null);
  assert.match(columnProblemOf(request, ["ticket", "ticket.subject"]) ?? "", /"ticket" is a value and also holds other columns/);
  assert.match(columnProblemOf(request, ["__proto__.polluted"]) ?? "", /can't be a key/);
});

test("contacts go a hundred to a createMany call, each row counted on its own", async () => {
  const { client, calls } = batchClientAnswering((records) => records.map((record) => ({ record: contactOf(record) })));

  const { progress } = await importFile("Batched", csvOf([CONTACT_COLUMNS, ...contactRows(250)]), CONTACT_COLUMNS, batchSenderFor(client, "Batched"), 1);

  assert.deepEqual(
    calls.map((records) => records.length),
    [100, 100, 50],
  );
  assert.equal(progress.sentRows, 250);
  assert.equal(progress.failedRows, 0);
});

test("a contact the CRM refused goes to the failed rows, and the others in its call are sent", async () => {
  const { client } = batchClientAnswering((records) =>
    records.map((record) =>
      record.emails?.[0]?.value === "person3@example.com"
        ? { error: { code: "PLATFORM_REFUSED", message: "Email address person3@example.com is invalid", details: { written: false } } }
        : { record: contactOf(record) },
    ),
  );

  const { progress } = await importFile("BatchRefused", csvOf([CONTACT_COLUMNS, ...contactRows(10)]), CONTACT_COLUMNS, batchSenderFor(client, "BatchRefused"), 1);

  assert.equal(progress.sentRows, 9);
  assert.equal(progress.failedRows, 1);
  const failed = failedRowsOf("BatchRefused");
  assert.ok(failed);
  const text = await readFile(failed.path, "utf8");
  assert.match(text, /person3@example\.com,PLATFORM_REFUSED,Email address person3@example\.com is invalid/);
});

test("contacts a call was asked to slow down for are sent again after the wait", async () => {
  const { client, calls } = batchClientAnswering((records, call) =>
    records.map((record, index) =>
      call === 1 && index % 2 === 0
        ? { error: { code: "PLATFORM_RATE_LIMITED", message: "HubSpot asked us to slow down", details: { retryAfterSeconds: 0, written: false } } }
        : { record: contactOf(record) },
    ),
  );

  const { progress } = await importFile("BatchWait", csvOf([CONTACT_COLUMNS, ...contactRows(10)]), CONTACT_COLUMNS, batchSenderFor(client, "BatchWait"), 1);

  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.length, 5);
  assert.equal(progress.sentRows, 10);
  assert.equal(progress.failedRows, 0);
});

test("a CRM that can't take many contacts at once gets them one per call", async () => {
  let creates = 0;
  const client = clientAnswering(async () => {
    creates += 1;
  });

  const { progress } = await importFile("NoBatches", csvOf([CONTACT_COLUMNS, ...contactRows(30)]), CONTACT_COLUMNS, batchSenderFor(client, "NoBatches"), 2);

  assert.equal(creates, 30);
  assert.equal(progress.sentRows, 30);
});

test("an Appnigma API from before createMany, with no such route, gets contacts one per call", async () => {
  let creates = 0;
  const client = clientAnswering(async () => {
    creates += 1;
  });
  client.crm.contacts.createMany = async () => {
    throw new SdkNotFoundError({ code: "INTERNAL_ERROR", message: "The Appnigma API answered 404", status: 404 });
  };

  const { progress } = await importFile("OlderApi", csvOf([CONTACT_COLUMNS, ...contactRows(30)]), CONTACT_COLUMNS, batchSenderFor(client, "OlderApi"), 2);

  assert.equal(creates, 30);
  assert.equal(progress.sentRows, 30);
});
