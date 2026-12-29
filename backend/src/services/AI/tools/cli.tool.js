
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

const DEFAULT_COMMAND_TIMEOUT_MS = 120000;
const HTTP_TIMEOUT_BUFFER_MS = 5000;
const MAX_COMMAND_TIMEOUT_MS = 300000;

const executeCommandSchema = z.object({
  command: z.string().trim().min(1).describe('The command to execute'),
  args: z.array(z.string()).default([]).describe('The arguments for the command'),
  timeoutMs: z.number().int().positive().max(MAX_COMMAND_TIMEOUT_MS).optional().describe('The timeout for the command in milliseconds'),
});

const execResponseSchema = z.object({
  ok: z.boolean(),
  command: z.string().min(1),
  args: z.array(z.string()),
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: z.number().nonnegative(),
});

function resolveExecUrl(projectId, options = {}) {
  const baseUrl = options.baseUrl || `http://workshop-service-${projectId}:8357`;

  if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
    throw new Error('Mini HTTP Server base URL must be a non-empty string');
  }

  return `${baseUrl.trim().replace(/\/+$/, '')}/api/cli/exec`;
}

function createErrorResult(input, error, extra = {}) {
  return {
    ok: false,
    command: input.command,
    args: input.args ?? [],
    exitCode: null,
    timedOut: false,
    stdout: '',
    stderr: '',
    error,
    ...extra,
  };
}

export async function executeProjectCommand(execUrl, input, options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;

  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch API is unavailable');
  }

  const body = {
    command: input.command,
    args: input.args ?? [],
    ...(input.timeoutMs !== undefined && { timeoutMs: input.timeoutMs }),
  };

  const commandTimeoutMs = input.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const minimumRequestTimeoutMs = commandTimeoutMs + HTTP_TIMEOUT_BUFFER_MS;

  const requestTimeoutMs = Math.max(
    options.requestTimeoutMs ?? minimumRequestTimeoutMs,
    minimumRequestTimeoutMs,
  );

  let response;
  let rawText;

  try {
    response = await fetchImpl(execUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...options.headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });

    rawText = await response.text();
  } catch (error) {
    const timedOut =
      error?.name === 'TimeoutError' || error?.name === 'AbortError';

    const message = timedOut
      ? response
        ? `Timed out reading response after ${requestTimeoutMs}ms`
        : `Request timed out after ${requestTimeoutMs}ms`
      : `Mini HTTP Server request failed: ${error?.message || 'Unknown error'}`;

    return createErrorResult(body, message, {
      timedOut,
      ...(response && { httpStatus: response.status }),
    });
  }

  if (!response.ok) {
    return createErrorResult(
      body,
      `Mini HTTP Server returned HTTP ${response.status}`,
      { stderr: rawText, httpStatus: response.status },
    );
  }

  let payload;

  try {
    payload = JSON.parse(rawText);
  } catch {
    return createErrorResult(body, 'Mini HTTP Server returned invalid JSON', {
      stderr: rawText,
    });
  }

  const parsed = execResponseSchema.safeParse(payload);

  if (!parsed.success) {
    const issue = parsed.error.issues[ 0 ];

    return createErrorResult(
      body,
      `Malformed /api/cli/exec response at "${issue.path.join('.') || 'root'}": ${issue.message}`,
      { stderr: rawText },
    );
  }

  return parsed.data;
}

export function createCliTools(projectId, options = {}) {
  if (typeof projectId !== 'string' || !projectId.trim()) {
    throw new Error('projectId must be a non-empty string');
  }

  projectId = projectId.trim();

  if (!options.baseUrl && typeof options.resolveBaseUrl !== 'function') {
    if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) {
      throw new Error('Invalid projectId for URL routing');
    }
  }

  const execUrl = resolveExecUrl(projectId, options);

  const executeCommandTool = tool(
    async (input) => {
      const result = await executeProjectCommand(execUrl, input, options);
      return JSON.stringify(result);
    },
    {
      name: 'execute_command',
      description:
        'Execute an allowed npm CLI command inside the project workspace. ' +
        'Allowed commands: npm install, npm i, npm add, npm uninstall, npm un, ' +
        'npm remove, npm rm, npm ls, npm list, npm outdated, and npm run lint. ' +
        'Returns execution status, exit code, stdout, stderr, and duration.',
      schema: executeCommandSchema,
    },
  );

  return [ executeCommandTool ];
}
