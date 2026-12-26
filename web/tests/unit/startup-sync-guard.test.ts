import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The `fluxbase … sync` commands exit 0 after reporting resources the server
// rejected: `rpc sync` and `chatbots sync` print "Errors: N", `functions sync`
// and `jobs sync` print "Warning: N errors occurred during sync.". The resource
// sync only checked exit codes, so an RPC that failed validation
// (points-in-bounds, v2.11.0-rc.2) shipped unregistered while the sync
// reported success. run_sync closes that gap. It exists twice,
// for the two ways the sync runs: in the image's startup script (compose, bash)
// and in the chart's sync init container (Kubernetes, /bin/sh). Both run here
// so neither can break, or drift from the other, unnoticed.
const repo = join(process.cwd(), '..');
const sources = {
	startup: { file: 'web/startup.sh', shell: 'bash' },
	chart: { file: 'charts/wayli/templates/_helpers.tpl', shell: 'sh' }
};

type Source = { file: string; shell: string };

/** run_sync as written in a file, located by its own indentation. */
const runSyncIn = (file: string) => {
	const match = /^([ \t]*)run_sync\(\) \{\n([\s\S]*?)^\1\}/m.exec(
		readFileSync(join(repo, file), 'utf8')
	);
	if (!match) throw new Error(`run_sync() not found in ${file}`);
	return { indent: match[1], body: match[2] };
};

/** Run a file's run_sync against a stub CLI and report what it did. */
const run = (source: Source, cliOutput: string, cliExitCode = 0) => {
	const dir = mkdtempSync(join(tmpdir(), 'wayli-run-sync-'));
	try {
		const fluxbase = join(dir, 'fluxbase');
		writeFileSync(fluxbase, `#!/bin/sh\nprintf '%s\\n' "$STUB_OUTPUT"\nexit ${cliExitCode}\n`);
		chmodSync(fluxbase, 0o755);
		const { body, indent } = runSyncIn(source.file);
		return spawnSync(
			source.shell,
			['-c', `run_sync() {\n${body}${indent}}\nrun_sync "RPC procedure" "${fluxbase}" rpc sync`],
			{ encoding: 'utf8', env: { ...process.env, STUB_OUTPUT: cliOutput } }
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

/** The CLI's summary block; `errors` adds the per-resource failures it prints. */
const summary = (errors?: number) =>
	[
		"Synced 31 procedures to namespace 'wayli':",
		'  Created: 0',
		'  Updated: 0',
		'  Deleted: 0',
		'  Unchanged: 30',
		...(errors
			? [
					`  Errors: ${errors}`,
					'',
					'Errors:',
					'  - points-in-bounds: SQL validation failed: [Table not allowed: numbered Table not allowed: stride]'
				]
			: [])
	].join('\n');

describe.each(Object.entries(sources))('run_sync in %s', (_name, source) => {
	it('fails a sync that reports rejected resources', () => {
		const result = run(source, summary(1));
		expect(result.status).toBe(1);
		expect(result.stdout).toContain('  Errors: 1');
		expect(result.stdout).toContain('Error: RPC procedure sync rejected one or more resources');
	});

	it('passes a clean sync through', () => {
		const result = run(source, summary());
		expect(result.status).toBe(0);
		expect(result.stdout).toBe(`${summary()}\n`);
	});

	it('does not mistake other output for the summary line', () => {
		const result = run(source, 'Bundling report-errors: Errors: 2 found\n  Unchanged: 31');
		expect(result.status).toBe(0);
	});

	it('fails a sync that reports errors the way functions and jobs sync do', () => {
		// `functions sync` and `jobs sync` print a warning where rpc sync
		// prints "Errors: N". Until v2.12.0-rc.4 the guard knew only the
		// latter, so a functions sync whose bundling failed on the server
		// passed with five functions missing.
		const result = run(
			source,
			[
				"Synced functions to namespace 'wayli': 6 created, 0 updated, 0 deleted.",
				'Warning: 5 errors occurred during sync.',
				'  - immich-search: bundle error: bundle failed: error: Module not found'
			].join('\n')
		);
		expect(result.status).toBe(1);
		expect(result.stdout).toContain('Error: RPC procedure sync rejected one or more resources');
	});

	it('fails a `sync all` summary that counts errors', () => {
		const result = run(source, '  11 created, 0 updated, 0 deleted, 0 unchanged, 5 errors');
		expect(result.status).toBe(1);
	});

	it('is not tripped by a zero', () => {
		const result = run(
			source,
			"Synced jobs to namespace 'wayli': 24 created, 0 updated, 0 deleted.\nWarning: 0 errors occurred during sync.\n  24 created, 0 updated, 0 deleted, 0 unchanged, 0 errors"
		);
		expect(result.status).toBe(0);
	});

	it('fails a sync whose command exits non-zero, and still shows its output', () => {
		const result = run(source, 'Error: unauthorized', 1);
		expect(result.status).toBe(1);
		expect(result.stdout).toContain('Error: unauthorized');
	});
});

describe('the two run_sync copies', () => {
	it('are identical apart from indentation', () => {
		const dedent = (file: string) => {
			const { body, indent } = runSyncIn(file);
			return body.replace(new RegExp(`^${indent}`, 'gm'), '');
		};
		expect(dedent(sources.chart.file)).toBe(dedent(sources.startup.file));
	});
});

describe('every resource sync goes through run_sync', () => {
	it.each([sources.startup.file, sources.chart.file])('%s', (file) => {
		const text = readFileSync(join(repo, file), 'utf8');
		expect(/^[ \t]*fluxbase (schema|rpc|functions|jobs|chatbots) sync /m.test(text)).toBe(false);
	});
});
