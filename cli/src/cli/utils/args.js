// Strict launcher argument parsing. Unknown args must error out BEFORE
// any self-heal install, process cleanup, or server spawn — a typo like
// `9router-pro bogus` or `--port abc` used to silently start the server
// on the default port after killing the instance already running there.

const DEFAULT_PORT = 20127;
const DEFAULT_HOST = "0.0.0.0";

function parsePort(value, label = "--port") {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`Invalid ${label} value: ${value === undefined ? "(missing)" : value} (expected an integer 1-65535)`);
  }
  return n;
}

function parseLauncherArgs(args) {
  const opts = {
    port: DEFAULT_PORT,
    host: DEFAULT_HOST,
    noBrowser: false,
    skipUpdate: false,
    showLog: false,
    trayMode: false,
    help: false,
    version: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const eq = a.indexOf("=");
    const flag = eq > 0 && a.startsWith("--") ? a.slice(0, eq) : a;
    const inlineValue = eq > 0 && a.startsWith("--") ? a.slice(eq + 1) : undefined;
    const takeValue = (label) => {
      const v = inlineValue !== undefined ? inlineValue : args[++i];
      if (v === undefined || v === "" || v.startsWith("-")) {
        throw new Error(`Missing value for ${label}`);
      }
      return v;
    };
    if (flag === "--port" || flag === "-p") opts.port = parsePort(takeValue("--port"));
    else if (flag === "--host" || flag === "-H") opts.host = takeValue("--host");
    else if (a === "--no-browser" || a === "-n") opts.noBrowser = true;
    else if (a === "--log" || a === "-l") opts.showLog = true;
    else if (a === "--skip-update") opts.skipUpdate = true;
    else if (a === "--tray" || a === "-t") opts.trayMode = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--version" || a === "-v") opts.version = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

module.exports = { DEFAULT_PORT, DEFAULT_HOST, parsePort, parseLauncherArgs };
