/**
 * `9router setup` — guided first-run wizard. Asks for the server port and
 * (optionally) a dashboard password, shows the EXACT file content that
 * would be written (password masked in the preview), and writes .env.local
 * in the current directory only after confirmation. Refuses to overwrite
 * an existing .env.local without --force. Never prints the password.
 */

const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { parsePort, DEFAULT_PORT } = require("../utils/args");

const HELP = `
Usage: 9router setup [--force] [--port <n>]

Guided first-run setup: port + dashboard password, previewed before writing.

  9router setup               # interactive wizard
  9router setup --port 20127  # skip the port question
  9router setup --force       # overwrite an existing .env.local
`;

// Line queue over one readline: piped stdin delivers every line at once,
// and rl.question drops lines that arrive while no question is pending.
function makeAsker(rl) {
  const lines = [];
  const waiters = [];
  let closed = false;
  rl.on("line", (line) => {
    const w = waiters.shift();
    if (w) w.resolve(line.trim());
    else lines.push(line.trim());
  });
  rl.on("close", () => {
    closed = true;
    while (waiters.length) {
      waiters.shift().reject(new Error("Setup aborted: input ended (EOF) before an answer was given. Nothing was written."));
    }
  });
  return {
    ask(question) {
      process.stdout.write(question);
      if (lines.length) return Promise.resolve(lines.shift());
      if (closed) return Promise.reject(new Error("Setup aborted: input ended (EOF) before an answer was given. Nothing was written."));
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
  };
}

// Masked prompt: echoes '*' per keystroke (raw mode), restores on done.
function askSecret(rl, asker, question) {
  // Piped stdin has no echo to mask — read a plain line through readline
  // (the raw-mode path below would race readline's buffering and hang).
  if (!process.stdin.isTTY) return asker.ask(question);
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(question);
    let value = "";
    const wasRaw = stdin.isRaw;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    const onData = (chunk) => {
      const s = chunk.toString("utf8");
      for (const ch of s) {
        if (ch === "\r" || ch === "\n") {
          stdout.write("\n");
          if (stdin.isTTY) stdin.setRawMode(!!wasRaw);
          stdin.pause();
          stdin.removeListener("data", onData);
          resolve(value);
          return;
        }
        if (ch === "\u0003") { // Ctrl-C
          if (stdin.isTTY) stdin.setRawMode(!!wasRaw);
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length) { value = value.slice(0, -1); stdout.write("\b \b"); }
        } else if (ch >= " ") {
          value += ch;
          stdout.write("*");
        }
      }
    };
    const onEnd = () => {
      stdin.removeListener("data", onData);
      if (stdin.isTTY) stdin.setRawMode(!!wasRaw);
      reject(new Error("Setup aborted: input ended (EOF) before an answer was given. Nothing was written."));
    };
    stdin.once("end", onEnd);
    const origResolve = resolve;
    resolve = (v) => { stdin.removeListener("end", onEnd); origResolve(v); };
    stdin.on("data", onData);
    rl.pause();
  });
}

async function run(argv) {
  const opts = { force: false, port: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") opts.force = true;
    else if (a === "--port") {
      opts.port = parsePort(argv[++i]);
    } else if (a === "-h" || a === "--help") { console.log(HELP); return 0; }
    else throw new Error(`Unknown option: ${a}`);
  }

  const target = path.join(process.cwd(), ".env.local");
  if (fs.existsSync(target) && !opts.force) {
    console.error(`❌ ${target} already exists. Re-run with --force to overwrite, or delete it first.`);
    return 1;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const asker = makeAsker(rl);
  console.log("\n9Router Pro setup — guided wizard (nothing is written until you confirm).\n");
  let port = opts.port;
  if (!port) {
    const answer = await asker.ask(`Server port [${DEFAULT_PORT}]: `);
    try {
      port = answer ? parsePort(answer, "port") : DEFAULT_PORT;
    } catch (err) { rl.close(); throw err; }
  }
  const password = await askSecret(rl, asker, "Dashboard password (empty = keep the built-in default, change it later from the dashboard): ");

  const lines = [`PORT=${port}`];
  if (password) lines.push(`INITIAL_PASSWORD=<your password, as typed>`);
  const content = lines.join("\n") + "\n";
  const realContent = [`PORT=${port}`, ...(password ? [`INITIAL_PASSWORD=${password}`] : [])].join("\n") + "\n";

  console.log("\nThis is exactly what will be written to .env.local (password masked here):\n");
  console.log("---");
  console.log(content.trim());
  console.log("---");

  let confirm;
  try {
    confirm = await asker.ask("Write this file? [y/N]: ");
  } finally {
    rl.close();
  }
  if (confirm.toLowerCase() !== "y" && confirm.toLowerCase() !== "yes") {
    console.log("Aborted — nothing was written.");
    return 0;
  }
  fs.writeFileSync(target, realContent, { mode: 0o600 });
  console.log(`\n✅ Wrote ${target} (owner-only permissions).`);
  console.log("Next: start the server, then run `9router doctor` to verify, and `9router dry-run --url http://localhost:" + port + "` before wiring CLI tools.");
  return 0;
}

module.exports = { run };
