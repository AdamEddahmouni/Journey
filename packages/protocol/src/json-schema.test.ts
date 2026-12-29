import { describe, expect, it } from 'vitest';
import { projectJsonSchema, serializeProjectJsonSchema } from './json-schema.js';

describe('project JSON Schema', () => {
  it('emits a draft 2020-12 structural schema for browser projects', () => {
    const schema = projectJsonSchema();
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.type).toBe('object');
    expect(schema.title).toBe('Journey project (schemaVersion 1)');
    expect(schema.required).toEqual(
      expect.arrayContaining(['schemaVersion', 'name', 'target', 'presentation', 'steps']),
    );
    const properties = schema.properties as Record<string, Record<string, unknown>>;
    expect(properties.schemaVersion?.const).toBe(1);
    expect(properties.presentation?.type).toBe('object');
    expect(properties.steps?.type).toBe('array');
  });

  it('emits the desktop v2 schema with its own discriminator and fields', () => {
    const v1 = projectJsonSchema(1);
    const v2 = projectJsonSchema(2);
    expect(v2.title).toBe('Journey desktop project (schemaVersion 2)');
    const properties = v2.properties as Record<string, Record<string, unknown>>;
    expect(properties.schemaVersion?.const).toBe(2);
    expect(properties.target?.type).toBe('object');
    expect(v2).not.toEqual(v1);
  });

  it('leaves unknown properties unconstrained in both versions', () => {
    const falseMarkers: string[] = [];
    const visit = (value: unknown, path: string): void => {
      if (Array.isArray(value)) {
        value.forEach((item, index) => visit(item, `${path}[${index}]`));
        return;
      }
      if (typeof value !== 'object' || value === null) return;
      for (const [key, child] of Object.entries(value)) {
        if (key === 'additionalProperties' && child === false) falseMarkers.push(`${path}.${key}`);
        visit(child, `${path}.${key}`);
      }
    };
    visit(projectJsonSchema(1), 'v1');
    visit(projectJsonSchema(2), 'v2');
    expect(falseMarkers).toEqual([]);
  });

  it('serializes deterministically with a trailing newline', () => {
    const first = serializeProjectJsonSchema(1);
    expect(first.endsWith('\n')).toBe(true);
    expect(JSON.parse(first)).toEqual(projectJsonSchema(1));
    expect(serializeProjectJsonSchema(1)).toBe(first);
  });
});
