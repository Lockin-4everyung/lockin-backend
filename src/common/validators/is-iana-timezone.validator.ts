import { registerDecorator, ValidationOptions } from 'class-validator';

export function isValidIanaTimezone(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) {
    return false;
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function IsIanaTimezone(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string): void {
    registerDecorator({
      name: 'isIanaTimezone',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} must be a valid IANA timezone identifier`,
        ...validationOptions,
      },
      validator: {
        validate: isValidIanaTimezone,
      },
    });
  };
}
