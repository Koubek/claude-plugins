// Python probes (.py): python3 (python on Windows) from the trusted PATH, without PYTHON* variables, user site or bytecode.
// The snapshot root stays on sys.path so probes can import the project's modules.
import { runProcess } from './common.mjs';
import { findProgram, UserError, windows } from '../util.mjs';

const name = windows ? 'python' : 'python3';

export default {
  id: 'python',
  match: (file) => /\.py$/i.test(file),
  prepare: () => {
    const binary = findProgram(name);
    if (!binary) throw new UserError(`${name} is not on PATH: the Python adapter cannot run.`);
    return { binary };
  },
  runtime: () => name,
  observe: ({ cwd, probeName, timeoutMs, env, context }) => runProcess(context.binary, ['-E', '-s', '-B', probeName], { cwd, env, timeoutMs }),
};
