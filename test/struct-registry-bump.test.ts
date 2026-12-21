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

const SCRIPT = "scripts/struct-registry-bump.js";
const REGISTRY = "struct-registry.txt";
const PROVIDER = "registry.terraform.io/kreuzwerker/docker";

const script = synthSnapshot(getProject())[SCRIPT];

const registry = (names: string[], provider = PROVIDER) =>
  [`# cdktn struct registry v1 ${provider}`, ...names].join("\n") + "\n";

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

const bump = (tag = "v1.0.0") => {
  const r = spawnSync(process.execPath, [SCRIPT], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, LATEST_TAG: tag },
  });
  expect(r.status).toBe(0);
  return r.stdout;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "struct-registry-bump-"));
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgsign", "false");
  write(SCRIPT, script);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("forces a major", () => {
  test("on an opt-in", () => {
    release();
    write(REGISTRY, registry(["ContainerUpload"]));
    expect(bump()).toBe("major");
  });

  test("on an opt-out", () => {
    write(REGISTRY, registry(["ContainerUpload"]));
    release();
    rmSync(join(dir, REGISTRY));
    expect(bump()).toBe("major");
  });

  test("on a reset for another provider", () => {
    write(REGISTRY, registry(["ContainerUpload"]));
    release();
    write(
      REGISTRY,
      registry(["ContainerUpload"], "registry.opentofu.org/kreuzwerker/docker")
    );
    expect(bump()).toBe("major");
  });

  test("on a reset that drops a name", () => {
    write(REGISTRY, registry(["ContainerGone", "ContainerUpload"]));
    release();
    write(REGISTRY, registry(["ContainerNew", "ContainerUpload"]));
    expect(bump()).toBe("major");
  });
});

describe("leaves the bump to the commits", () => {
  test("when the registry only grows", () => {
    write(REGISTRY, registry(["ContainerUpload"]));
    release();
    write(REGISTRY, registry(["ContainerNew", "ContainerUpload"]));
    expect(bump()).toBe("");
  });

  test("when the registry is unchanged", () => {
    write(REGISTRY, registry(["ContainerUpload"]));
    release();
    expect(bump()).toBe("");
  });

  test("without struct dedup", () => {
    release();
    expect(bump()).toBe("");
  });

  test("on a first release", () => {
    write(REGISTRY, registry(["ContainerUpload"]));
    git("add", "-A");
    git("commit", "-qm", "first");
    expect(bump("v0.0.0")).toBe("");
  });
});
