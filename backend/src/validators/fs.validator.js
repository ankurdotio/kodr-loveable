import { z } from "zod";

const blockedRoots = new Set([ "node_modules", ".next", ".git" ]);
const relativePath = z.string().min(1).refine(
  (path) => !/[\\:\x00-\x1f]/.test(path) &&
    !blockedRoots.has(path.split("/")[ 0 ]) &&
    path.split("/").every((part) => part && part !== "." && part !== ".."),
  "Use a project-relative path such as src/App.jsx."
);

export const file = z.object({ path: relativePath });
export const fileWithContent = file.extend({ content: z.string() });
export const directory = z.object({
  path: z.union([ z.literal("."), relativePath ]).optional().describe('The path of the directory relative to the project root')
});
export const writeBatch = z.object({
  files: z.array(fileWithContent).min(1)
});
export const deleteBatch = z.object({ paths: z.array(relativePath).min(1) });

export function validateServerUrl(serverUrl) {
  const endpoint = new URL(serverUrl);
  if (![ "http:", "https:" ].includes(endpoint.protocol)) {
    throw new Error("The mini server requires an HTTP or HTTPS URL.");
  }
  return endpoint;
}
