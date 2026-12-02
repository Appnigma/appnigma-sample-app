import { SdkError, SdkNotAvailableError, SdkNotFoundError, SdkRateLimitError, SdkServerError } from "@appnigma/sdk";
import { z } from "zod";
import { appnigma } from "../appnigma.js";
import { CREATE_MANY_PATH, DEFAULT_API_URL, RETRY_AFTER_HEADER } from "../constants/imports.js";
import type { ContactsWriter, ImportClient } from "../types.js";
import { recordSdkCalls } from "../under-the-hood.js";

// createMany straight through the Appnigma API, ahead of the SDK: up to a
// hundred contacts in one call, each answered on its own. Refusals come back
// as the SDK's own errors, so an import treats them as it treats any other
// call's.

const jsonObject = z.record(z.string(), z.json());

const createManyAnswer = z.object({
  results: z.array(
    z.union([
      z.object({ record: jsonObject }),
      z.object({ error: z.object({ code: z.string(), message: z.string(), details: jsonObject }) }),
    ]),
  ),
});

// A refused call, as the API answers it.
const refusal = z.object({ error: z.object({ code: z.string().min(1), message: z.string() }) });

const send = recordSdkCalls(fetch);

const refusalOf = (response: Response, refused: z.infer<typeof refusal> | null): SdkError => {
  const body = refused?.error;
  const init = {
    code: body?.code ?? "INTERNAL_ERROR",
    message: body?.message ?? `The Appnigma API answered ${response.status}`,
    status: response.status,
  };
  if (response.status === 409) return new SdkNotAvailableError(init);
  if (response.status === 404) return new SdkNotFoundError(init);
  if (response.status === 429) {
    const seconds = Number(response.headers.get(RETRY_AFTER_HEADER));
    return new SdkRateLimitError({ ...init, retryAfterSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null });
  }
  return response.status >= 500 ? new SdkServerError(init) : new SdkError(init);
};

const createContacts: ContactsWriter = async (input) => {
  const response = await send(`${process.env.APPNIGMA_API_URL ?? DEFAULT_API_URL}${CREATE_MANY_PATH}`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.APPNIGMA_SDK_KEY ?? ""}`, "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const refused = refusal.safeParse(body);
    throw refusalOf(response, refused.success ? refused.data : null);
  }
  return createManyAnswer.parse(body);
};

// The app's client for an import: the SDK, with createMany from above.
const importClient: ImportClient = {
  crm: {
    contacts: { create: (input) => appnigma.crm.contacts.create(input), createMany: createContacts },
    companies: { create: (input) => appnigma.crm.companies.create(input) },
    deals: { create: (input) => appnigma.crm.deals.create(input) },
  },
  request: (input) => appnigma.request(input),
};

export { importClient };
