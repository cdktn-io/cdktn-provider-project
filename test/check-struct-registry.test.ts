/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { pathToFileURL } from "url";
import { StructDedupMode } from "../src";
import { synthSnapshot } from "./util/synth";
import { getProject } from "./util/test-project";

const SCRIPT = "scripts/check-struct-registry.js";
const PROVIDER = "registry.terraform.io/kreuzwerker/docker";

const script = synthSnapshot(
  getProject({ structDedup: { mode: StructDedupMode.COMPAT } })
)[SCRIPT];

const registry = (names: string[], provider = PROVIDER) =>
  [`# cdktn struct registry v1 ${provider}`, ...names].join("\n") + "\n";

// Shaped like 0.25.3 compat output: an owner keeps its classes, a folded
// struct keeps only its interface and a mapper forwarding to the owner's.
const source = (owners: string[]) =>
  owners
    .map(
      (o) =>
        `export interface ${o} {}\n` +
        `export function ${o[0].toLowerCase()}${o.slice(
          1
        )}ToTerraform(struct?: ${o}): any {}\n` +
        `export class ${o}OutputReference extends cdktn.ComplexObject {}\n` +
        `export class ${o}List extends cdktn.ComplexList {}\n`
    )
    .join("\n") +
  "export interface ContainerDeviceReadIops {}\n" +
  "export function containerDeviceReadIopsToTerraform(struct?: ContainerDeviceReadIops): any {\n" +
  "  return containerDeviceReadBpsToTerraform(struct);\n}\n";

let dir: string;

const git = (...args: string[]) => {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
};

const write = (rel: string, text: string) => {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

const release = (tag: string) => {
  git("add", "-A");
  git("commit", "-qm", tag, "--allow-empty");
  git("tag", tag);
};

const run = (env: NodeJS.ProcessEnv = {}, cwd = dir) =>
  spawnSync(process.execPath, [SCRIPT], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, STRUCT_REGISTRY_RESET: undefined, ...env },
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "struct-registry-"));
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgsign", "false");
  write(SCRIPT, script);
  write(
    "src/container/index.ts",
    source(["ContainerDeviceReadBps", "ContainerUpload"])
  );
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("passes when the registry covers src/ and nothing was released", () => {
  write(
    "struct-registry.txt",
    registry(["ContainerDeviceReadBps", "ContainerUpload"])
  );
  const r = run();
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
});

test("ignores folded structs, which own no classes", () => {
  write(
    "struct-registry.txt",
    registry(["ContainerDeviceReadBps", "ContainerUpload"])
  );
  expect(run().stdout).toContain("2 owners");
});

test("fails when the registry is missing", () => {
  const r = run();
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/struct-registry\.txt is missing.*0\.25\.3/);
});

test("fails when src/ has an owner the registry lacks", () => {
  // e.g. src/ regenerated without CDKTN_STRUCT_DEDUP_REGISTRY, or on old cdktn
  write("struct-registry.txt", registry(["ContainerDeviceReadBps"]));
  const r = run();
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/1 structs own classes.*\(ContainerUpload\)/);
});

test("fails on a file that is not a registry", () => {
  write("struct-registry.txt", "ContainerDeviceReadBps\n");
  const r = run();
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/not a cdktn struct registry/);
});

test("keeps names the last release registered, even if gone from src/", () => {
  write(
    "struct-registry.txt",
    registry(["ContainerDeviceReadBps", "ContainerGone", "ContainerUpload"])
  );
  release("v1.0.0");
  write(
    "struct-registry.txt",
    registry([
      "ContainerDeviceReadBps",
      "ContainerGone",
      "ContainerNew",
      "ContainerUpload",
    ])
  );
  const r = run();
  expect(r.status).toBe(0);
  expect(r.stdout).toContain("none dropped since v1.0.0");
});

test("fails when a name the last release registered is dropped", () => {
  write(
    "struct-registry.txt",
    registry(["ContainerDeviceReadBps", "ContainerGone", "ContainerUpload"])
  );
  release("v1.0.0");
  write(
    "struct-registry.txt",
    registry(["ContainerDeviceReadBps", "ContainerUpload"])
  );
  const r = run();
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/drops 1 names that v1\.0\.0 registered/);
});

test("fails when the registry changes provider", () => {
  write(
    "struct-registry.txt",
    registry(["ContainerDeviceReadBps", "ContainerUpload"])
  );
  release("v1.0.0");
  write(
    "struct-registry.txt",
    registry(
      ["ContainerDeviceReadBps", "ContainerUpload"],
      "registry.terraform.io/hashicorp/random"
    )
  );
  const r = run();
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/is for registry\.terraform\.io\/hashicorp\/random/);
});

test("passes on the first release with a registry", () => {
  release("v1.0.0");
  write(
    "struct-registry.txt",
    registry(["ContainerDeviceReadBps", "ContainerUpload"])
  );
  expect(run().status).toBe(0);
});

test("checks owners in every src/ subdirectory", () => {
  write("src/image/index.ts", source(["ImageBuild"]));
  write("src/data-docker-network/index.ts", source(["DataDockerNetworkIpam"]));
  write(
    "struct-registry.txt",
    registry(["ContainerDeviceReadBps", "ContainerUpload", "ImageBuild"])
  );
  const r = run();
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/1 structs own classes.*\(DataDockerNetworkIpam\)/);

  write(
    "struct-registry.txt",
    registry([
      "ContainerDeviceReadBps",
      "ContainerUpload",
      "DataDockerNetworkIpam",
      "ImageBuild",
    ])
  );
  expect(run().stdout).toContain("4 owners");
});

describe("says when it skips the only-grows check", () => {
  test("with no tag", () => {
    write(
      "struct-registry.txt",
      registry(["ContainerDeviceReadBps", "ContainerUpload"])
    );
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(
      "skipping the only-grows check: no release tag found"
    );
  });

  test("with only a non-release v* tag", () => {
    write(
      "struct-registry.txt",
      registry(["ContainerDeviceReadBps", "ContainerGone", "ContainerUpload"])
    );
    release("vnext");
    write(
      "struct-registry.txt",
      registry(["ContainerDeviceReadBps", "ContainerUpload"])
    );
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("no release tag found");
  });

  test("in a shallow clone that misses the release", () => {
    write(
      "struct-registry.txt",
      registry(["ContainerDeviceReadBps", "ContainerGone", "ContainerUpload"])
    );
    release("v1.0.0");
    write(
      "struct-registry.txt",
      registry(["ContainerDeviceReadBps", "ContainerUpload"])
    );
    git("add", "-A");
    git("commit", "-qm", "drop ContainerGone");
    expect(run().status).toBe(1);

    const shallow = join(dir, "shallow");
    git("clone", "-q", "--depth", "1", pathToFileURL(dir).href, shallow);
    const r = run({}, shallow);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("no release tag found");
  });
});

describe("STRUCT_REGISTRY_RESET=1", () => {
  beforeEach(() => {
    write(
      "struct-registry.txt",
      registry(["ContainerDeviceReadBps", "ContainerGone", "ContainerUpload"])
    );
    release("v1.0.0");
  });

  test("allows a new provider and dropped names", () => {
    write(
      "struct-registry.txt",
      registry(
        ["ContainerDeviceReadBps", "ContainerUpload"],
        "registry.opentofu.org/kreuzwerker/docker"
      )
    );
    expect(run().status).toBe(1);
    const r = run({ STRUCT_REGISTRY_RESET: "1" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(
      "skipping the only-grows check: STRUCT_REGISTRY_RESET=1"
    );
  });

  test("still checks that the registry covers src/", () => {
    write("struct-registry.txt", registry(["ContainerDeviceReadBps"]));
    const r = run({ STRUCT_REGISTRY_RESET: "1" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/\(ContainerUpload\)/);
  });
});
