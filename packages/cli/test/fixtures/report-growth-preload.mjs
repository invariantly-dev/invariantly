import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";

const open = fs.open;
const limit = 64 * 1024 * 1024;
const report = '{"testResults":[]}';

fs.open = async (path, ...args) => {
  if (path !== process.env.INVARIANTLY_GROWING_REPORT) return open(path, ...args);

  const handle = await open(path, ...args);
  let offset = 0;
  // Keep the real descriptor's stat and close. Simulate growth only during reads.
  handle.read = async (buffer) => {
    const bytesRead = Math.min(buffer.length, limit + 1 - offset);
    buffer.fill(" ", 0, bytesRead);
    if (offset < report.length) buffer.write(report.slice(offset), 0, bytesRead);
    offset += bytesRead;
    return { bytesRead, buffer };
  };
  return handle;
};
syncBuiltinESMExports();
