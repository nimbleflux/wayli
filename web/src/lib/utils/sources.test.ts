import { describe, it, expect } from 'vitest';
import { linkedSites } from './sources';

describe('linkedSites', () => {
	it('finds Markdown links and bare addresses', () => {
		expect(
			linkedSites(
				'See [the guide](https://example.com/berlin) and https://www.wikipedia.org/wiki/Berlin.'
			)
		).toEqual([
			{ url: 'https://example.com/berlin', host: 'example.com' },
			{ url: 'https://www.wikipedia.org/wiki/Berlin', host: 'wikipedia.org' }
		]);
	});

	it('keeps the first link to each host', () => {
		const sites = linkedSites(
			'https://a.co/one https://b.co/x https://a.co/two https://a.co/three'
		);
		expect(sites.map((site) => site.url)).toEqual(['https://a.co/one', 'https://b.co/x']);
	});

	it('ignores what is not a source', () => {
		expect(
			linkedSites(
				'[home](/dashboard) [mail](mailto:a@b.co) [bad](javascript:alert(1)) ' +
					'![pic](https://img.co/a.png) ftp://files.co/x'
			)
		).toEqual([]);
	});
});
