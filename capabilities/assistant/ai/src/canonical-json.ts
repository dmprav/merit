// JSONB does not preserve object-key order. Arrays retain their domain ordering.
export const canonicalJson = (value: unknown) =>
  JSON.stringify(value, (_key, child: unknown) => {
    if (child === null || typeof child !== "object" || Array.isArray(child)) {
      return child;
    }
    return Object.fromEntries(
      Object.keys(child)
        .sort()
        .map((key) => [key, Reflect.get(child, key) as unknown]),
    );
  });
