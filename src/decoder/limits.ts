// This scalar is shared by the page and the worker. Importing worker-only
// decoding code alongside it would add another module to load on every scan.
export const MAX_SELECTION_CODES = 8;
