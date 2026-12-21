// Small validators for request bodies. Each reads one field, checks its type and bounds, and throws
// a 400 naming the field, so handlers never see a value of the wrong shape.

import { badRequest } from "./respond";

export type Body = Record<string, unknown>;

export function asBody(value: unknown): Body {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw badRequest("Send a JSON object.");
  return value as Body;
}

export function text(body: Body, field: string, options: { max: number; min?: number; optional?: boolean; trim?: boolean } = { max: 1000 }): string {
  const value = body[field];
  if (value === undefined || value === null) {
    if (options.optional) return "";
    throw badRequest(`${field} is required.`, { field });
  }
  if (typeof value !== "string") throw badRequest(`${field} must be text.`, { field });
  const result = options.trim === false ? value : value.trim();
  if (result.length > options.max) throw badRequest(`${field} is too long (at most ${options.max} characters).`, { field });
  if (result.length < (options.min ?? 0)) throw badRequest(`${field} is too short.`, { field });
  return result;
}

export function bool(body: Body, field: string, fallback?: boolean): boolean {
  const value = body[field];
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "boolean") throw badRequest(`${field} must be true or false.`, { field });
  return value;
}

export function int(body: Body, field: string, options: { min: number; max: number; optional?: boolean }): number | null {
  const value = body[field];
  if ((value === undefined || value === null) && options.optional) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < options.min || value > options.max) {
    throw badRequest(`${field} must be a whole number from ${options.min} to ${options.max}.`, { field });
  }
  return value;
}

export function oneOf<T extends string>(body: Body, field: string, allowed: readonly T[], fallback?: T): T {
  const value = body[field];
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) throw badRequest(`${field} must be one of: ${allowed.join(", ")}.`, { field });
  return value as T;
}

export function stringList(body: Body, field: string, options: { maxItems: number; maxLength: number }): string[] {
  const value = body[field];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > options.maxItems || !value.every((item) => typeof item === "string" && item.length <= options.maxLength)) {
    throw badRequest(`${field} must be a list of at most ${options.maxItems} short texts.`, { field });
  }
  return value as string[];
}

const EMAIL = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+$/;

export function email(body: Body, field: string, optional = false): string {
  const value = text(body, field, { max: 254, optional }).toLowerCase();
  if (optional && value === "") return "";
  if (!EMAIL.test(value)) throw badRequest("Enter a valid email address.", { field });
  return value;
}
