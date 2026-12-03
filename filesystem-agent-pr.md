# feat(backend): add filesystem agent tools for preview workspaces

## Summary

Adds a backend agent that reads and edits files in a selected project’s preview workspace. LangChain tools call the mini HTTP server through Axios. LangGraph passes each tool result back to the model so it can complete multi-step requests, such as reading a component before editing it.

## Supported operations

| Tools | Endpoint | Behavior |
| --- | --- | --- |
| `list_files` | `GET /tree` | Lists files recursively and returns the truncation flag. |
| `read_file` | `GET /files?path=...` | Reads one text file. |
| `create_file`, `update_file`, `write_files` | `PUT /files` | Creates missing files and replaces the full contents of existing files, individually or in a batch. |
| `delete_file`, `delete_files` | `DELETE /files` | Deletes requested paths and reports deleted and missing paths separately. Directory deletion is recursive. |

## Implementation

- `fs.tool.js` defines seven tools and shares Axios request handling. The caller supplies the project URL and bearer token. Requests support cancellation and a 10-second timeout.
- `fs.validator.js` validates project-relative paths, file contents, and batch inputs with Zod. It rejects absolute paths, traversal segments, and paths under the top-level `.git`, `.next`, and `node_modules` directories.
- `fs.agent.js` binds the tools to the chat model and instructs it to read existing files before editing, group related writes, and report results confirmed by the server.
- The backend package manifest and lockfile include LangChain Core, LangGraph, Axios, and Zod.

## Testing

All 18 filesystem tests passed locally. They cover HTTP methods, routes, request bodies, bearer-token forwarding, batch operations, input validation, server errors, and the LangGraph tool-call loop.

Run from the repository root:

```bash
cd backend
node --test test/fs.test.js
```

The suite uses a mocked Axios transport and a scripted model. End-to-end verification against a running preview pod is pending.
