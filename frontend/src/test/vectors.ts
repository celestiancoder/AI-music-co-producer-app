// Loader for shared/test-vectors/*.json (Requirement 9.11). Test-only code.
export interface Vector<I = unknown, E = unknown> {
  name: string;
  /** `false` marks an informational vector that another language need not match. Default true. */
  required?: boolean;
  input: I;
  expected: E;
}

interface VectorFile<I, E> {
  description?: string;
  vectors: Vector<I, E>[];
}

const files = import.meta.glob('../../../shared/test-vectors/*.json', {
  eager: true,
  import: 'default',
}) as Record<string, VectorFile<unknown, unknown>>;

/** Load vectors from `shared/test-vectors/<fileName>.json` (name without extension). */
export function loadVectors<I = unknown, E = unknown>(fileName: string): Vector<I, E>[] {
  const key = Object.keys(files).find((k) => k.endsWith(`/${fileName}.json`));
  if (key === undefined) {
    throw new Error(`Test vector file not found: shared/test-vectors/${fileName}.json`);
  }
  const vectors = (files[key] as VectorFile<I, E>).vectors;
  if (!Array.isArray(vectors)) {
    throw new Error(`Test vector file ${fileName}.json has no "vectors" array`);
  }
  return vectors;
}
