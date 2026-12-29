// Create a token for testing the mini server by hand.
// Signed exactly like the backend's issuePreviewToken (backend/src/utils/jwt.js):
// { sub: <user id>, projectId } with issuer "kodr", audience "kodr-preview" and an expiry.
//
// Usage (from pods/server):
//   PREVIEW_TOKEN_SECRET=<same secret as the server> node scripts/make-token.js <projectId> [expiresIn] [userId]
//   e.g. node scripts/make-token.js test 1h
//   userId is a 24-hex MongoDB id (default 000000000000000000000001)
import jwt from "jsonwebtoken";

const [projectId, expiresIn = "1h", userId = "000000000000000000000001"] = process.argv.slice(2);
const secret = process.env.PREVIEW_TOKEN_SECRET || "";

if (!projectId) {
  console.error("usage: node scripts/make-token.js <projectId> [expiresIn] [userId]");
  process.exit(1);
}
if (!/^[a-f0-9]{24}$/i.test(userId)) {
  console.error("userId must be a 24-character hex id (like a MongoDB ObjectId)");
  process.exit(1);
}
if (secret.length < 32) {
  console.error("PREVIEW_TOKEN_SECRET must be set (at least 32 characters)");
  process.exit(1);
}

console.log(
  jwt.sign({ sub: userId, projectId }, secret, {
    algorithm: "HS256",
    issuer: "kodr",
    audience: "kodr-preview",
    expiresIn,
  })
);
