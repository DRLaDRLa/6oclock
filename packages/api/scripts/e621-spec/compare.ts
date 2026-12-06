import type { OpenAPIV3 } from 'openapi-types';

import type { Column, Introspection } from './introspection';

export interface Finding {
  subject: string;
  detail: string;
  suggestion?: string;
}

export interface RouteComparison {
  stale: Finding[];
  missing: Finding[];
}

export interface Comparison extends RouteComparison {
  unmapped: string[];
  unreadable: Finding[];
  mistyped: Finding[];
}

const SCHEMA_SOURCES: Record<string, string> = {
  ArtistWithDomains: 'ArtistBlueprint:with_domains',
  UserProfile: 'UserBlueprint:full',
  BasicPost: 'PostBlueprint:basic',
  Post: 'PostBlueprint:extended',
  ThumbnailPost: 'PostThumbnailBlueprint:default',
  LegacyPost: 'PostLegacyBlueprint:default',
};

const BLUEPRINT_MODELS: Record<string, string> = {
  PostThumbnailBlueprint: 'Post',
  PostLegacyBlueprint: 'Post',
};

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

type Schema = OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject;

const routeKey = (verb: string, path: string) =>
  `${verb.toUpperCase()} ${path.replace(/:[a-z_]+/g, ':')}`;

const specRoute = (path: string) =>
  path.replace(/\.json$/, '').replace(/\{[^}]+\}/g, ':');

const railsRoute = (path: string) =>
  path.replace(/\(\.:format\)$/, '').replace(/:[a-z_]+/g, ':');

const resolve = (
  spec: OpenAPIV3.Document,
  schema: Schema | undefined,
): OpenAPIV3.SchemaObject | undefined => {
  if (!schema) return undefined;
  if (!('$ref' in schema)) return schema;
  const name = schema.$ref.split('/').pop() ?? '';
  return resolve(spec, spec.components?.schemas?.[name]);
};

const flatten = (
  spec: OpenAPIV3.Document,
  schema: Schema | undefined,
): OpenAPIV3.SchemaObject | undefined => {
  const resolved = resolve(spec, schema);
  if (resolved?.type || resolved?.allOf?.length !== 1) return resolved;
  const inner = flatten(spec, resolved.allOf[0]);
  return inner && { ...inner, nullable: resolved.nullable ?? inner.nullable };
};

const properties = (
  spec: OpenAPIV3.Document,
  schema: Schema | undefined,
): Map<string, Schema> => {
  const resolved = resolve(spec, schema);
  const fields = new Map(Object.entries(resolved?.properties ?? {}));
  for (const part of resolved?.allOf ?? []) {
    for (const [name, field] of properties(spec, part)) fields.set(name, field);
  }
  return fields;
};

const jsonType = (column: Column) =>
  ({ integer: 'integer', float: 'number', boolean: 'boolean', enum: 'string' })[
    column.type
  ] ?? (['json', 'jsonb'].includes(column.type) ? undefined : 'string');

const FORMATS: Record<string, string> = { datetime: 'date-time', date: 'date' };

const mismatches = (
  spec: OpenAPIV3.Document,
  field: Schema,
  column: Column,
): string[] => {
  const expected = jsonType(column);
  const documented = flatten(spec, field);
  if (!expected || !documented?.type) return [];
  const found: string[] = [];
  const scalar = column.array
    ? flatten(spec, (documented as OpenAPIV3.ArraySchemaObject).items)
    : documented;
  if (column.array && documented.type !== 'array') {
    found.push(`documented ${documented.type}, column is ${column.type}[]`);
  } else if (scalar?.type && scalar.type !== expected) {
    found.push(`documented ${scalar.type}, column is ${column.type}`);
  } else if (FORMATS[column.type] && scalar?.format !== FORMATS[column.type]) {
    found.push(
      `documented format ${scalar?.format ?? 'none'}, column is ${column.type}`,
    );
  }
  if (column.null !== (documented.nullable === true)) {
    found.push(
      column.null
        ? 'column is nullable, documented not nullable'
        : 'column is not nullable, documented nullable',
    );
  }
  return found;
};

const suggest = (name: string, column: Column | undefined) => {
  if (!column) return undefined;
  const format = FORMATS[column.type]
    ? `\n  format: '${FORMATS[column.type]}'`
    : '';
  const scalar = jsonType(column) ?? 'object';
  const type = column.array
    ? `type: 'array'\n  items:\n    type: '${scalar}'`
    : `type: '${scalar}'${format}`;
  const nullable = column.null ? '\n  nullable: true' : '';
  return `${name}:\n  ${type}${nullable}`;
};

const sourceFields = (
  introspection: Introspection,
  schema: string,
):
  | {
      source: string;
      keys: Set<string>;
      columns: Record<string, Column>;
      error?: string;
    }
  | undefined => {
  const [blueprint, view = 'default'] = (
    SCHEMA_SOURCES[schema] ?? `${schema}Blueprint:default`
  ).split(':');
  const views = introspection.blueprints[blueprint ?? ''];
  if (views?.[view]) {
    const model =
      introspection.models[
        BLUEPRINT_MODELS[blueprint ?? ''] ??
          (blueprint ?? '').replace(/Blueprint$/, '')
      ];
    const columns: Record<string, Column> = {};
    for (const field of views[view]) {
      const column = field.attribute && model?.columns[field.attribute];
      if (column && !model.overridden.includes(field.attribute ?? '')) {
        columns[field.name] = column;
      }
    }
    return {
      source: `${blueprint}:${view}`,
      keys: new Set(views[view].map((field) => field.name)),
      columns,
    };
  }

  const model = introspection.models[schema];
  if (!model) return undefined;
  return {
    source: schema,
    keys: new Set(model.keys),
    columns: Object.fromEntries(
      Object.entries(model.columns).filter(
        ([column]) => !model.overridden.includes(column),
      ),
    ),
    error: model.error,
  };
};

export const compareRoutes = (
  spec: OpenAPIV3.Document,
  introspection: Introspection,
): RouteComparison => {
  const routes = new Map<string, string>();
  for (const route of introspection.routes) {
    for (const verb of route.verb.split('|')) {
      routes.set(
        routeKey(verb, railsRoute(route.path)),
        `${route.controller}#${route.action}`,
      );
    }
  }

  const documented = new Set<string>();
  const stale: Finding[] = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      if (!item?.[method]) continue;
      const key = routeKey(method, specRoute(path));
      documented.add(key);
      if (!routes.has(key)) {
        stale.push({
          subject: `${method.toUpperCase()} ${path}`,
          detail: 'no e621ng route',
        });
      }
    }
  }

  const actions = new Map<string, string[]>();
  for (const route of introspection.routes) {
    if (!route.json || route.path.includes('*')) continue;
    const action = `${railsRoute(route.path)} ${route.controller}#${route.action}`;
    const keys = route.verb
      .split('|')
      .map((verb) => routeKey(verb, railsRoute(route.path)));
    actions.set(action, [...(actions.get(action) ?? []), ...keys]);
  }

  const missing: Finding[] = [];
  const reported = new Set<string>();
  for (const route of introspection.routes) {
    const action = `${railsRoute(route.path)} ${route.controller}#${route.action}`;
    const keys = actions.get(action);
    if (!keys || reported.has(action)) continue;
    reported.add(action);
    if (keys.some((key) => documented.has(key))) continue;
    missing.push({
      subject: `${route.verb.split('|').join(', ')} ${route.path.replace(/\(\.:format\)$/, '').replace(/:([a-z_]+)/g, '{$1}')}.json`,
      detail: `${route.controller}#${route.action} accepts JSON`,
    });
  }

  return { stale, missing };
};

export const compareSchemas = (
  spec: OpenAPIV3.Document,
  introspection: Introspection,
): Comparison => {
  const stale: Finding[] = [];
  const missing: Finding[] = [];
  const unmapped: string[] = [];
  const unreadable: Finding[] = [];
  const mistyped: Finding[] = [];

  for (const [name, schema] of Object.entries(spec.components?.schemas ?? {})) {
    const resolved = resolve(spec, schema);
    if (resolved?.type !== 'object' && !resolved?.allOf) continue;
    const documented = properties(spec, schema);
    if (documented.size === 0) continue;

    const source = sourceFields(introspection, name);
    if (!source) {
      unmapped.push(name);
      continue;
    }
    if (source.error) {
      unreadable.push({ subject: name, detail: source.error });
      continue;
    }

    for (const [field, property] of documented) {
      const column = source.columns[field];
      if (source.keys.has(field) && column) {
        for (const detail of mismatches(spec, property, column)) {
          mistyped.push({ subject: `${name}.${field}`, detail });
        }
      }
      if (!source.keys.has(field)) {
        stale.push({
          subject: `${name}.${field}`,
          detail: `not serialized by ${source.source}`,
        });
      }
    }
    for (const field of source.keys) {
      if (!documented.has(field)) {
        missing.push({
          subject: `${name}.${field}`,
          detail: `serialized by ${source.source}`,
          suggestion: suggest(field, source.columns[field]),
        });
      }
    }
  }

  return { stale, missing, unmapped, unreadable, mistyped };
};
