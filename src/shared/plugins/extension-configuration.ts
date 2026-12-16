export type ExtensionConfigurationValue = string | number | boolean;

export type ExtensionConfigurationField = {
  path: string;
  label: string;
  help?: string;
  type: 'string' | 'number' | 'integer' | 'boolean';
  required?: boolean;
  value?: ExtensionConfigurationValue;
  defaultValue?: ExtensionConfigurationValue;
  choices?: ExtensionConfigurationValue[];
  format?: 'uri' | 'uri-reference';
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
};

export type ExtensionConfigurationChange = {
  path: string;
  /** Null clears the override and restores the declared default when present. */
  value: ExtensionConfigurationValue | null;
};

/** Validate a primitive input against the current admitted manifest field. */
export function acceptsExtensionConfigurationValue(
  field: ExtensionConfigurationField, value: unknown,
): value is ExtensionConfigurationValue {
  if (field.type === 'string') {
    if (typeof value !== 'string') return false;
    if (field.minLength !== undefined || field.maxLength !== undefined) {
      if (field.maxLength !== undefined && value.length > field.maxLength * 2) return false;
      const length = [...value].length;
      if (length < (field.minLength ?? 0) || length > (field.maxLength ?? Infinity)) return false;
    }
    if (field.format === 'uri' && !URL.canParse(value)) return false;
    if (field.format === 'uri-reference' && !URL.canParse(value, 'https://validation.invalid/')) return false;
  } else if (field.type === 'boolean') {
    if (typeof value !== 'boolean') return false;
  } else {
    if (typeof value !== 'number' || !Number.isFinite(value) || (field.type === 'integer' && !Number.isInteger(value))) return false;
    if (value < (field.minimum ?? -Infinity) || value > (field.maximum ?? Infinity) ||
        value <= (field.exclusiveMinimum ?? -Infinity) || value >= (field.exclusiveMaximum ?? Infinity)) return false;
  }
  return field.choices === undefined || field.choices.includes(value);
}
