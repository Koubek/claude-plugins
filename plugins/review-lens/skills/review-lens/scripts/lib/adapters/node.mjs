// Node.js probes (.mjs, .cjs, .js) run with the same Node that runs Review Lens, from the snapshot root.
import { runProcess } from './common.mjs';

export default {
  id: 'node',
  match: (file) => /\.(mjs|cjs|js)$/i.test(file),
  runtime: () => `node ${process.version}`,
  observe: ({ cwd, probeName, timeoutMs, env }) => runProcess(process.execPath, [probeName], { cwd, env, timeoutMs }),
};
