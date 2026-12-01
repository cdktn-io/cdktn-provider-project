/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { FileBase, FileBaseOptions } from "projen";
import { NodeProject } from "projen/lib/javascript";

export const PUBLISH_GO_MODULES_SCRIPT = "scripts/publish-go-modules.js";

/**
 * Drop-in for publib-golang (same env, same tag names) that pushes the branch
 * and every module tag in one atomic push, retried, so a release with hundreds
 * of modules either lands whole or not at all and can simply be re-run.
 */
export class PublishGoModulesScriptFile extends FileBase {
  constructor(project: NodeProject, options: FileBaseOptions = {}) {
    super(project, PUBLISH_GO_MODULES_SCRIPT, options);
  }

  protected synthesizeContent(): string | undefined {
    return String.raw`
/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */
// usage: node ${PUBLISH_GO_MODULES_SCRIPT} [dist/go]
// env: GITHUB_TOKEN, GIT_USER_NAME, GIT_USER_EMAIL, GIT_BRANCH, PUBLIB_DRYRUN
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ATTEMPTS = Number.parseInt(process.env.GO_PUBLISH_ATTEMPTS || "", 10) || 5;
const BACKOFF_MS = Number.parseInt(process.env.GO_PUBLISH_BACKOFF_MS || "", 10) || 15000;
const DRY_RUN = (process.env.PUBLIB_DRYRUN || process.env.DRYRUN || "false").toLowerCase() === "true";
const BRANCH = process.env.GIT_BRANCH || "main";

function fail(msg) {
  console.error("publish-go-modules: " + msg);
  process.exit(1);
}

// Auth goes in through env-scoped config: never on a command line, in a URL
// that git may echo, or in .git/config.
function gitEnv() {
  const env = { ...process.env };
  if (process.env.GITHUB_TOKEN) {
    const basic = Buffer.from("x-access-token:" + process.env.GITHUB_TOKEN).toString("base64");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraheader";
    env.GIT_CONFIG_VALUE_0 = "AUTHORIZATION: basic " + basic;
  }
  return env;
}

function git(args, cwd, { allowFail = false } = {}) {
  const res = spawnSync("git", args, { cwd, env: gitEnv(), encoding: "utf8", maxBuffer: 1 << 28 });
  if (res.status !== 0 && !allowFail) {
    fail("git " + args[0] + " failed (" + res.status + "): " + tail(res.stderr));
  }
  return res;
}

function tail(text) {
  return (text || "").trim().split("\n").slice(-5).join("\n");
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function retry(what, fn) {
  for (let i = 1; ; i++) {
    const res = fn();
    if (res.status === 0) return res;
    if (i >= ATTEMPTS) fail(what + " failed after " + i + " attempts: " + tail(res.stderr));
    console.warn(what + " failed (attempt " + i + "/" + ATTEMPTS + "), retrying: " + tail(res.stderr));
    sleep(BACKOFF_MS * i);
  }
}

function collectModules(dist) {
  const modules = [];
  for (const d of fs.readdirSync(dist).sort()) {
    const modFile = path.join(dist, d, "go.mod");
    if (!fs.existsSync(modFile)) continue;
    const m = /^module\s+(\S+)/m.exec(fs.readFileSync(modFile, "utf8"));
    if (!m) fail("no module directive in " + modFile);
    const version = fs.readFileSync(path.join(dist, d, "version"), "utf8").trim();
    const major = Number(version.split(".")[0]);
    const parts = m[1].split("/");
    const repo = parts.slice(0, 3).join("/");
    const rest = parts.slice(3);
    if (major > 1) {
      if (rest[rest.length - 1] !== "v" + major) fail(m[1] + " must end with /v" + major);
      rest.pop();
    }
    if (rest.join("/") !== d) fail(m[1] + " does not match its directory " + d);
    modules.push({ dir: d, repo, version, tag: d + "/v" + version });
  }
  if (modules.length === 0) fail("no Go modules in " + dist);
  for (const key of ["repo", "version"]) {
    const values = new Set(modules.map((mod) => mod[key]));
    if (values.size !== 1) fail("modules disagree on " + key + ": " + [...values].join(", "));
  }
  return modules;
}

function remoteRefs(url) {
  const res = retry("git ls-remote", () => git(["ls-remote", "--refs", url], undefined, { allowFail: true }));
  const refs = new Map();
  for (const line of res.stdout.split("\n")) {
    const [sha, ref] = line.split("\t");
    if (ref) refs.set(ref, sha);
  }
  return refs;
}

function main(dist) {
  const modules = collectModules(dist);
  const { repo, version } = modules[0];
  const url = process.env.GO_PUBLISH_REMOTE_URL || "https://" + repo + ".git";

  const before = remoteRefs(url);
  const missing = modules.map((mod) => mod.tag).filter((t) => !before.has("refs/tags/" + t));
  if (missing.length === 0) {
    console.log("All " + modules.length + " module tags for v" + version + " already exist. Nothing to publish.");
    return;
  }
  console.log(missing.length + " of " + modules.length + " module tags to publish for v" + version);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "go-publish-"));
  const hasBranch = before.has("refs/heads/" + BRANCH);
  retry("git clone", () => {
    fs.rmSync(work, { recursive: true, force: true });
    const args = ["clone", "--quiet", "--depth", "1", "--no-tags", "--single-branch"];
    if (hasBranch) args.push("--branch", BRANCH);
    return git([...args, url, work], undefined, { allowFail: true });
  });
  if (!hasBranch) git(["checkout", "--quiet", "-B", BRANCH], work);
  git(["config", "user.name", process.env.GIT_USER_NAME || fail("GIT_USER_NAME is required")], work);
  git(["config", "user.email", process.env.GIT_USER_EMAIL || fail("GIT_USER_EMAIL is required")], work);
  const parent = git(["rev-parse", "--verify", "--quiet", "HEAD"], work, { allowFail: true }).stdout.trim();

  // Same sync as publib: replace every top-level module, keep everything else.
  for (const d of fs.readdirSync(work)) {
    if (d !== ".git" && fs.existsSync(path.join(work, d, "go.mod"))) git(["rm", "-r", "--quiet", d], work);
  }
  fs.cpSync(dist, work, { recursive: true });
  git(["add", "--all"], work);
  if (git(["diff", "--cached", "--quiet"], work, { allowFail: true }).status !== 0) {
    git(["commit", "--quiet", "-m", "chore(release): v" + version], work);
  }
  for (const t of missing) git(["tag", "-a", t, "-m", t], work);
  const head = git(["rev-parse", "HEAD"], work).stdout.trim();

  let pending = missing;
  for (let i = 1; ; i++) {
    const refspecs = ["HEAD:refs/heads/" + BRANCH, ...pending.map((t) => "refs/tags/" + t)];
    if (DRY_RUN) {
      console.log("Dry run, would push atomically:\n  " + refspecs.join("\n  "));
      return;
    }
    const res = git(["push", "--atomic", "--quiet", url, ...refspecs], work, { allowFail: true });
    if (res.status === 0) break;

    // A push can land even though the client saw an error; ask the remote.
    const now = remoteRefs(url);
    pending = pending.filter((t) => !now.has("refs/tags/" + t));
    const tip = now.get("refs/heads/" + BRANCH);
    if (pending.length === 0 && tip === head) break;
    if (tip && tip !== head && tip !== parent) {
      fail(BRANCH + " moved to " + tip + " during the release; re-run to publish on top of it");
    }
    if (i >= ATTEMPTS) fail("atomic push failed after " + i + " attempts: " + tail(res.stderr));
    console.warn("Atomic push failed (attempt " + i + "/" + ATTEMPTS + "), retrying: " + tail(res.stderr));
    sleep(BACKOFF_MS * i);
  }
  console.log("Published " + missing.length + " module tags and " + BRANCH + " at " + head);
}

main(process.argv[2] || path.join("dist", "go"));
`;
  }
}
