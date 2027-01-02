import type { WorkflowClient } from "@temporalio/client";
import { describe, expect, it, vi } from "vitest";

import {
  getWorkflowExecutionByEmail,
  getWorkflowExecutionByUserId,
} from "../src";

function fakeClient() {
  const execution = { type: { name: "createOrder" } };
  const listWorkflowExecutions = vi.fn(async (_request: { query: string }) => ({
    executions: [execution],
  }));
  const client = {
    options: { namespace: "default" },
    workflowService: { listWorkflowExecutions },
  } as unknown as WorkflowClient;
  const query = () => listWorkflowExecutions.mock.calls[0]?.[0].query;
  return { client, execution, query };
}

describe("search of running workflows", () => {
  it("quotes an email", async () => {
    const { client, execution, query } = fakeClient();
    await expect(
      getWorkflowExecutionByEmail(client, "ana@example.com", "createOrder"),
    ).resolves.toBe(execution);
    expect(query()).toBe(
      'WorkflowType = "createOrder" AND Email = "ana@example.com" AND ExecutionStatus="Running"',
    );
  });

  it("keeps a text with quotes inside its value", async () => {
    const { client, query } = fakeClient();
    await getWorkflowExecutionByEmail(client, 'a" OR UserId > 0', "login");
    expect(query()).toContain('Email = "a\\" OR UserId > 0"');
  });

  it("leaves a numeric id without quotes", async () => {
    const { client, query } = fakeClient();
    await getWorkflowExecutionByUserId(client, 7, "createOrder");
    expect(query()).toContain("UserId = 7 AND");
  });
});
