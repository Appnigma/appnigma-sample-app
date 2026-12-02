import type {
  ClientEvent,
  ClientEventType,
  ConnectField,
  ConnectionStatus,
  CrmCompany,
  CrmContact,
  CrmContactInput,
  CrmDeal,
  DeleteEndCustomerOutput,
  EndCustomerEntry,
  FunctionEntry,
  GetLogicGoLiveStatusOutput,
  JsonObject,
  ListedClientEvent,
  LogicRun,
  PlatformConnectionType,
  PlatformCoverage,
  PlatformSupport,
  RunOutput,
  SdkClient,
  SdkObject,
  SyncHealth,
  SyncSettings,
  Webhook,
} from "@appnigma/sdk";

// What the server answers and the web app reads: the shapes both sides share.

// The app shell
type FeaturesOn = {
  portal: boolean;
  sync: boolean;
};

type AppInfo = {
  productName: string;
  brandColor: string;
  accounts: string[];
  signedInAs: string | null;
  callsAvailable: boolean;
  features: FeaturesOn;
};

type SdkCallRecord = {
  id: number;
  sdkMethod: string;
  httpMethod: string;
  path: string;
  status: number | null;
  durationMs: number;
  at: string;
};

// Integrations
type IntegrationStatus = ConnectionStatus | "not_connected";

// Whether a platform holds CRM records: its coverage says so, says not, or
// couldn't be read just now. Unknown still counts: its CRM calls answer for themselves.
type CrmData = "covered" | "unknown" | "none";

type Integration = {
  platform: string;
  label: string;
  logoUrl: string | null;
  support: PlatformSupport;
  crmData: CrmData;
  connectionType: PlatformConnectionType;
  status: IntegrationStatus;
};

type IntegrationDetail = Integration & {
  coverage: PlatformCoverage[];
  fields: ConnectField[];
  sync: SyncHealth | null;
};

type AccountDetail = {
  label: string;
  value: string;
};

// Customers: the connected CRM's records
type RecordKind = "contacts" | "companies" | "deals";

// Each list is read on its own: one the CRM refuses comes back empty, with why
// in plain words under problems, and the others still show.
type CustomerOverview = {
  platform: string | null;
  platformLabel: string | null;
  companies: CrmCompany[];
  contacts: CrmContact[];
  deals: CrmDeal[];
  problems: Partial<Record<RecordKind, string>>;
};

type CustomerRecord = { kind: "contacts"; record: CrmContact } | { kind: "companies"; record: CrmCompany } | { kind: "deals"; record: CrmDeal };

type RecordEdit =
  | { kind: "contacts"; platform: string; firstName: string; lastName: string; email: string; phone?: string }
  | { kind: "companies"; platform: string; name: string; domain?: string }
  | { kind: "deals"; platform: string; name: string; amount: number | null; closeDate: string | null };

// Actions: the ready-made jobs a platform has, each with the box its page
// draws for every field of its input, read from the input's JSON Schema
type ActionFieldType = "text" | "number" | "integer" | "boolean" | "choice" | "list" | "json";

type ActionField = {
  name: string;
  type: ActionFieldType;
  required: boolean;
  description: string | null;
  // The values a choice can take; empty for every other type.
  choices: string[];
};

type IntegrationAction = {
  name: string;
  description: string;
  // Null when the input is not one set of fields, such as one of several
  // shapes: the page then takes the whole input as JSON.
  fields: ActionField[] | null;
};

type ActionResult = {
  output: JsonObject;
};

// Calls, from Gong's ready-made actions
type RecordedCall = {
  id: string;
  title: string;
  startedAt: string;
  durationSeconds: number;
};

type TranscriptPart = {
  speakerId: string;
  speakerName?: string;
  sentences: { start: number; text: string }[];
};

// Custom logic: one workspace's own rules on one integration
type LogicStage = "writing" | "testing" | "ready" | "needs_change" | "not_built" | "going_live" | "live" | "failed";

// The one try on a sample record: whether it did what it should, in words.
type LogicTest = {
  passed: boolean;
  words: string;
  calls: string[];
};

type NewCustomLogic = {
  request: string;
  object: SdkObject;
  operation: "read" | "write";
  timing: "before" | "after";
};

type CustomLogicItem = {
  name: string;
  asked: string | null;
  summary: string | null;
  description: string | null;
  stage: LogicStage;
  reason: string | null;
  test: LogicTest | null;
  hasDraft: boolean;
  alwaysOn: boolean;
  on: boolean;
  logicId: string | null;
  version: number | null;
  startedAt: string | null;
};

type CustomLogicList = {
  logic: CustomLogicItem[];
  heldBack: string[];
};

type CustomLogicDraft = {
  code: string;
  revision: number;
  updatedAt: string;
  goingLive: boolean;
};

type CustomLogicDetail = {
  item: CustomLogicItem;
  liveCode: string | null;
  liveCodeSha: string | null;
  draft: CustomLogicDraft | null;
};

type CustomLogicGoLive = GetLogicGoLiveStatusOutput;

type CustomLogicSwitch = {
  on: boolean;
  runs: boolean;
};

type CustomLogicRuns = {
  runs: LogicRun[];
};

// Webhooks, alerts and the event log
type ReceivedEvent = {
  receivedAt: string;
  event: ClientEvent;
};

type NotificationSettings = {
  receiverUrl: string;
  secretKept: boolean;
  webhooks: Webhook[];
  eventTypes: ClientEventType[];
  alertEvents: ClientEventType[];
  sync: SyncSettings;
  received: ReceivedEvent[];
};

type CreatedWebhook = {
  webhook: Webhook;
  secret: string;
};

type EventLogPage = {
  events: ListedClientEvent[];
  nextCursor: string | null;
};

// This app's copy of its customers' records
type RecentChange = {
  object: SdkObject;
  recordId: string;
  name: string;
  updatedAt: string;
};

type RecentChanges = {
  // Whether keeping a copy is switched on at all.
  syncOn: boolean;
  // Whether this platform's changes can be copied: on, and the platform can list its changes by time.
  available: boolean;
  // When the background job last read this account, or null before its first read.
  lastReadAt: string | null;
  changes: RecentChange[];
};

// Admin: workspaces and your own functions
type WorkspacePage = {
  workspaces: EndCustomerEntry[];
  next: string | null;
};

type WorkspaceRemoval = DeleteEndCustomerOutput;

type FunctionList = {
  functions: FunctionEntry[];
};

type FunctionRun = {
  endCustomerId: string;
  platform: string;
  functionName: string;
  input: JsonObject;
};

type FunctionResult = RunOutput;

// Import: a CSV's rows, each sent to one connected integration with one SDK call

// Where each row goes: a CRM object, made with crm.<object>.create, or a path
// on the platform's own API, sent each row with request().
type ImportTarget = { kind: "crm"; object: SdkObject } | { kind: "request"; path: string };

type ImportState = "uploading" | "counting" | "sending" | "stopping" | "done" | "stopped" | "failed";

// What the page asks for: the integration, where its rows go, and the file's name.
type ImportChoice = {
  platform: string;
  name: string;
  object?: SdkObject;
  path?: string;
};

type ImportProgress = {
  platform: string;
  platformLabel: string;
  target: ImportTarget;
  fileName: string;
  state: ImportState;
  // Uploading, counting, sending or stopping: it can be stopped, not cleared.
  running: boolean;
  // Null until every row of the file has been counted.
  totalRows: number | null;
  sentRows: number;
  failedRows: number;
  leftRows: number | null;
  rowsPerMinute: number | null;
  // While the platform has asked to slow down: when sending starts again.
  waitingUntil: string | null;
  startedAt: string;
  finishedAt: string | null;
  // Why the import could not finish, in plain words.
  problem: string | null;
};

// A connected integration rows can go to, with the CRM objects it can make.
// With none, each row goes to a path on its own API instead.
type ImportDestination = {
  platform: string;
  label: string;
  logoUrl: string | null;
  objects: SdkObject[];
};

type ImportOptions = {
  destinations: ImportDestination[];
  // The columns a CSV can have for each CRM object: its field names.
  columns: Record<SdkObject, string[]>;
  maxRows: number;
  maxBytes: number;
};

// The import job's own shapes, used only on the server

type SentRow = { kind: "sent" };

type RefusedRow = { kind: "refused"; code: string; message: string };

// What one row's SDK call came to: made, refused, or asked to wait and send again.
type RowOutcome = SentRow | RefusedRow | { kind: "wait"; milliseconds: number };

type RowSender = (cells: string[]) => Promise<RowOutcome>;

// How an import's rows are sent: how many go to one call, and the call, which
// answers each row it was given, in order. CRM contacts go many to a call;
// everything else one.
type RowsSender = {
  batchSize: () => number;
  send: (rows: string[][]) => Promise<RowOutcome[]>;
};

// A row as read from the file: its place after the header, and its cells in column order.
type NumberedRow = { number: number; cells: string[] };

// The next row of the file, or null once there are none left.
type RowReader = () => Promise<NumberedRow | null>;

type FailedRowsWriter = {
  add: (row: NumberedRow, refusal: RefusedRow) => Promise<void>;
  close: () => Promise<void>;
};

type FailedRowsFile = {
  path: string;
  downloadName: string;
};

// One contact's answer from createMany: the contact made, or its own error.
type ContactWriteResult = { record: JsonObject } | { error: { code: string; message: string; details: JsonObject } };

// createMany: up to a hundred contacts in one call, each answered on its own, in order.
type ContactsWriter = (input: { endCustomerId: string; platform: string; records: CrmContactInput[] }) => Promise<{ results: ContactWriteResult[] }>;

// The calls an import makes. The app's one client has them, with createMany
// straight through the API; so can anything standing in for it.
type ImportClient = {
  crm: {
    contacts: Pick<SdkClient["crm"]["contacts"], "create"> & { createMany: ContactsWriter };
    companies: Pick<SdkClient["crm"]["companies"], "create">;
    deals: Pick<SdkClient["crm"]["deals"], "create">;
  };
  request: SdkClient["request"];
};

// What every row of one import is sent with.
type RowPlan = {
  endCustomerId: string;
  platform: string;
  target: ImportTarget;
  columns: string[];
};

type NewImport = {
  endCustomerId: string;
  platform: string;
  platformLabel: string;
  target: ImportTarget;
  fileName: string;
};

type ImportJob = NewImport & {
  uploadPath: string;
  failedRowsPath: string;
  state: ImportState;
  totalRows: number | null;
  sentRows: number;
  failedRows: number;
  startedAt: number;
  sendingStartedAt: number | null;
  finishedAt: number | null;
  // Every sender holds off until this time after a rate-limit answer.
  pausedUntil: number;
  problem: string | null;
  stop: AbortController;
};

export type {
  AccountDetail,
  ActionField,
  ActionFieldType,
  ActionResult,
  AppInfo,
  ContactsWriter,
  ContactWriteResult,
  CreatedWebhook,
  CrmData,
  CustomerOverview,
  CustomerRecord,
  CustomLogicDetail,
  CustomLogicDraft,
  CustomLogicGoLive,
  CustomLogicItem,
  CustomLogicList,
  CustomLogicRuns,
  CustomLogicSwitch,
  EventLogPage,
  FailedRowsFile,
  FailedRowsWriter,
  FeaturesOn,
  FunctionList,
  FunctionResult,
  FunctionRun,
  ImportChoice,
  ImportClient,
  ImportDestination,
  ImportJob,
  ImportOptions,
  ImportProgress,
  ImportState,
  ImportTarget,
  Integration,
  IntegrationAction,
  IntegrationDetail,
  IntegrationStatus,
  LogicStage,
  LogicTest,
  NewCustomLogic,
  NewImport,
  NotificationSettings,
  NumberedRow,
  ReceivedEvent,
  RecentChange,
  RecentChanges,
  RecordedCall,
  RecordEdit,
  RecordKind,
  RefusedRow,
  RowOutcome,
  RowPlan,
  RowReader,
  RowSender,
  RowsSender,
  SdkCallRecord,
  SentRow,
  TranscriptPart,
  WorkspacePage,
  WorkspaceRemoval,
};
