// Preloaded into the CLI: opening the file named by DENY_READ fails with EACCES.
// chmod 000 cannot do that on Windows.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const real = fs.createReadStream;
fs.createReadStream = (path, options) => {
  if (!String(path).endsWith(process.env.DENY_READ)) return real(path, options);
  const error = Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: "EACCES" });
  const open = (...args) => process.nextTick(args.at(-1), error);
  return real(path, { ...(typeof options === "string" ? { encoding: options } : options), fs: { open, read: fs.read, close: fs.close } });
};
syncBuiltinESMExports();
