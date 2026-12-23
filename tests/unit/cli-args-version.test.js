// CLI audit 2026-12-23: launcher arg parsing + version compare.
// Regression: unknown args / --port abc used to start the server on the
// default port (killing the running instance first), and compareVersions
// turned "109-pro" into NaN so pro.N updates never registered.
import { describe, expect, it } from "vitest";

import args from "../../cli/src/cli/utils/args.js";
import version from "../../cli/src/cli/utils/version.js";

const { parseLauncherArgs, parsePort } = args;
const { compareVersions } = version;

describe("compareVersions (pro suffix)", () => {
  it("orders pro.N bumps", () => {
    expect(compareVersions("0.5.109-pro.41", "0.5.109-pro.40")).toBe(1);
    expect(compareVersions("0.5.109-pro.40", "0.5.109-pro.41")).toBe(-1);
    expect(compareVersions("0.5.109-pro.40", "0.5.109-pro.40")).toBe(0);
  });
  it("orders patch bumps with pro suffix", () => {
    expect(compareVersions("0.5.110-pro.1", "0.5.109-pro.40")).toBe(1);
    expect(compareVersions("v0.6.0", "0.5.109-pro.40")).toBe(1);
  });
  it("unparsable versions compare equal (no phantom update)", () => {
    expect(compareVersions("garbage", "0.5.109-pro.40")).toBe(0);
    expect(compareVersions(null, "0.5.109-pro.40")).toBe(0);
  });
});

describe("parsePort", () => {
  it("accepts valid ports", () => {
    expect(parsePort("20127")).toBe(20127);
    expect(parsePort(1)).toBe(1);
    expect(parsePort(65535)).toBe(65535);
  });
  it("rejects invalid ports", () => {
    for (const v of ["abc", "0", "-1", "65536", "99999", "20127.5", "", undefined, null]) {
      expect(() => parsePort(v)).toThrow(/Invalid --port/);
    }
  });
});

describe("parseLauncherArgs", () => {
  it("defaults", () => {
    expect(parseLauncherArgs([])).toMatchObject({
      port: 20127, host: "0.0.0.0", noBrowser: false, trayMode: false,
    });
  });
  it("parses flags incl. = form", () => {
    expect(parseLauncherArgs(["--port=20199", "--host", "127.0.0.1", "-n", "-t", "--skip-update", "-l"]))
      .toMatchObject({ port: 20199, host: "127.0.0.1", noBrowser: true, trayMode: true, skipUpdate: true, showLog: true });
    expect(parseLauncherArgs(["-p", "8080"])).toMatchObject({ port: 8080 });
  });
  it("help/version flags", () => {
    expect(parseLauncherArgs(["--help"]).help).toBe(true);
    expect(parseLauncherArgs(["-v"]).version).toBe(true);
  });
  it("rejects unknown args instead of starting the server", () => {
    expect(() => parseLauncherArgs(["bogus"])).toThrow(/Unknown argument: bogus/);
    expect(() => parseLauncherArgs(["--bogus"])).toThrow(/Unknown argument/);
    expect(() => parseLauncherArgs(["doctorx"])).toThrow(/Unknown argument/);
  });
  it("rejects bad/missing port and host values", () => {
    expect(() => parseLauncherArgs(["--port", "abc"])).toThrow(/Invalid --port/);
    expect(() => parseLauncherArgs(["--port", "99999"])).toThrow(/Invalid --port/);
    expect(() => parseLauncherArgs(["--port"])).toThrow(/Missing value/);
    expect(() => parseLauncherArgs(["--host"])).toThrow(/Missing value/);
    expect(() => parseLauncherArgs(["--host", "--skip-update"])).toThrow(/Missing value/);
  });
});
