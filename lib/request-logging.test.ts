import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));

import { ApiError, errorResponse } from "@/lib/api-contracts";
import { errorResponseBodyForLog } from "@/lib/request-logging";

const rejected = new ApiError({
  status: 400,
  code: "ambiguous_taxpayer_name",
  type: "validation_error",
  message: "Rejected.",
  param: "taxpayer",
  logReason: "unsupported_particle",
  logDetail: "rfc=SAPA words=A… SAN M… P…",
});

describe("errorResponseBodyForLog", () => {
  it("records the internal reason in the log without exposing it to the client", async () => {
    const response = errorResponse(rejected, "req_1");

    const logged = JSON.parse((await errorResponseBodyForLog(response, rejected.logReason, rejected.logDetail)) ?? "null");

    expect(logged).toMatchObject({
      internal_reason: "unsupported_particle",
      internal_detail: "rfc=SAPA words=A… SAN M… P…",
      error: { code: "ambiguous_taxpayer_name" },
      request_id: "req_1",
    });
    const sent = await response.text();
    expect(sent).not.toContain("unsupported_particle");
    expect(sent).not.toContain("rfc=SAPA");
  });

  it("logs the body unchanged when there is no internal reason", async () => {
    const response = errorResponse(new ApiError({
      status: 400, code: "missing_field", type: "validation_error", message: "Missing.",
    }), "req_2");

    expect(await errorResponseBodyForLog(response)).toBe(await response.clone().text());
  });

  it("does not log successful responses", async () => {
    expect(await errorResponseBodyForLog(new Response("{}", { status: 201 }), "ignored")).toBeNull();
  });
});
