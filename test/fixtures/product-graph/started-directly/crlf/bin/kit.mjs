#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { load } from "../lib/core.mjs";
load();
spawn(process.execPath, [path.join(import.meta.dirname, "../tools/spawned.mjs")]);
