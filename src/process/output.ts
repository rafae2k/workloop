import type { OutputSpec, ScalarType } from "./spec.ts";

function scalarOk(type: ScalarType, value: unknown): boolean {
  if (type === "string[]") return Array.isArray(value) && value.every((v) => typeof v === "string");
  return typeof value === type;
}

/** Validates an agent's submitted output against the step's declared shape. Returns problems, empty when valid. */
export function validateOutput(spec: OutputSpec, value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return ["output must be an object"];
  const o = value as Record<string, unknown>;
  const problems: string[] = [];
  for (const [name, field] of Object.entries(spec)) {
    const v = o[name];
    if (v === undefined || v === null) {
      if (!field.optional) problems.push(`${name}: missing`);
      continue;
    }
    if (field.type !== "list") {
      if (!scalarOk(field.type, v)) problems.push(`${name}: expected ${field.type}`);
      continue;
    }
    if (!Array.isArray(v)) {
      problems.push(`${name}: expected a list`);
      continue;
    }
    const ids = new Set<unknown>();
    v.forEach((item, i) => {
      if (!item || typeof item !== "object") return problems.push(`${name}[${i}]: expected an object`);
      const it = item as Record<string, unknown>;
      for (const [key, t] of Object.entries(field.items ?? {})) {
        if (it[key] === undefined || it[key] === null) {
          if (!t.optional) problems.push(`${name}[${i}].${key}: missing`);
        } else if (!scalarOk(t.type, it[key])) problems.push(`${name}[${i}].${key}: expected ${t.type}`);
      }
      if ("id" in it) {
        if (ids.has(it.id)) problems.push(`${name}[${i}].id: duplicate id ${JSON.stringify(it.id)}`);
        ids.add(it.id);
      }
      return undefined;
    });
  }
  for (const key of Object.keys(o)) if (!(key in spec)) problems.push(`${key}: not a declared output field`);
  return problems;
}
