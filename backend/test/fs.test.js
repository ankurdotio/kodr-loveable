import assert from "node:assert/strict";
import test from "node:test";
import { AIMessage } from "@langchain/core/messages";
import axios from "axios";
import { createFsAgent } from "../src/services/ai/fs.agent.js";
import { createFsTools } from "../src/services/ai/tools/fs.tool.js";

const serverUrl = "http://project-a.test:8357";
const tools = Object.fromEntries(
  createFsTools({ serverUrl, token: "test-token" }).map(tool => [tool.name, tool])
);
const path = "src/Login & Profile.jsx";

// Mock only the transport so Axios still serializes the request body.
function mockServer(t, status, data) {
  const original = axios.defaults.adapter;
  const adapter = t.mock.fn(async () => ({ status, data }));
  axios.defaults.adapter = adapter;
  t.after(() => { axios.defaults.adapter = original; });
  return adapter;
}

const files = [{ path, content: "" }, { path: "app/page.js", content: "updated" }];
const paths = [path, "app/old"];
const cases = [
  ["list_files", "get", "/api/fs/tree", {}, undefined, { files: [path], truncated: true }],
  ["list_files", "get", "/api/fs/tree", { path: "." }, undefined, { files: [], truncated: false }],
  ["list_files", "get", "/api/fs/tree", { path: "app" }, undefined, { files: ["app/page.js"], truncated: false }],
  ["read_file", "get", "/api/fs/files", { path }, undefined, { path, size: 5, content: "hello" }],
  ["write_files", "put", "/api/fs/files", { files: [files[0]] }, { files: [files[0]] }, { written: [path] }],
  ["delete_files", "delete", "/api/fs/files", { paths: [path] }, { paths: [path] }, { deleted: [path], notFound: [] }],
  ["write_files", "put", "/api/fs/files", { files }, { files }, { written: [path, "app/page.js"] }],
  ["delete_files", "delete", "/api/fs/files", { paths }, { paths }, { deleted: [path], notFound: ["app/old"] }],
];

for (const [name, method, route, input, body, output] of cases) {
  test(`${name} sends ${method} ${route} for ${JSON.stringify(input)}`, async t => {
    const reply = { ok: true, ...output };
    const adapter = mockServer(t, 200, JSON.stringify(reply));
    const result = JSON.parse(await tools[name].invoke(input));
    assert.equal(result.ok, true);
    assert.deepEqual(result.data, reply);
    assert.equal(adapter.mock.callCount(), 1);
    const [request] = adapter.mock.calls[0].arguments;
    const expectedUrl = new URL(route, serverUrl);
    if (method === "get" && input.path && input.path !== ".") {
      expectedUrl.searchParams.set("path", input.path);
    }
    assert.equal(request.url, expectedUrl.href);
    assert.equal(request.method, method);
    assert.equal(request.headers.Authorization, "Bearer test-token");
    assert.equal(request.data, JSON.stringify(body));
  });
}

test("invalid paths and missing content are rejected before sending a request", async t => {
  const adapter = mockServer(t, 200, "{}");
  for (const invalidPath of ["../private", "/etc", ".", "src//file", ".git/config", ".next/cache", "node_modules/pkg"]) {
    await assert.rejects(tools.read_file.invoke({ path: invalidPath }));
  }
  await assert.rejects(tools.write_files.invoke({ files: [{ path }] }));
  await assert.rejects(tools.write_files.invoke({ files: [{ path, content: 42 }] }));
  await assert.rejects(tools.write_files.invoke({ files: [...files, { path: "../bad", content: "" }] }));
  await assert.rejects(tools.delete_files.invoke({ paths: [...paths, ".git"] }));
  assert.equal(adapter.mock.callCount(), 0);
  assert.throws(() => createFsTools({ serverUrl: "file:///workspace" }), /HTTP/);
});

for (const status of [400, 401, 403, 404, 413, 503]) {
  test(`mini-server HTTP ${status} is reported to the agent`, async t => {
    mockServer(t, status, JSON.stringify({ ok: false, error: "Request failed" }));
    const result = JSON.parse(await tools.read_file.invoke({ path }));
    assert.equal(result.ok, false);
    assert.equal(result.status, status);
  });
}

test("invalid JSON and connection failures produce an unsuccessful tool result", async t => {
  const adapter = mockServer(t, 200, "invalid JSON");
  assert.equal(JSON.parse(await tools.read_file.invoke({ path })).ok, false);
  adapter.mock.mockImplementation(() => { throw new Error("Connection refused"); });
  assert.equal(JSON.parse(await tools.read_file.invoke({ path })).ok, false);
});

test("the agent executes a tool and passes its result back to the model", async t => {
  const adapter = mockServer(t, 200, JSON.stringify({ ok: true, path, size: 22, content: "Hello from the project" }));
  const model = {
    bindTools(availableTools) {
      assert.deepEqual(availableTools.map(tool => tool.name).sort(), ["delete_files", "list_files", "read_file", "write_files"]);
      return { invoke(messages) {
        const last = messages.at(-1);
        if (last.getType() === "human") {
          return new AIMessage({
            content: "",
            tool_calls: [{ id: "read-1", name: "read_file", args: { path } }],
          });
        }
        assert.equal(last.tool_call_id, "read-1");
        return new AIMessage(JSON.parse(last.content).data.content);
      } };
    },
  };
  const agent = createFsAgent({ model, serverUrl });
  const result = await agent.invoke({ messages: [{ role: "user", content: "Read the file." }] });
  assert.equal(result.messages.at(-1).content, "Hello from the project");
  assert.equal(adapter.mock.callCount(), 1);
});
