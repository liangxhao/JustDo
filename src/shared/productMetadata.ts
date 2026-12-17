import { productName, version } from '../../package.json';

const ENGLISH_PRODUCT_NAME = /^[A-Za-z]{1,64}$/;
const WINDOWS_RESERVED_FILE_NAME = /^(con|prn|aux|nul)$/i;

export const validateProductName = (value: string): string => {
  if (!ENGLISH_PRODUCT_NAME.test(value) || WINDOWS_RESERVED_FILE_NAME.test(value)) {
    throw new Error(
      'package.json productName must be a non-reserved English word containing 1-64 ASCII letters only.',
    );
  }
  return value;
};

/** User-facing brand name. Stable internal identifiers must not derive from this value. */
export const PRODUCT_NAME = validateProductName(productName);
export const PRODUCT_VERSION = version;
export const APP_USER_MODEL_ID = 'com.' + PRODUCT_NAME.toLowerCase() + '.app';
