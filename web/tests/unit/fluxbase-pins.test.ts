import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// "Track Fluxbase vX" bumps one version in several deploy files, each pinned
// by hand. The pins nobody exercises locally have drifted before: the web
// image kept building with the Dockerfile's own CLI default while the
// workflow's pin moved on, so v2.12.0-rc.3 shipped Fluxbase CLI 2026.12.3
// against a 2026.12.7 server. These read the files themselves: a bump that
// misses one fails here instead of in a release.

const root = join(process.cwd(), '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

// matchAll requires the g flag; the patterns below are written without it so
// they can be reused with .test().
const all = (text: string, pattern: RegExp) =>
	[...text.matchAll(new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g'))].map(
		(m) => m[1]
	);
const one = (text: string, pattern: RegExp, what: string) => {
	const found = all(text, pattern);
	if (found.length !== 1) {
		throw new Error(`expected exactly one ${what}, found ${found.length}: ${found.join(', ')}`);
	}
	return found[0];
};

describe('Fluxbase version pins', () => {
	const workflow = read('.github', 'workflows', 'release.yml');
	const workflowPin = one(
		workflow,
		/^\s*FLUXBASE_CLI_VERSION:\s*(v\d[\w.-]*)\s*$/gm,
		'FLUXBASE_CLI_VERSION in the release workflow'
	);

	it('reaches both image builds as a build argument', () => {
		expect(workflowPin).toMatch(/^v\d+\.\d+\.\d+$/);
		const builds = [
			...workflow.matchAll(
				/platforms: linux\/(amd64|arm64)\n\s+build-args: \|\n\s+FLUXBASE_CLI_VERSION=\$\{\{ env\.FLUXBASE_CLI_VERSION \}\}\n/g
			)
		].map((m) => m[1]);
		// Without the argument the Dockerfile falls back to its own default,
		// which is how the image fell behind.
		expect(builds).toEqual(['amd64', 'arm64']);
	});

	it('matches the Dockerfile defaults, which a local build uses', () => {
		// The release workflow passes its pin as a build argument; a local
		// `docker build` of either Dockerfile gets its own default instead.
		const pin = (file: string, what: string) =>
			one(read(...file.split('/')), /^ARG FLUXBASE_CLI_VERSION=(\S+)$/m, what);
		expect(pin('Dockerfile', 'ARG FLUXBASE_CLI_VERSION in the Dockerfile')).toBe(workflowPin);
		expect(
			pin('.devcontainer/Dockerfile', 'ARG FLUXBASE_CLI_VERSION in the dev container Dockerfile')
		).toBe(workflowPin);
	});

	it('is the version the server is pinned to everywhere', () => {
		const serverVersion = workflowPin.replace(/^v/, '');
		expect(
			one(
				read('deploy', 'docker-compose', 'docker-compose.yml'),
				/ghcr\.io\/nimbleflux\/fluxbase:(\d[\w.-]+)/,
				'Fluxbase image tag in the compose file'
			)
		).toBe(serverVersion);
		expect(
			one(
				read('.devcontainer', 'docker-compose.yml'),
				/FLUXBASE_VERSION:-(\d[\w.-]+)/,
				'FLUXBASE_VERSION default in the devcontainer'
			)
		).toBe(serverVersion);
		const chartVersion = one(
			read('charts', 'wayli', 'Chart.yaml'),
			/- name: fluxbase\s+version: '?(\d[\w.-]+)'?/,
			'fluxbase dependency in the Helm chart'
		);
		expect(chartVersion).toBe(serverVersion);
		// A lock left behind makes `helm dependency build charts/wayli` fail
		// with "the lock file (Chart.lock) is out of sync".
		expect(
			one(
				read('charts', 'wayli', 'Chart.lock'),
				/- name: fluxbase\s+repository: \S+\s+version: (\d[\w.-]+)/,
				'fluxbase dependency in the Helm lock file'
			)
		).toBe(chartVersion);
	});
});
