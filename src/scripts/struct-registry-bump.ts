/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { FileBase, FileBaseOptions } from "projen";
import { NodeProject } from "projen/lib/javascript";
import { STRUCT_REGISTRY_FILE } from "./check-struct-registry";

export const STRUCT_REGISTRY_BUMP_SCRIPT = "scripts/struct-registry-bump.js";

export class StructRegistryBumpScriptFile extends FileBase {
  constructor(project: NodeProject, options: FileBaseOptions = {}) {
    super(project, STRUCT_REGISTRY_BUMP_SCRIPT, options);
  }

  protected synthesizeContent(): string | undefined {
    return String.raw`
/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */
// usage: LATEST_TAG=<tag> node ${STRUCT_REGISTRY_BUMP_SCRIPT}
// Prints "major" if ${STRUCT_REGISTRY_FILE} was added, removed, rewritten for
// another provider or lost a name since $LATEST_TAG: a struct dedup opt-in,
// opt-out or reset, each of which moves generated classes. Prints nothing
// otherwise, leaving the bump to the commits.
const fs = require("fs");
const { execFileSync } = require("child_process");

const FILE = "${STRUCT_REGISTRY_FILE}";
const tag = process.env.LATEST_TAG;

function git(args) {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

function parse(text) {
  const [header, ...names] = text.split(/\r?\n/);
  return { header, names: names.filter((n) => n !== "") };
}

// On a first release the tag is synthetic: nothing to compare with.
if (tag && git(["rev-parse", "--verify", "--quiet", "refs/tags/" + tag])) {
  const before = git(["show", tag + ":" + FILE]);
  const after = fs.existsSync(FILE) ? fs.readFileSync(FILE, "utf8") : undefined;
  let why;
  if (before === undefined && after !== undefined) why = "added";
  else if (before !== undefined && after === undefined) why = "removed";
  else if (before !== undefined) {
    const b = parse(before);
    const a = parse(after);
    const kept = new Set(a.names);
    if (b.header !== a.header) why = "rewritten for " + a.header;
    else if (b.names.some((n) => !kept.has(n))) why = "lost names";
  }
  if (why) {
    console.error(FILE + " " + why + " since " + tag + ": forcing a major release");
    process.stdout.write("major");
  }
}
`.trimStart();
  }
}
