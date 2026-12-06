import type { Node } from '@pgsql/types';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { parse } from 'libpg-query';
import { tmpdir } from 'os';
import path from 'path';

export interface Route {
  verb: string;
  path: string;
  controller: string;
  action: string;
  json: boolean;
}

export interface BlueprintField {
  name: string;
  attribute?: string;
}

export interface Column {
  type: string;
  array: boolean;
  null: boolean;
}

export interface Model {
  table: string;
  columns: Record<string, Column>;
  keys: string[];
  overridden: string[];
  error?: string;
}

export interface Introspection {
  revision: string;
  routes: Route[];
  blueprints: Record<string, Record<string, BlueprintField[]>>;
  models: Record<string, Model>;
  warnings: string[];
}

export interface IntrospectOptions {
  e621ng: string;
  revision: string;
}

interface RubyModel {
  table: string;
  hidden: string[];
  ignored: string[];
  enums: string[];
  overridden: string[];
  methods: string[];
  error?: string;
}

interface RubyIntrospection extends Omit<Introspection, 'models' | 'revision'> {
  models: Record<string, RubyModel>;
}

const GEMS = [
  'actionpack',
  'activemodel',
  'railties',
  'doorkeeper',
  'doorkeeper-openid_connect',
  'prism',
];

const CACHE = path.join(
  __dirname,
  '..',
  '..',
  'node_modules',
  '.cache',
  'e621-spec',
);

const RAILS_TYPES: Record<string, string> = {
  int2: 'integer',
  int4: 'integer',
  int8: 'integer',
  float4: 'float',
  float8: 'float',
  numeric: 'decimal',
  bool: 'boolean',
  varchar: 'string',
  bpchar: 'string',
  timestamp: 'datetime',
  timestamptz: 'datetime',
};

type NodeKey = Node extends infer N ? (N extends N ? keyof N : never) : never;

const unwrap = <K extends NodeKey>(node: Node | undefined, key: K) =>
  node && key in node
    ? (node as Extract<Node, Record<K, unknown>>)[key]
    : undefined;

const run = (command: string, args: string[], env: Record<string, string>) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
    maxBuffer: 1024 * 1024 * 64,
  });

const extract = (e621ng: string, revision: string, tree: string) => {
  const archive = path.join(tree, '..', 'tree.tar');
  run('git', ['-C', e621ng, 'archive', '--output', archive, revision], {});
  run('tar', ['-xf', archive, '-C', tree], {});
};

const bundle = (tree: string) => {
  const lock = readFileSync(path.join(tree, 'Gemfile.lock'), 'utf8').replace(
    /\nBUNDLED WITH\n.*\n?/,
    '\n',
  );
  const key = createHash('sha256')
    .update(lock)
    .update(GEMS.join())
    .digest('hex')
    .slice(0, 16);
  const directory = path.join(CACHE, key);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    path.join(directory, 'Gemfile'),
    [
      'source "https://rubygems.org"',
      ...GEMS.map((gem) => `gem "${gem}"`),
    ].join('\n'),
  );
  const lockfile = path.join(directory, 'Gemfile.lock');
  if (!existsSync(lockfile)) writeFileSync(lockfile, lock);
  const env = {
    BUNDLE_GEMFILE: path.join(directory, 'Gemfile'),
    BUNDLE_PATH: path.join(directory, 'vendor'),
    BUNDLE_FROZEN: 'false',
    BUNDLE_DEPLOYMENT: 'false',
  };
  run(
    'ruby',
    [
      '-e',
      'load Gem.bin_path("bundler", "bundle")',
      '--',
      'install',
      '--quiet',
    ],
    env,
  );
  return env;
};

const columns = async (tree: string) => {
  const sql = readFileSync(path.join(tree, 'db', 'structure.sql'), 'utf8')
    .split('\n')
    .filter((line) => !line.startsWith('\\'))
    .join('\n');
  const tables: Record<string, Record<string, Column>> = {};
  for (const { stmt } of (await parse(sql)).stmts ?? []) {
    const create = unwrap(stmt, 'CreateStmt');
    if (!create?.relation?.relname) continue;
    const table: Record<string, Column> = {};
    for (const element of create.tableElts ?? []) {
      const column = unwrap(element, 'ColumnDef');
      if (!column?.colname) continue;
      const name =
        unwrap(column.typeName?.names?.slice(-1)[0], 'String')?.sval ?? '';
      table[column.colname] = {
        type: RAILS_TYPES[name] ?? name,
        array: (column.typeName?.arrayBounds?.length ?? 0) > 0,
        null: !(column.constraints ?? []).some(
          (constraint) =>
            unwrap(constraint, 'Constraint')?.contype === 'CONSTR_NOTNULL' ||
            unwrap(constraint, 'Constraint')?.contype === 'CONSTR_PRIMARY',
        ),
      };
    }
    tables[create.relation.relname] = table;
  }
  return tables;
};

export const introspect = async (
  options: IntrospectOptions,
): Promise<Introspection> => {
  const workspace = mkdtempSync(path.join(tmpdir(), 'e621-spec-'));
  const tree = path.join(workspace, 'tree');
  const output = path.join(workspace, 'introspection.json');

  try {
    mkdirSync(tree);
    extract(options.e621ng, options.revision, tree);
    const env = bundle(tree);
    run('ruby', [path.join(__dirname, 'introspect.rb'), tree, output], {
      ...env,
      DANBOORU_ENABLE_OAUTH_PROVIDER: 'true',
    });

    const ruby = JSON.parse(readFileSync(output, 'utf8')) as RubyIntrospection;
    const tables = await columns(tree);
    const models: Record<string, Model> = {};
    for (const [name, model] of Object.entries(ruby.models)) {
      const table = tables[model.table];
      if (!table) continue;
      const hidden = new Set(model.hidden);
      const columns = Object.fromEntries(
        Object.entries(table)
          .filter(([column]) => !model.ignored.includes(column))
          .map(([name, column]) => [
            name,
            model.enums.includes(name) ? { ...column, type: 'enum' } : column,
          ]),
      );
      models[name] = {
        table: model.table,
        columns,
        keys: [
          ...new Set([
            ...Object.keys(columns).filter(
              (column) => !hidden.has(column) && !hidden.has('*'),
            ),
            ...model.methods,
          ]),
        ],
        overridden: model.overridden,
        error: model.error,
      };
    }

    return { ...ruby, revision: options.revision, models };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
};
