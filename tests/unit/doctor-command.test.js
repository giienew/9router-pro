// 9Router Pro — pro.32 B8: `9router doctor` checks (pure helpers).
// Socket-owner parsing runs against a fixture /proc tree, never the live one.
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import doctor from "../../cli/src/cli/commands/doctor.js";

const {
  parseProcNetTcp,
  findSocketOwner,
  checkDbFile,
  readFailedBindMarker,
  fixForPort,
  isPidAlive,
  readPidFile,
} = doctor;

const TCP_SAMPLE = [
  "  sl  local_address rem_address   st tx_queue:rx_queue tr:tm->when retrnsmt   uid  timeout inode",
  "   0: 0100007F:4E9F 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0",
  "   1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 99999 1 0000000000000000 100 0 0 10 0",
].join("\n");

describe("parseProcNetTcp", () => {
  it("finds listening inodes for a port (hex, case-insensitive)", () => {
    expect(parseProcNetTcp(TCP_SAMPLE, 20127)).toEqual([{ inode: "12345", state: "0A" }]);
    expect(parseProcNetTcp(TCP_SAMPLE, 8080)).toEqual([{ inode: "99999", state: "0A" }]);
    expect(parseProcNetTcp(TCP_SAMPLE, 9999)).toEqual([]);
    expect(parseProcNetTcp("", 20127)).toEqual([]);
    expect(parseProcNetTcp(null, 20127)).toEqual([]);
  });
});

describe("findSocketOwner (fixture /proc)", () => {
  let procRoot;
  beforeEach(() => {
    procRoot = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-proc-"));
    fs.mkdirSync(path.join(procRoot, "net"), { recursive: true });
    fs.writeFileSync(path.join(procRoot, "net", "tcp"), TCP_SAMPLE);
    fs.writeFileSync(path.join(procRoot, "net", "tcp6"), "");
    const pidDir = path.join(procRoot, "4242", "fd");
    fs.mkdirSync(pidDir, { recursive: true });
    fs.writeFileSync(path.join(procRoot, "4242", "cmdline"), "node\0custom-server.js\0--port\0" + "20127\0");
    fs.writeFileSync(path.join(procRoot, "4242", "status"), "Name:\tnode\nUid:\t1000\t1000\t1000\t1000\n");
    fs.symlinkSync("socket:[12345]", path.join(pidDir, "7"));
    fs.symlinkSync("/dev/null", path.join(pidDir, "0"));
  });
  afterEach(() => fs.rmSync(procRoot, { recursive: true, force: true }));

  it("resolves pid + uid + cmdline from the socket inode", () => {
    const owner = findSocketOwner(20127, { procRoot });
    expect(owner).toMatchObject({ pid: 4242, uid: "1000" });
    expect(owner.cmdline).toContain("custom-server.js");
  });

  it("returns null when nobody listens on the port", () => {
    expect(findSocketOwner(9999, { procRoot })).toBe(null);
  });
});

describe("checkDbFile", () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-db-")); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("ok for a real SQLite header, warn when missing, fail on bad header", () => {
    const good = path.join(dir, "good.sqlite");
    fs.writeFileSync(good, Buffer.concat([Buffer.from("SQLite format 3\0", "latin1"), Buffer.alloc(100)]));
    expect(checkDbFile(good, dir).status).toBe("ok");

    const missing = checkDbFile(path.join(dir, "nope.sqlite"), dir);
    expect(missing.status).toBe("warn");
    expect(missing.fix).toMatch(/start the server/);

    const bad = path.join(dir, "bad.sqlite");
    fs.writeFileSync(bad, Buffer.alloc(64, 0x41));
    const badRes = checkDbFile(bad, dir);
    expect(badRes.status).toBe("fail");
    expect(badRes.fix).toMatch(/restore the newest backup/);
  });
});

describe("readFailedBindMarker", () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-marker-")); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("absent → not present; present → parsed fields", () => {
    const marker = path.join(dir, "failed-bind.json");
    expect(readFailedBindMarker(marker).present).toBe(false);
    fs.writeFileSync(marker, JSON.stringify({ port: 20127, pid: 4242, error: "EADDRINUSE", at: "2026-12-02T00:00:00Z" }));
    const read = readFailedBindMarker(marker);
    expect(read.present).toBe(true);
    expect(read.port).toBe(20127);
    expect(read.error).toBe("EADDRINUSE");
  });
});

describe("fixForPort + pid helpers", () => {
  it("fuser on Linux/macOS, netstat + taskkill on Windows", () => {
    expect(fixForPort(20127, "linux")).toBe("fuser -k 20127/tcp");
    expect(fixForPort(20127, "darwin")).toBe("fuser -k 20127/tcp");
    expect(fixForPort(20127, "win32")).toContain("netstat -ano | findstr :20127");
    expect(fixForPort(20127, "win32")).toContain("taskkill /PID <pid> /F");
  });

  it("isPidAlive is true for this process, false for a dead pid", () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(999999)).toBe(false);
    expect(isPidAlive(0)).toBe(false);
    expect(isPidAlive(NaN)).toBe(false);
  });

  it("readPidFile parses ints and rejects junk", () => {
    const file = path.join(os.tmpdir(), `doctor-pid-${process.pid}.pid`);
    fs.writeFileSync(file, "4242\n");
    expect(readPidFile(file)).toBe(4242);
    fs.writeFileSync(file, "not-a-pid");
    expect(readPidFile(file)).toBe(null);
    expect(readPidFile(path.join(os.tmpdir(), "doctor-pid-missing.pid"))).toBe(null);
    fs.rmSync(file, { force: true });
  });
});
