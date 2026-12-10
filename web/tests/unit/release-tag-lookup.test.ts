import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The release workflow finds the latest stable tag with a shell glob. Its first
// form, `v*[0-9].[0-9].[0-9]`, only matched single-digit parts: v2.10.0 was
// invisible to it, so the first RC after the 2.10.0 release was numbered
// 2.10.0-rc.7, with notes that went back to 2.9.1. The glob is read from the
// workflow itself, so this follows whatever the workflow uses.
const workflow = readFileSync(
	join(process.cwd(), '..', '.github', 'workflows', 'release.yml'),
	'utf8'
);
const glob = /LATEST_STABLE=\$\(git tag -l '([^']+)'/.exec(workflow)?.[1] ?? '';

// For `git tag -l`, `*` is anything, `?` one character and `[…]` a class; the rest is literal.
const escape = (part: string) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&');
const part = (piece: string) =>
	piece === '*' ? '.*' : piece === '?' ? '.' : piece.startsWith('[') ? piece : escape(piece);
const pattern = new RegExp(
	'^' +
		glob
			.split(/(\*|\?|\[[^\]]*\])/)
			.map(part)
			.join('') +
		'$'
);

describe('release workflow: the latest stable tag lookup', () => {
	it('is a glob', () => {
		expect(glob.startsWith('v')).toBe(true);
	});

	it.each(['v2.10.0', 'v1.0.10', 'v2.0.10', 'v2.9.1', 'v10.20.30'])('admits %s', (tag) => {
		expect(pattern.test(tag)).toBe(true);
	});
});
