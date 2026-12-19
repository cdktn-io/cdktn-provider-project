/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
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

const run = () =>
  spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: "utf8" });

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
