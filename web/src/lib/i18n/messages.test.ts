import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

type Messages = Record<string, unknown>;

// The locale files are not part of the module graph: read them from disk.
const dir = join(process.cwd(), 'static', 'messages');
const files = readdirSync(dir).filter((file) => file.endsWith('.json'));

function flatten(messages: Messages, prefix = ''): Record<string, string> {
	const flat: Record<string, string> = {};
	for (const [key, value] of Object.entries(messages)) {
		if (value && typeof value === 'object' && !Array.isArray(value)) {
			Object.assign(flat, flatten(value as Messages, `${prefix}${key}.`));
		} else if (typeof value === 'string') {
			flat[`${prefix}${key}`] = value;
		}
	}
	return flat;
}

function load(file: string): Record<string, string> {
	return flatten(JSON.parse(readFileSync(join(dir, file), 'utf8')));
}

// `{name}`, as `t()` fills it in.
const PLACEHOLDER = /\{([^{}]+)\}/g;
const english = load('en.json');

function sourceFiles(folder: string): string[] {
	return readdirSync(folder).flatMap((name) => {
		const path = join(folder, name);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return /\.(svelte|ts)$/.test(name) && !/\.(test|spec)\.ts$/.test(name) ? [path] : [];
	});
}

describe('translation messages', () => {
	for (const file of files.filter((name) => name !== 'en.json')) {
		it(`${file} uses the placeholders the code fills in`, () => {
			const unknown: string[] = [];
			for (const [key, text] of Object.entries(load(file))) {
				const expected = new Set(
					[...(english[key] ?? '').matchAll(PLACEHOLDER)].map(([, name]) => name)
				);
				for (const [, name] of text.matchAll(PLACEHOLDER)) {
					if (!expected.has(name)) unknown.push(`${key}: {${name}}`);
				}
			}
			expect(unknown).toEqual([]);
		});
	}

	it('every key the code uses exists in every language', () => {
		const used = new Set<string>();
		const call = /\bt\(\s*['"]([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_]+)+)['"]/g;
		for (const path of sourceFiles(join(process.cwd(), 'src'))) {
			for (const [, key] of readFileSync(path, 'utf8').matchAll(call)) used.add(key);
		}
		const missing: string[] = [];
		for (const file of files) {
			const messages = load(file);
			for (const key of used) {
				if (typeof messages[key] !== 'string') missing.push(`${file}: ${key}`);
			}
		}
		expect(missing).toEqual([]);
	});
});
