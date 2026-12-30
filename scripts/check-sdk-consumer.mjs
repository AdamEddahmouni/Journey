#!/usr/bin/env node
/**
 * Prove that the packed SDK runs as an independent consumer outside the
 * monorepo. It packs @journey/protocol, @journey/core and @journey/sdk into a
 * temporary directory under the OS temp root, installs those tarballs with
 * pnpm, and runs the example consumer from examples/sdk-consumer.
 *
 * With --record it also runs the headless browser recording and MP4 export
 * example, which needs Playwright Chromium and FFmpeg on the machine.
 *
 * Nothing is published to a registry; the temporary consumer is removed unless
 * --keep is passed.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const exampleDir = join(root, 'examples', 'sdk-consumer');
const consoleLog = (message) => process.stderr.write(`${message}\n`);

function run(command, args, cwd, env = process.env) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    env,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new Error(
      `${command} ${args.join(' ')} failed in ${cwd} (exit ${String(result.status)}):\n${detail.slice(-4000)}`,
    );
  }
  return result.stdout ?? '';
}

function parseJsonOutput(label, stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(`${label} did not print one JSON document: ${stdout.slice(0, 500)}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * Pack and verify the independent consumer. Returns a JSON-serializable report.
 */
export function checkSdkConsumer(options = {}) {
  const record = options.record === true;
  const keep = options.keep === true;
  const build = options.build !== false;
  const log = options.log ?? (() => {});
  const rootManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const version = rootManifest.version;
  const packageManager = rootManifest.packageManager ?? 'pnpm@11.9.0';
  let tempDir;

  try {
    if (build) {
      log('Building @journey/protocol, @journey/core and @journey/sdk...');
      run(
        'pnpm',
        [
          '--filter',
          '@journey/protocol',
          '--filter',
          '@journey/core',
          '--filter',
          '@journey/sdk',
          'run',
          'build',
        ],
        root,
      );
    }
    for (const path of [
      'packages/protocol/dist/index.js',
      'packages/core/dist/index.js',
      'packages/sdk/dist/index.js',
    ]) {
      assert(existsSync(join(root, path)), `Missing build output ${path}; run pnpm build first.`);
    }

    tempDir = mkdtempSync(join(tmpdir(), 'journey-sdk-consumer-'));
    const vendorDir = join(tempDir, 'vendor');
    mkdirSync(vendorDir, { recursive: true });
    for (const file of ['index.mjs', 'headless.mjs', 'example.journey.json']) {
      copyFileSync(join(exampleDir, file), join(tempDir, file));
    }

    log('Packing workspace tarballs...');
    for (const workspace of ['@journey/protocol', '@journey/core', '@journey/sdk']) {
      run('pnpm', ['--filter', workspace, 'pack', '--pack-destination', vendorDir], root);
    }
    const tarballs = {
      sdk: join(vendorDir, `journey-sdk-${version}.tgz`),
      core: join(vendorDir, `journey-core-${version}.tgz`),
      protocol: join(vendorDir, `journey-protocol-${version}.tgz`),
    };
    for (const [name, path] of Object.entries(tarballs)) {
      assert(existsSync(path), `Expected ${name} tarball ${path} was not packed.`);
    }

    const consumerManifest = {
      name: 'journey-sdk-consumer-check',
      version: '0.0.0',
      private: true,
      type: 'module',
      packageManager,
      dependencies: {
        '@journey/sdk': `file:./vendor/journey-sdk-${version}.tgz`,
      },
    };
    writeFileSync(join(tempDir, 'package.json'), `${JSON.stringify(consumerManifest, null, 2)}\n`);
    // pnpm 11 reads overrides from pnpm-workspace.yaml. They map the packed SDK's
    // workspace dependencies to the tarballs in this consumer instead of the registry.
    writeFileSync(
      join(tempDir, 'pnpm-workspace.yaml'),
      [
        'packages:',
        '  - .',
        'overrides:',
        `  '@journey/core': file:./vendor/journey-core-${version}.tgz`,
        `  '@journey/protocol': file:./vendor/journey-protocol-${version}.tgz`,
        '',
      ].join('\n'),
    );

    const storeDir = run('pnpm', ['store', 'path'], root).trim();
    log('Installing packed tarballs in an isolated consumer outside the workspace...');
    run(
      'pnpm',
      [
        'install',
        '--prefer-offline',
        '--ignore-scripts',
        '--no-frozen-lockfile',
        ...(storeDir === '' ? [] : ['--store-dir', storeDir]),
      ],
      tempDir,
    );

    log('Running the static consumer example...');
    const staticResult = parseJsonOutput(
      'index.mjs',
      run(process.execPath, ['index.mjs'], tempDir),
    );
    assert(staticResult.ok === true, 'index.mjs did not report ok: true.');
    assert(
      staticResult.source === 'packed @journey/sdk',
      'index.mjs did not import the packed SDK.',
    );
    assert(
      staticResult.capabilities.modelFree === true &&
        staticResult.capabilities.aiProviders === false,
      'SDK capabilities must report the model-free boundary.',
    );
    assert(
      staticResult.capabilities.rawBrowserControl === false &&
        staticResult.capabilities.shellAccess === false &&
        staticResult.capabilities.credentialsHandling === false,
      'SDK capabilities must keep raw browser, shell and credential access closed.',
    );
    assert(staticResult.validation.valid === true, 'The example project must validate.');
    assert(
      staticResult.invalidProject.valid === false,
      'The non-http example project must fail validation.',
    );
    assert(staticResult.repairPreview.hasDiff === true, 'Repair preview must include a diff.');
    assert(
      staticResult.errors?.validationCode === 'invalid-options' &&
        staticResult.errors.validationJsonCode === 'invalid-options' &&
        staticResult.errors.validationIsSdkError === true,
      'SdkValidationError and toJSON must work from the packed package.',
    );
    assert(
      staticResult.errors.cancelledCode === 'cancelled' &&
        staticResult.errors.cancelledIsSdkError === true,
      'SdkCancelledError must be raised for an aborted operation.',
    );
    assert(
      staticResult.errors.confirmationCode === 'confirmation-required',
      'SdkConfirmationError must protect state-changing operations.',
    );

    const installedSdk = join(tempDir, 'node_modules', '@journey', 'sdk');
    for (const file of ['package.json', 'dist/index.js', 'dist/index.d.ts']) {
      assert(
        existsSync(join(installedSdk, file)),
        `Packed @journey/sdk is missing ${file} after installation.`,
      );
    }
    const installedManifest = JSON.parse(readFileSync(join(installedSdk, 'package.json'), 'utf8'));
    assert(installedManifest.private === true, 'Packed SDK must keep its publish guard.');

    log('Type-checking a standalone consumer against the packed declarations...');
    const consumerTs = [
      'import {',
      '  SdkCancelledError,',
      '  SdkValidationError,',
      '  createJourney,',
      '  isSdkError,',
      '  type Journey,',
      '  type SdkEvent,',
      '  type SdkResultFor,',
      "} from '@journey/sdk';",
      '',
      "const journey: Journey = createJourney({ runsDir: 'runs' });",
      'const events: SdkEvent[] = [];',
      'const validation = journey.validateProject({ schemaVersion: 1 });',
      "const planning: ReturnType<Journey['plan']> = journey.plan({",
      "  url: 'http://app.test/',",
      '  signal: new AbortController().signal,',
      '  onEvent: (event) => events.push(event),',
      '});',
      "const result: SdkResultFor<'validation'> = validation;",
      "const error = new SdkValidationError('config', 'fixture');",
      'const json: string = JSON.stringify(error.toJSON());',
      'const cancelled: SdkCancelledError = new SdkCancelledError();',
      'const known: boolean = isSdkError(error) && isSdkError(cancelled);',
      'void planning; void result; void json; void known;',
      '',
    ].join('\n');
    writeFileSync(join(tempDir, 'consumer.ts'), consumerTs);
    const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
    assert(existsSync(tsc), 'Workspace TypeScript compiler is missing for declaration validation.');
    run(
      process.execPath,
      [
        tsc,
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        'false',
        '--target',
        'ES2022',
        '--lib',
        'ES2023,DOM,DOM.Iterable',
        '--module',
        'NodeNext',
        '--moduleResolution',
        'NodeNext',
        '--types',
        'node',
        '--typeRoots',
        join(root, 'node_modules', '@types'),
        'consumer.ts',
      ],
      tempDir,
    );

    let headlessResult = null;
    if (record) {
      log('Running the headless recording and export example...');
      headlessResult = parseJsonOutput(
        'headless.mjs',
        run(process.execPath, ['headless.mjs'], tempDir),
      );
      assert(headlessResult.ok === true, 'headless.mjs did not report ok: true.');
      assert(headlessResult.source === 'packed @journey/sdk', 'headless.mjs did not use the SDK.');
      assert(
        headlessResult.recording.manifestStatus === 'completed',
        'The headless recording did not complete.',
      );
      assert(headlessResult.recording.frames > 0, 'The headless recording captured no frames.');
      assert(
        headlessResult.export.format === 'mp4' && headlessResult.export.videoBytes > 0,
        'The headless export did not produce an MP4.',
      );
    }

    const report = {
      ok: true,
      sdkVersion: version,
      nodeVersion: process.version,
      platform: `${process.platform}-${process.arch}`,
      outsideWorkspace: tempDir !== root && !tempDir.startsWith(root + sep),
      declarations: {
        installed: true,
        runtimeExportsVerified: true,
        consumerTypecheck: true,
      },
      static: staticResult,
      headless: headlessResult,
    };
    if (options.reportPath !== undefined) {
      const reportPath = resolve(options.reportPath);
      mkdirSync(dirname(reportPath), { recursive: true });
      writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    }
    return report;
  } finally {
    if (tempDir !== undefined && !keep) {
      rmSync(tempDir, { recursive: true, force: true });
    } else if (tempDir !== undefined) {
      consoleLog(`Kept the consumer directory at ${tempDir}`);
    }
  }
}

function parseArguments(argv) {
  const options = { record: false, keep: false, build: true, reportPath: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--record') options.record = true;
    else if (argument === '--keep') options.keep = true;
    else if (argument === '--no-build') options.build = false;
    else if (argument === '--report') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error('--report requires a file path.');
      }
      options.reportPath = value;
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const report = checkSdkConsumer({ ...options, log: consoleLog });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
