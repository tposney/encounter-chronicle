/* Reading untyped data (other modules' objects, form data, stored JSON) without casts */

/** A property of an untyped object, if it has one */
export function field(obj: unknown, key: string): unknown {
  return obj && typeof obj === "object" && key in obj ? Reflect.get(obj, key) : undefined;
}
export const str = (v: unknown): string | undefined => typeof v === "string" ? v : undefined;
export const num = (v: unknown): number | undefined => typeof v === "number" ? v : undefined;
/** For filter(): a non-empty string (what filter(Boolean) keeps of a name list) */
export const present = (s: string | null | undefined): s is string => !!s;
