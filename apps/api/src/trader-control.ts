// data/trader-control.json, shared with the trader (SPEC.md §4.2 step 6): the API
// owns emergencyStop and approvals, the trader owns pending. Each side rewrites
// only its own fields, through a temp file and rename.

import { readFile, rename, writeFile } from "node:fs/promises";
import { TraderControl, type TraderControl as TraderControlType } from "@darwin/shared";

async function readRaw(path: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export async function readTraderControl(path: string): Promise<TraderControlType> {
  return TraderControl.parse(await readRaw(path));
}

export async function updateTraderControl(
  path: string,
  patch: Partial<Pick<TraderControlType, "emergencyStop" | "approvals">>,
): Promise<TraderControlType> {
  const control = TraderControl.parse({ ...(await readRaw(path)), ...patch });
  await writeFile(`${path}.tmp`, `${JSON.stringify(control, null, 2)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
  return control;
}
