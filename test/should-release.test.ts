/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { synthSnapshot } from "./util/synth";
import { getProject } from "./util/test-project";

const SCRIPT = "scripts/should-release.js";
const REGISTRY = "struct-registry.txt";

const script = synthSnapshot(getProject())[SCRIPT];

const packageJson = (providerVersion = "3.6.0", cdktn = "^0.25.3") =>
  JSON.stringify({
    cdktn: { provider: { version: providerVersion } },
    peerDependencies: { cdktn },
  });

const registry = (...names: string[]) =>
  ["# cdktn struct registry v1 registry.terraform.io/kreuzwerker/docker"]
    .concat(names)
    .join("\n") + "\n";

let dir: string;

const git = (...args: string[]) => {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
};

const write = (rel: string, text: string) => {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

const release = () => {
  git("add", "-A");
  git("commit", "-qm", "release");
  git("tag", "v1.0.0");
};

// exit 0 releases, 1 skips
const run = () =>
  spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: "utf8" });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "should-release-"));
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgsign", "false");
  write(SCRIPT, script);
  write("package.json", packageJson());
  write("src/index.ts", "export class Container {}\n");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("skips when nothing relevant changed", () => {
  release();
  // e.g. copywrite header churn
  write("src/index.ts", "// header\nexport class Container {}\n");
  const r = run();
  expect(r.stdout).toContain("struct-registry.txt: absent => absent");
  expect(r.status).toBe(1);
});

test("releases a provider version change", () => {
  release();
  write("package.json", packageJson("3.7.0"));
  expect(run().status).toBe(0);
});

test("releases a struct dedup opt-in", () => {
  release();
  write(REGISTRY, registry("ContainerUpload"));
  const r = run();
  expect(r.stdout).toMatch(/struct-registry\.txt: absent => \w{12} <<CHANGED/);
  expect(r.status).toBe(0);
});

test("releases a struct dedup opt-out", () => {
  write(REGISTRY, registry("ContainerUpload"));
  release();
  rmSync(join(dir, REGISTRY));
  expect(run().status).toBe(0);
});

test("releases a rewritten registry", () => {
  write(REGISTRY, registry("ContainerUpload"));
  release();
  write(REGISTRY, registry("ContainerDeviceReadBps"));
  expect(run().status).toBe(0);
});

test("skips an unchanged registry", () => {
  write(REGISTRY, registry("ContainerUpload"));
  release();
  expect(run().status).toBe(1);
});
