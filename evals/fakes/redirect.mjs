// Loaded into every node process the agent starts: Chrome is swapped for the instrumented or hung one,
// even when the agent types the real path itself.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const { spawn } = childProcess;
childProcess.spawn = (command, ...rest) => spawn(/Google Chrome$/.test(command) ? process.env.EVAL_CHROME : command, ...rest);
syncBuiltinESMExports();
