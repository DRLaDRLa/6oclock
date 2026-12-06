import SwaggerParser from '@apidevtools/swagger-parser';
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import type { OpenAPIV3 } from 'openapi-types';
import { tmpdir } from 'os';
import path from 'path';
import { parseArgs } from 'util';

import { Finding, compareRoutes, compareSchemas } from './compare';
import { Introspection, introspect } from './introspection';

const SPEC = path.join(__dirname, '..', '..', 'api.yml');

const UPSTREAM = 'https://github.com/e621ng/e621ng.git';

const API_PATHS = [
  'app',
  'config',
  'db/structure.sql',
  'Gemfile.lock',
  ':(exclude)app/javascript',
  ':(exclude)app/components',
  ':(exclude)app/helpers',
  ':(exclude)app/inputs',
  ':(exclude)app/mailers',
  ':(exclude,glob)app/views/**/*.html.*',
  ':(exclude)config/locales',
];

const USAGE = `Usage: npm run spec:check -- [options]

Validates api.yml as OpenAPI, then compares it with e621ng: the commits since
info.version that touch the API, the routes, and the name, type and nullability
of the fields each schema's model or blueprint serializes. Exits 1 when the
spec is invalid, is behind e621ng, contradicts it, or e621ng has code the
check cannot read.

Clones e621ng into a temporary directory. Routes come from drawing
config/routes.rb with e621ng's locked routing gems, and fields from reading the
controllers, blueprints, models and db/structure.sql, so git, tar, Ruby and
Bundler are required.

Options:
  --e621ng <repo>         e621ng repository URL or path (default: ${UPSTREAM})
  --revision <rev>        e621ng revision to compare with (default: HEAD)
  --introspection <file>  reuse a saved introspection and its revision
  --save <file>           save the introspection for --introspection
  --suggest               print YAML for missing model columns
  --bump                  set info.version to the e621ng HEAD when nothing is stale
  --help                  show this text`;

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

const print = (title: string, findings: Finding[], suggest: boolean) => {
  if (findings.length === 0) return;
  console.log(`\n${title} (${findings.length})`);
  for (const finding of findings) {
    console.log(`  ${finding.subject}: ${finding.detail}`);
    if (suggest && finding.suggestion) {
      console.log(finding.suggestion.replace(/^/gm, '      '));
    }
  }
};

const drift = (repo: string, version: string, head: string) => {
  if (version === head) return [];
  try {
    git(repo, 'merge-base', '--is-ancestor', version, head);
  } catch {
    throw new Error(`info.version ${version} is not an ancestor of ${head}`);
  }
  const log = git(
    repo,
    'log',
    '--format=%h %s',
    `${version}..${head}`,
    '--',
    ...API_PATHS,
  );
  return log ? log.split('\n') : [];
};

const clone = (source: string, directory: string) =>
  execFileSync(
    'git',
    [
      'clone',
      '--quiet',
      '--bare',
      '--no-local',
      '--filter=blob:none',
      source,
      directory,
    ],
    { stdio: 'pipe' },
  );

const main = async () => {
  const { values } = parseArgs({
    options: {
      e621ng: { type: 'string', default: UPSTREAM },
      revision: { type: 'string' },
      introspection: { type: 'string' },
      save: { type: 'string' },
      suggest: { type: 'boolean', default: false },
      bump: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    return;
  }

  if (values.revision && values.introspection) {
    throw new Error('--introspection carries its own revision');
  }

  const source = readFileSync(SPEC, 'utf8');
  const spec = (await SwaggerParser.parse(SPEC)) as OpenAPIV3.Document;
  await SwaggerParser.validate(structuredClone(spec));
  const version = spec.info.version;

  const workspace = mkdtempSync(path.join(tmpdir(), 'e621ng-'));
  const repo = path.join(workspace, 'e621ng');
  let head: string;
  let commits: string[];
  let introspection: Introspection | undefined = values.introspection
    ? JSON.parse(readFileSync(values.introspection, 'utf8'))
    : undefined;
  try {
    clone(values.e621ng, repo);
    head = git(
      repo,
      'rev-parse',
      `${introspection?.revision ?? values.revision ?? 'HEAD'}^{commit}`,
    );
    commits = drift(repo, version, head);
    introspection ??= await introspect({ e621ng: repo, revision: head });
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
  if (values.save) {
    writeFileSync(values.save, JSON.stringify(introspection));
  }

  const routes = compareRoutes(spec, introspection);
  const schemas = compareSchemas(spec, introspection);
  const stale = [
    ...routes.stale,
    ...schemas.stale,
    ...schemas.mistyped,
    ...introspection.warnings,
  ];
  const missing = [...routes.missing, ...schemas.missing];

  console.log(`api.yml ${version}`);
  console.log(`e621ng  ${head}`);
  if (commits.length > 0) {
    console.log(
      `\nCommits touching the API since info.version (${commits.length})`,
    );
    for (const commit of commits) console.log(`  ${commit}`);
  }
  print(
    'Introspection warnings',
    introspection.warnings.map((warning) => ({
      subject: 'e621ng',
      detail: warning,
    })),
    false,
  );
  print('Documented types that contradict the column', schemas.mistyped, false);
  print('Documented routes without an e621ng route', routes.stale, false);
  print('Documented fields e621ng does not serialize', schemas.stale, false);
  print('JSON routes missing from the spec', routes.missing, false);
  print(
    'Serialized fields missing from the spec',
    schemas.missing,
    values.suggest,
  );
  print(
    'Not checked, the model JSON is not readable',
    schemas.unreadable,
    false,
  );
  console.log(
    `\nNot checked, no model or blueprint of the same name: ${schemas.unmapped.length} schemas`,
  );

  console.log(
    `\n${commits.length} commits, ${stale.length} stale, ${missing.length} missing`,
  );

  if (values.bump && stale.length === 0 && version !== head) {
    writeFileSync(
      SPEC,
      source.replace(`version: '${version}'`, `version: '${head}'`),
    );
    console.log(`info.version set to ${head}`);
    return;
  }

  if (stale.length > 0 || commits.length > 0) process.exitCode = 1;
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
