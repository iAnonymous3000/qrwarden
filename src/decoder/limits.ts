// Only scalars are shared here so a scan never needs an extra module load.
export const MAX_SELECTION_CODES = 8;

// A productive first image pass can earn one more pass of up to five
// seconds. Bound both clocks to eight seconds total, even on a slow device.
export const DEFAULT_DECODE_TIMEOUT_MS = 5_000;
export const MAX_IMAGE_TIMEOUT_MS = 8_000;
