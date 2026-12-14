const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" && Number.isInteger(value)) return "integer";
  return typeof value;
}

function matchesType(value, type) {
  if (type === "integer") return typeOf(value) === "integer";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeOf(value) === type;
}

/**
 * Validate a JSON value against the small, dependency-free JSON Schema subset this
 * repository uses for agent registries: type, required, properties, additionalProperties,
 * items, enum, const, pattern, minLength, minItems, uniqueItems and oneOf.
 *
 * Keeping the validator in-repo avoids adding a runtime dependency just to check a
 * handful of static JSON files. Unknown keywords are rejected so a schema cannot silently
 * stop enforcing something after a typo.
 */
const SUPPORTED = new Set([
  "type",
  "required",
  "properties",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "pattern",
  "minLength",
  "minItems",
  "uniqueItems",
  "oneOf",
  "description",
  "title",
  "$schema",
]);

export function validateJsonSchema(schema, value, path = "$") {
  const errors = [];
  const visit = (node, current, at) => {
    if (!isPlainObject(node)) {
      errors.push(`${at}: schema node must be an object`);
      return;
    }
    for (const key of Object.keys(node)) {
      if (!SUPPORTED.has(key)) errors.push(`${at}: unsupported schema keyword "${key}"`);
    }
    if (node.type !== undefined) {
      const types = Array.isArray(node.type) ? node.type : [node.type];
      if (!types.some((type) => matchesType(current, type))) {
        errors.push(`${at}: expected ${types.join("|")}, got ${typeOf(current)}`);
        return;
      }
    }
    if (node.const !== undefined && current !== node.const) {
      errors.push(`${at}: expected const ${JSON.stringify(node.const)}`);
    }
    if (node.enum !== undefined && !node.enum.includes(current)) {
      errors.push(`${at}: expected one of ${JSON.stringify(node.enum)}`);
    }
    if (typeof current === "string") {
      if (node.minLength !== undefined && current.length < node.minLength) {
        errors.push(`${at}: shorter than ${node.minLength}`);
      }
      if (node.pattern !== undefined && !new RegExp(node.pattern, "u").test(current)) {
        errors.push(`${at}: does not match ${node.pattern}`);
      }
    }
    if (Array.isArray(current)) {
      if (node.minItems !== undefined && current.length < node.minItems) {
        errors.push(`${at}: needs at least ${node.minItems} items`);
      }
      if (node.uniqueItems === true) {
        const seen = new Set();
        for (const item of current) {
          const serialized = JSON.stringify(item);
          if (seen.has(serialized)) errors.push(`${at}: duplicate item ${serialized}`);
          seen.add(serialized);
        }
      }
      if (node.items !== undefined && isPlainObject(node.items)) {
        current.forEach((item, index) => visit(node.items, item, `${at}[${index}]`));
      }
    }
    if (isPlainObject(current)) {
      const properties = isPlainObject(node.properties) ? node.properties : {};
      for (const name of node.required ?? []) {
        if (!(name in current)) errors.push(`${at}: missing required property "${name}"`);
      }
      for (const [name, child] of Object.entries(properties)) {
        if (name in current) visit(child, current[name], `${at}.${name}`);
      }
      if (node.additionalProperties === false) {
        for (const name of Object.keys(current)) {
          if (!(name in properties)) errors.push(`${at}: unexpected property "${name}"`);
        }
      } else if (isPlainObject(node.additionalProperties)) {
        for (const [name, child] of Object.entries(current)) {
          if (!(name in properties)) visit(node.additionalProperties, child, `${at}.${name}`);
        }
      }
    }
    if (Array.isArray(node.oneOf)) {
      const passed = node.oneOf.filter((candidate) => {
        const probe = [];
        const before = errors.length;
        visit(candidate, current, at);
        const ok = errors.length === before;
        errors.length = before;
        void probe;
        return ok;
      });
      if (passed.length !== 1) {
        errors.push(`${at}: expected exactly one oneOf branch to match (matched ${passed.length})`);
      }
    }
  };
  visit(schema, value, path);
  return errors;
}
