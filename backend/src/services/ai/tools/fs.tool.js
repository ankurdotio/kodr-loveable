import { tool } from "@langchain/core/tools";
import axios from "axios";
import { directory, file, writeBatch, deleteBatch, validateServerUrl } from "../../../validators/fs.validator.js";

// Supply the authorized project's mini-server URL from the backend.
export function createFsTools({ projectId }) {
  const endpoint = validateServerUrl(`http://workshop-service-${projectId}:8357`);

  async function request(method, route, { path, data }, config) {
    const url = new URL(route, endpoint);
    if (path && path !== ".") url.searchParams.set("path", path);
    const headers = { Accept: "application/json" };
    const timeout = AbortSignal.timeout(10000);
    const signal = config?.signal
      ? AbortSignal.any([ timeout, config.signal ])
      : timeout;

    try {
      const response = await axios.request({
        url: url.href,
        method,
        headers,
        signal,
        maxRedirects: 0,
        responseType: "json",
        validateStatus: () => true,
        data,
      });
      if (response.status < 200 || response.status >= 300) {
        return JSON.stringify({ ok: false, status: response.status, path, error: response.data });
      }
      const body = response.data;
      const result = body;
      return JSON.stringify({ ok: result.ok, path, data: result });
    } catch (error) {
      if (config?.signal?.aborted) throw error;
      return JSON.stringify({
        ok: false, path,
        error: "No valid mini-server response. Check project state before retrying a write.",
      });
    }
  }

  const listFiles = tool(
    (input, config) => request("GET", "/api/fs/tree", input, config),
    {
      name: "list_files",
      description: "List files recursively. Omit path for the project root. Check truncated for incomplete results.",
      schema: directory,
    }
  );

  const readFile = tool(
    (input, config) => request("GET", "/api/fs/files", input, config),
    {
      name: "read_file",
      description: "Read one text file.",
      schema: file
    }
  );

  const writeFiles = tool(
    (data, config) => request("PUT", "/api/fs/files", { data }, config),
    {
      name: "write_files",
      description: "Write one or more complete text files. Create missing files and replace existing contents.",
      schema: writeBatch
    }
  );
  const deleteFiles = tool(
    (data, config) => request("DELETE", "/api/fs/files", { data }, config),
    {
      name: "delete_files",
      description: "Delete one or more paths. Directory deletion is recursive. Check deleted and notFound.",
      schema: deleteBatch
    }
  );

  return [ listFiles, readFile, writeFiles, deleteFiles ];
}
